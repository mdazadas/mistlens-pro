import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Heart,
  ImagePlus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSettings, GalleryTab, PhotoRecord } from '../types';
import { formatBytes } from '../storage/galleryDb';
import { getTranslations } from '../i18n/translations';

interface GalleryViewProps {
  open: boolean;
  photos: PhotoRecord[];
  settings: AppSettings;
  onClose: () => void;
  onImportClick: () => void;
  onEdit: (photo: PhotoRecord) => void;
  onExport: (photo: PhotoRecord) => void;
  onToggleFavorite: (id: string) => void;
  onSoftDelete: (ids: string[]) => void;
  onRestore: (ids: string[]) => void;
  onPermanentDelete: (ids: string[]) => void;
}

export function GalleryView({
  open,
  photos,
  settings,
  onClose,
  onImportClick,
  onEdit,
  onExport,
  onToggleFavorite,
  onSoftDelete,
  onRestore,
  onPermanentDelete,
}: GalleryViewProps) {
  const t = getTranslations(settings.language);
  const [tab, setTab] = useState<GalleryTab>('all');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [viewOriginal, setViewOriginal] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  const swipeStartX = useRef<number | null>(null);

  const filtered = useMemo(() => {
    switch (tab) {
      case 'favorites':
        return photos.filter((p) => !p.isDeleted && p.isFavorite);
      case 'originals':
        return photos.filter((p) => !p.isDeleted);
      case 'enhanced':
        return photos.filter((p) => !p.isDeleted && p.hasEnhanced);
      case 'trash':
        return photos.filter((p) => p.isDeleted);
      default:
        return photos.filter((p) => !p.isDeleted);
    }
  }, [photos, tab]);

  const totalBytes = useMemo(
    () =>
      photos.reduce(
        (acc, p) => acc + p.originalSizeBytes + p.enhancedSizeBytes + (p.thumbBlob?.size || 0),
        0,
      ),
    [photos],
  );

  // Manage thumbnail object URLs via useMemo + revoke cleanup without cascading renders
  const thumbUrls = useMemo(() => {
    if (!open) return {} as Record<string, string>;
    const urls: Record<string, string> = {};
    for (const p of filtered) {
      const blob = tab === 'originals' ? p.originalBlob : p.thumbBlob || p.enhancedBlob;
      urls[p.id] = URL.createObjectURL(blob);
    }
    return urls;
  }, [open, filtered, tab]);

  useEffect(() => {
    return () => {
      for (const u of Object.values(thumbUrls)) URL.revokeObjectURL(u);
    };
  }, [thumbUrls]);

  const activeIndex = useMemo(
    () => (activeId ? filtered.findIndex((p) => p.id === activeId) : -1),
    [activeId, filtered],
  );
  const activePhoto = activeIndex >= 0 ? filtered[activeIndex] : null;

  const fullUrl = useMemo(() => {
    if (!activePhoto) return null;
    const blob =
      viewOriginal || tab === 'originals' ? activePhoto.originalBlob : activePhoto.enhancedBlob;
    return URL.createObjectURL(blob);
  }, [activePhoto, viewOriginal, tab]);

  useEffect(() => {
    return () => {
      if (fullUrl) URL.revokeObjectURL(fullUrl);
    };
  }, [fullUrl]);

  if (!open) return null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const navigate = (dir: -1 | 1) => {
    if (activeIndex < 0) return;
    const nextIdx = activeIndex + dir;
    if (nextIdx >= 0 && nextIdx < filtered.length) {
      setActiveId(filtered[nextIdx].id);
      setZoom(1);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex h-dvh w-full flex-col bg-black text-white">
      {/* Gallery Header */}
      <header className="safe-top flex items-center justify-between border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/10 active:bg-white/20"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
          <div>
            <h1 className="text-sm font-semibold leading-tight">{t.gallery}</h1>
            <p className="text-[10px] tabular-nums text-[#A1A1AA]">
              {photos.filter((p) => !p.isDeleted).length} photos · {formatBytes(totalBytes)} local
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onImportClick}
            className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white active:bg-white/20"
          >
            <ImagePlus className="h-3.5 w-3.5 text-[#C5F86B]" aria-hidden="true" />
            Import
          </button>
          <button
            type="button"
            onClick={() => {
              setSelecting((s) => !s);
              setSelectedIds(new Set());
            }}
            aria-pressed={selecting}
            className={`touch-target flex h-9 w-9 items-center justify-center rounded-full ${
              selecting ? 'bg-[#C5F86B] text-black' : 'bg-white/10 text-white'
            }`}
            aria-label="Select multiple photos"
          >
            <CheckSquare className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-white/10 px-3 py-2">
        {(
          [
            { id: 'all', label: t.allPhotos },
            { id: 'enhanced', label: t.enhanced },
            { id: 'originals', label: t.originals },
            { id: 'favorites', label: t.favorites },
            { id: 'trash', label: t.recentlyDeleted },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id);
              setActiveId(null);
              setSelectedIds(new Set());
            }}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium ${
              tab === item.id ? 'bg-[#C5F86B] text-black' : 'bg-[#151515] text-[#A1A1AA]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Multi-select action bar */}
      {selecting && selectedIds.size > 0 && (
        <div className="flex items-center justify-between border-b border-white/10 bg-[#151515] px-4 py-2 text-xs">
          <span>{selectedIds.size} selected</span>
          <div className="flex gap-2">
            {tab === 'trash' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onRestore([...selectedIds]);
                    setSelectedIds(new Set());
                  }}
                  className="rounded-lg bg-white/10 px-3 py-1.5 font-medium"
                >
                  {t.restore}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onPermanentDelete([...selectedIds]);
                    setSelectedIds(new Set());
                  }}
                  className="rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white"
                >
                  Delete Forever
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onSoftDelete([...selectedIds]);
                  setSelectedIds(new Set());
                }}
                className="rounded-lg bg-red-600/90 px-3 py-1.5 font-medium text-white"
              >
                {t.delete}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Grid */}
      <div className="flex-1 overflow-y-auto p-1">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-white">{t.noPhotos}</p>
            <p className="mt-1 max-w-xs text-xs text-[#A1A1AA]">{t.emptyHint}</p>
            <button
              type="button"
              onClick={onImportClick}
              className="mt-4 flex items-center gap-2 rounded-full bg-[#C5F86B] px-5 py-2.5 text-xs font-semibold text-black"
            >
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
              {t.importPhoto}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1 sm:grid-cols-4 md:grid-cols-6">
            {filtered.map((p) => {
              const isSelected = selectedIds.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => (selecting ? toggleSelect(p.id) : setActiveId(p.id))}
                  className="group relative aspect-square overflow-hidden bg-[#151515] focus-visible:outline-2 focus-visible:outline-[#C5F86B]"
                >
                  {thumbUrls[p.id] && (
                    <img
                      src={thumbUrls[p.id]}
                      alt={`${p.mode} photo ${p.width}×${p.height}`}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  )}
                  {p.isFavorite && (
                    <Heart
                      className="absolute right-1.5 bottom-1.5 h-3.5 w-3.5 fill-[#C5F86B] text-[#C5F86B] drop-shadow"
                      aria-hidden="true"
                    />
                  )}
                  {selecting && (
                    <div
                      className={`absolute top-1.5 right-1.5 h-5 w-5 rounded-full border-2 ${
                        isSelected ? 'border-[#C5F86B] bg-[#C5F86B]' : 'border-white bg-black/40'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Full-screen photo lightbox */}
      {activePhoto && (
        <div
          className="fixed inset-0 z-60 flex h-dvh w-full flex-col bg-black"
          onTouchStart={(e) => {
            swipeStartX.current = e.touches[0].clientX;
          }}
          onTouchEnd={(e) => {
            if (swipeStartX.current === null || zoom > 1.05) return;
            const dx = e.changedTouches[0].clientX - swipeStartX.current;
            if (dx > 55) navigate(-1);
            else if (dx < -55) navigate(1);
            swipeStartX.current = null;
          }}
        >
          <header className="safe-top flex items-center justify-between px-3 py-2">
            <button
              type="button"
              onClick={() => {
                setActiveId(null);
                setZoom(1);
              }}
              aria-label={t.close}
              className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/10"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="text-center">
              <div className="text-xs font-medium tabular-nums">
                {activePhoto.width}×{activePhoto.height} · {activePhoto.megapixels.toFixed(1)} MP
              </div>
              <div className="text-[10px] text-[#A1A1AA]">
                {activePhoto.engineUsed} · {activePhoto.hdrLabel} · {activePhoto.processingMs} ms
              </div>
            </div>
            <button
              type="button"
              onClick={() => onToggleFavorite(activePhoto.id)}
              aria-label={t.favorite}
              className="touch-target flex h-9 w-9 items-center justify-center rounded-full bg-white/10"
            >
              <Heart
                className={`h-4 w-4 ${activePhoto.isFavorite ? 'fill-[#C5F86B] text-[#C5F86B]' : ''}`}
                aria-hidden="true"
              />
            </button>
          </header>

          <div
            className="relative flex flex-1 items-center justify-center overflow-hidden"
            onPointerDown={() => setViewOriginal(true)}
            onPointerUp={() => setViewOriginal(false)}
            onPointerLeave={() => setViewOriginal(false)}
            onPointerCancel={() => setViewOriginal(false)}
            onDoubleClick={() => setZoom((z) => (z > 1 ? 1 : 2))}
          >
            {fullUrl && (
              <img
                src={fullUrl}
                alt="Full preview"
                style={{ transform: `scale(${zoom})` }}
                className="max-h-full max-w-full object-contain transition-transform duration-150"
              />
            )}
            <span className="pointer-events-none absolute top-3 left-3 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium">
              {viewOriginal || tab === 'originals' ? t.original : t.enhanced} · Hold for original
            </span>

            {activeIndex > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(-1);
                }}
                aria-label="Previous photo"
                className="absolute left-2 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white"
              >
                <ChevronLeft className="h-5 w-5" aria-hidden="true" />
              </button>
            )}
            {activeIndex < filtered.length - 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(1);
                }}
                aria-label="Next photo"
                className="absolute right-2 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white"
              >
                <ChevronRight className="h-5 w-5" aria-hidden="true" />
              </button>
            )}
          </div>

          <footer className="safe-bottom flex items-center justify-around border-t border-white/10 bg-[#0A0A0A] pt-2.5">
            {tab === 'trash' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onRestore([activePhoto.id]);
                    setActiveId(null);
                  }}
                  className="flex flex-col items-center gap-1 text-[11px] text-white"
                >
                  <RotateCcw className="h-5 w-5 text-[#C5F86B]" aria-hidden="true" />
                  {t.restore}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onPermanentDelete([activePhoto.id]);
                    setActiveId(null);
                  }}
                  className="flex flex-col items-center gap-1 text-[11px] text-red-400"
                >
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                  Delete
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setActiveId(null);
                    onEdit(activePhoto);
                  }}
                  className="flex flex-col items-center gap-1 text-[11px] text-white"
                >
                  <SlidersHorizontal className="h-5 w-5" aria-hidden="true" />
                  {t.editor}
                </button>
                <button
                  type="button"
                  onClick={() => onExport(activePhoto)}
                  className="flex flex-col items-center gap-1 text-[11px] text-[#C5F86B]"
                >
                  <Download className="h-5 w-5" aria-hidden="true" />
                  {t.export}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSoftDelete([activePhoto.id]);
                    setActiveId(null);
                  }}
                  className="flex flex-col items-center gap-1 text-[11px] text-[#A1A1AA]"
                >
                  <Trash2 className="h-5 w-5" aria-hidden="true" />
                  {t.delete}
                </button>
              </>
            )}
          </footer>
        </div>
      )}
    </div>
  );
}
