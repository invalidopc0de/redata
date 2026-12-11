import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from 'urql';
import { putStateDocument, userStateQuery } from '@/api/operations';
import type { SavedView } from '@/lib/savedViews';

/** The per-user state bundle as the pane consumes it: the server row's
 * shape, with the views as the lib's SavedView. */
export type UserStateBundle = {
  favorites: string[];
  views: SavedView[];
  hiddenPresets: string[];
};

const EMPTY_BUNDLE: UserStateBundle = {
  favorites: [],
  views: [],
  hiddenPresets: [],
};

/**
 * The per-user state bundle (auth design: "Per-user state"): the server
 * row is the truth — favorites, saved views, and hidden presets read
 * from it, and every change writes the whole bundle back.
 *
 * Changes apply optimistically (the UI moves at once) and the writes are
 * serialized: a change landing mid-flight queues, and the queue drains
 * with the latest bundle, so rapid successive changes cannot lose an
 * update to a whole-bundle write. A failed write rolls the bundle back
 * to the server's and surfaces the reason — the caller announces it (the
 * existing idiom).
 */
export function useUserState(): {
  bundle: UserStateBundle;
  loading: boolean;
  loadError: string | null;
  mutationError: string | null;
  change: (fn: (current: UserStateBundle) => UserStateBundle) => void;
} {
  const [stateQuery, refetchState] = useQuery({ query: userStateQuery });
  const [, putStateExec] = useMutation(putStateDocument);

  const [pending, setPending] = useState<UserStateBundle | null>(null);
  const pendingRef = useRef<UserStateBundle | null>(null);
  const serverRef = useRef<UserStateBundle>(EMPTY_BUNDLE);
  const inFlight = useRef(false);
  const [mutationError, setMutationError] = useState<string | null>(null);

  const server = stateQuery.data?.state;
  const serverBundle: UserStateBundle = server
    ? {
        favorites: server.favorites,
        views: server.views,
        hiddenPresets: server.hiddenPresets,
      }
    : EMPTY_BUNDLE;

  // Mirror the latest server bundle for the write path's callbacks, and
  // drop the optimistic layer once the server caught up with the queue
  // (guarded on an empty queue, so a change landing mid-refetch never
  // flickers back to stale data).
  useEffect(() => {
    if (!server) return;
    serverRef.current = {
      favorites: server.favorites,
      views: server.views,
      hiddenPresets: server.hiddenPresets,
    };
    if (!pendingRef.current) setPending(null);
  }, [server]);

  const flush = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      for (;;) {
        const next = pendingRef.current;
        if (!next) return;
        pendingRef.current = null;
        const result = await putStateExec({
          input: {
            favorites: next.favorites,
            views: next.views.map((v) => ({
              name: v.name,
              params: v.params,
            })),
            hiddenPresets: next.hiddenPresets,
          },
        });
        if (result.error) {
          // Roll back to the server's bundle; the reason rides the
          // caller's announcement idiom.
          pendingRef.current = null;
          setPending(null);
          setMutationError(result.error.message);
          return;
        }
      }
    } finally {
      inFlight.current = false;
      void refetchState();
    }
  }, [putStateExec, refetchState]);

  const change = useCallback(
    (fn: (current: UserStateBundle) => UserStateBundle) => {
      const current = pendingRef.current ?? serverRef.current;
      const next = fn(current);
      pendingRef.current = next;
      setPending(next);
      setMutationError(null);
      void flush();
    },
    [flush],
  );

  return {
    bundle: pending ?? serverBundle,
    loading: !server && !stateQuery.error,
    loadError: stateQuery.error?.message ?? null,
    mutationError,
    change,
  };
}
