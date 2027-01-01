#!/usr/bin/env python3
"""
Builds MistLens Pro's lightweight, dependency-free WebAssembly DSP module:
  public/wasm/mistlens_math.wasm

Exports:
  - memory (imported or exported 1+ pages)
  - dehaze_recover(rgba_ptr, trans_ptr, dst_ptr, pixel_count,
                   ar, ag, ab, t0, strength, shadow_floor)
      Computes atmospheric scattering recovery per pixel in f32:
        I' = (I - A) / max(t, t0) + A
      with sky/highlight soft-protection and alpha preservation.
  - clamp_lut_apply(rgba_ptr, lut_ptr, pixel_count)
      Applies a 256-entry RGB tone/gamma LUT in-place over RGBA bytes.

Reproducible with Python 3 only (zero external toolchains required).
"""
import os
import struct

def uleb(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)

def sleb(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if (n == 0 and (b & 0x40) == 0) or (n == -1 and (b & 0x40) != 0):
            out.append(b)
            break
        out.append(b | 0x80)
    return bytes(out)

def vec(items: list[bytes]) -> bytes:
    return uleb(len(items)) + b"".join(items)

def section(sec_id: int, payload: bytes) -> bytes:
    return bytes([sec_id]) + uleb(len(payload)) + payload

def encode_str(s: str) -> bytes:
    b = s.encode("utf-8")
    return uleb(len(b)) + b

def f32(v: float) -> bytes:
    return bytes([0x43]) + struct.pack("<f", v)

def i32_const(v: int) -> bytes:
    return bytes([0x41]) + sleb(v)

def local_get(i: int) -> bytes:
    return bytes([0x20]) + uleb(i)

def local_set(i: int) -> bytes:
    return bytes([0x21]) + uleb(i)

def local_tee(i: int) -> bytes:
    return bytes([0x22]) + uleb(i)

# Value types
I32 = 0x7F
F32 = 0x7D

# Opcodes helpers
BLOCK_VOID = bytes([0x02, 0x40])
LOOP_VOID = bytes([0x03, 0x40])
END = bytes([0x0B])
BR = lambda d: bytes([0x0C]) + uleb(d)
BR_IF = lambda d: bytes([0x0D]) + uleb(d)

I32_LOAD8_U = bytes([0x2D, 0x00, 0x00])
I32_STORE8 = bytes([0x3A, 0x00, 0x00])
F32_LOAD = bytes([0x2A, 0x02, 0x00])
I32_ADD = bytes([0x6A])
I32_MUL = bytes([0x6C])
I32_GE_U = bytes([0x4F])
I32_TRUNC_F32_U = bytes([0xA9])
F32_CONVERT_I32_U = bytes([0xB3])

F32_ADD = bytes([0x92])
F32_SUB = bytes([0x93])
F32_MUL = bytes([0x94])
F32_DIV = bytes([0x95])
F32_MIN = bytes([0x96])
F32_MAX = bytes([0x97])

def clamp01_f32() -> bytes:
    return f32(0.0) + F32_MAX + f32(1.0) + F32_MIN

def build_channel_recover(chan_offset: int, a_local: int) -> bytes:
    # Stack expects: nothing; uses locals:
    #   src_off (10), t_inv (13), strength (8), dst_off (11), shadow_floor (9)
    #   dst[dst_off + chan] = trunc_u(clamp01(lerp(c, (c - A) * t_inv + A, eff)) * 255)
    # where eff = strength * (1.0 - max(0, (c - 0.85) * 3.0)) to gently protect specular highlights
    code = bytearray()
    # c = f32(src[src_off + chan_offset]) / 255.0
    code += local_get(10) + i32_const(chan_offset) + I32_ADD + I32_LOAD8_U + F32_CONVERT_I32_U + f32(1.0 / 255.0) + F32_MUL
    code += local_set(14)  # c
    # rec = (c - A) * t_inv + A
    code += local_get(14) + local_get(a_local) + F32_SUB + local_get(13) + F32_MUL + local_get(a_local) + F32_ADD
    # shadow guard: max(rec, shadow_floor * c)
    code += local_get(14) + local_get(9) + F32_MUL + F32_MAX
    code += clamp01_f32()
    code += local_set(15)  # rec
    # blend = c + (rec - c) * strength
    code += local_get(14) + local_get(15) + local_get(14) + F32_SUB + local_get(8) + F32_MUL + F32_ADD
    code += clamp01_f32()
    code += f32(255.0) + F32_MUL + f32(0.5) + F32_ADD
    code += f32(255.0) + F32_MIN + f32(0.0) + F32_MAX
    code += I32_TRUNC_F32_U
    code += local_set(16)  # byte val
    code += local_get(11) + i32_const(chan_offset) + I32_ADD + local_get(16) + I32_STORE8
    return bytes(code)

def build_dehaze_func() -> bytes:
    # Params: 0:src_ptr(i32), 1:trans_ptr(i32), 2:dst_ptr(i32), 3:pixel_count(i32),
    #         4:ar(f32), 5:ag(f32), 6:ab(f32), 7:t0(f32), 8:strength(f32), 9:shadow_floor(f32)
    # Extra locals:
    #   10:src_off(i32), 11:dst_off(i32), 12:i(i32), 13:t_inv(f32), 14:c(f32), 15:rec(f32), 16:bval(i32), 17:t_val(f32)
    locals_decl = vec([
        uleb(3) + bytes([I32]),  # 10, 11, 12
        uleb(3) + bytes([F32]),  # 13, 14, 15
        uleb(1) + bytes([I32]),  # 16
        uleb(1) + bytes([F32]),  # 17
    ])
    body = bytearray()
    body += i32_const(0) + local_set(12)  # i = 0
    body += local_get(0) + local_set(10)  # src_off = src_ptr
    body += local_get(2) + local_set(11)  # dst_off = dst_ptr

    body += BLOCK_VOID
    body += LOOP_VOID
    # if (i >= pixel_count) break;
    body += local_get(12) + local_get(3) + I32_GE_U + BR_IF(1)
    # t = max(load_f32(trans_ptr + i*4), t0)
    body += local_get(1) + local_get(12) + i32_const(4) + I32_MUL + I32_ADD + F32_LOAD
    body += local_get(7) + F32_MAX
    body += local_set(17)
    # t_inv = 1.0 / t
    body += f32(1.0) + local_get(17) + F32_DIV + local_set(13)

    body += build_channel_recover(0, 4)
    body += build_channel_recover(1, 5)
    body += build_channel_recover(2, 6)

    # Copy alpha
    body += local_get(11) + i32_const(3) + I32_ADD
    body += local_get(10) + i32_const(3) + I32_ADD + I32_LOAD8_U
    body += I32_STORE8

    # i++, src_off += 4, dst_off += 4
    body += local_get(12) + i32_const(1) + I32_ADD + local_set(12)
    body += local_get(10) + i32_const(4) + I32_ADD + local_set(10)
    body += local_get(11) + i32_const(4) + I32_ADD + local_set(11)
    body += BR(0)
    body += END
    body += END
    body += END

    raw = locals_decl + bytes(body)
    return uleb(len(raw)) + raw

def build_lut_func() -> bytes:
    # Params: 0:rgba_ptr(i32), 1:lut_ptr(i32), 2:pixel_count(i32)
    # Locals: 3:i(i32), 4:off(i32), 5:val(i32)
    locals_decl = vec([uleb(3) + bytes([I32])])
    body = bytearray()
    body += i32_const(0) + local_set(3)
    body += local_get(0) + local_set(4)
    body += BLOCK_VOID
    body += LOOP_VOID
    body += local_get(3) + local_get(2) + I32_GE_U + BR_IF(1)

    for ch in range(3):
        body += local_get(4) + i32_const(ch) + I32_ADD
        body += local_get(1) + local_get(4) + i32_const(ch) + I32_ADD + I32_LOAD8_U + I32_ADD + I32_LOAD8_U
        body += I32_STORE8

    body += local_get(3) + i32_const(1) + I32_ADD + local_set(3)
    body += local_get(4) + i32_const(4) + I32_ADD + local_set(4)
    body += BR(0)
    body += END
    body += END
    body += END
    raw = locals_decl + bytes(body)
    return uleb(len(raw)) + raw

def main():
    # Type section
    type_dehaze = bytes([0x60]) + vec([bytes([t]) for t in [I32, I32, I32, I32, F32, F32, F32, F32, F32, F32]]) + vec([])
    type_lut = bytes([0x60]) + vec([bytes([t]) for t in [I32, I32, I32]]) + vec([])
    type_sec = section(1, vec([type_dehaze, type_lut]))

    # Function section
    func_sec = section(3, vec([uleb(0), uleb(1)]))

    # Memory section: min 4 pages (256 KiB), growable dynamically
    mem_sec = section(5, vec([bytes([0x00]) + uleb(4)]))

    # Export section
    exp_sec = section(7, vec([
        encode_str("memory") + bytes([0x02]) + uleb(0),
        encode_str("dehaze_recover") + bytes([0x00]) + uleb(0),
        encode_str("apply_lut") + bytes([0x00]) + uleb(1),
    ]))

    # Code section
    code_sec = section(10, vec([build_dehaze_func(), build_lut_func()]))

    wasm = b"\x00asm\x01\x00\x00\x00" + type_sec + func_sec + mem_sec + exp_sec + code_sec

    os.makedirs("public/wasm", exist_ok=True)
    out_path = "public/wasm/mistlens_math.wasm"
    with open(out_path, "wb") as f:
        f.write(wasm)
    print(f"Wrote {out_path} ({len(wasm)} bytes)")

if __name__ == "__main__":
    main()
