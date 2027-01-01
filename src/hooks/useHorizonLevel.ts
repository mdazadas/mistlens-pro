import { useEffect, useState } from 'react';

export function useHorizonLevel(enabled: boolean): { angle: number; supported: boolean } {
  const [angle, setAngle] = useState(0);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return;
    }

    const onOrient = (e: DeviceOrientationEvent) => {
      if (typeof e.gamma !== 'number' || typeof e.beta !== 'number') return;
      setSupported(true);
      // Approximate roll angle relative to vertical/horizontal orientation
      const isLandscape = window.innerWidth > window.innerHeight;
      const roll = isLandscape ? e.beta : e.gamma;
      setAngle(Math.max(-45, Math.min(45, roll)));
    };

    window.addEventListener('deviceorientation', onOrient, true);
    return () => {
      window.removeEventListener('deviceorientation', onOrient, true);
    };
  }, [enabled]);

  return { angle, supported };
}
