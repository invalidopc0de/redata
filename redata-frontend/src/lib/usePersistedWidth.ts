import { useCallback, useState } from 'react';

const STORAGE_PREFIX = 'redata.explore.';

/**
 * Persisted panel width: localStorage (clamped on read and write; falls back
 * to `fallback` when storage is unavailable — private mode, blocked quotas).
 * Lives outside component files so Fast Refresh keeps working (eslint
 * react-refresh/only-export-components).
 */
export function usePersistedWidth(
  key: string,
  fallback: number,
  min: number,
  max: number,
): [number, (width: number) => void] {
  const [width, setWidth] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
      const n = raw === null ? Number.NaN : Number.parseInt(raw, 10);
      if (Number.isFinite(n)) return Math.min(max, Math.max(min, n));
    } catch {
      // Storage unavailable — fall through to the default.
    }
    return fallback;
  });

  const update = useCallback(
    (next: number) => {
      const clamped = Math.min(max, Math.max(min, next));
      setWidth(clamped);
      try {
        window.localStorage.setItem(STORAGE_PREFIX + key, String(clamped));
      } catch {
        // Persistence is best-effort; the width still applies this session.
      }
    },
    [key, min, max],
  );

  return [width, update];
}
