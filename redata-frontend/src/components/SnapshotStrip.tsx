import { useEffect, useRef, useState } from 'react';
import { CopyIcon, PencilSimpleIcon } from '@phosphor-icons/react';
import { formatUtcDateTime, type Snapshot } from '@/api/timeseries';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface SnapshotStripProps {
  snapshot: Snapshot;
  /**
   * Saves the new name (the parent owns the renamePlotSnapshot mutation,
   * its callout, and its announcement). An empty or blank draft submits
   * `null` — the backend's clear-name semantics (CR-2-4: the resolver
   * rejects an empty string, so null is the only wire path back to
   * "unnamed"; the input's placeholder states the affordance). Resolves
   * when the mutation settles; the inline editor closes either way — a
   * failed rename leaves the label untouched and the error visible.
   */
  onRename: (name: string | null) => Promise<void>;
  /** Polite live-region announcements (the page owns the single status region). */
  announce: (text: string) => void;
}

/**
 * The provenance strip (design D4): names the baseline a snapshot-seeded
 * Explore session started from — Badge "Snapshot" · name (or "unnamed") ·
 * captured stamp (UTC) · channel count · Copy link · rename pencil.
 *
 * Rename is the single mutable field (D7's immutability boundary): pencil →
 * inline input (focused first; Enter saves, Esc cancels) → the parent's
 * mutation. Keyboard-complete per WCAG 2.2 AA.
 *
 * Copy link writes the absolute URL via the async clipboard; when the
 * clipboard is unavailable (non-secure origin, refused permission) the URL
 * drops into a selectable read-only field instead — the fallback the
 * one-click capture's best-effort copy relies on.
 */
export function SnapshotStrip({
  snapshot,
  onRename,
  announce,
}: SnapshotStripProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const pencilRef = useRef<HTMLButtonElement>(null);

  const url = `${window.location.origin}/explore/snapshot/${snapshot.code}`;

  // The inline input takes focus first (D7's rename affordance).
  useEffect(() => {
    if (editing) renameInputRef.current?.focus();
  }, [editing]);

  // The fallback field is immediately usable: focused and fully selected.
  useEffect(() => {
    if (fallbackUrl !== null) {
      fallbackInputRef.current?.focus();
      fallbackInputRef.current?.select();
    }
  }, [fallbackUrl]);

  const startRename = () => {
    setDraft(snapshot.name ?? '');
    setEditing(true);
  };

  const cancelRename = () => {
    setEditing(false);
    pencilRef.current?.focus();
  };

  const submitRename = () => {
    // Empty (or blank) clears the name: null is the backend's clear
    // semantics — an empty string is rejected by the resolver, which would
    // dead-end a named snapshot that should be able to go back to unnamed
    // (CR-2-4). A real name is sent trimmed.
    const name = draft.trim();
    setEditing(false);
    pencilRef.current?.focus();
    void onRename(name === '' ? null : name);
  };

  const copyLink = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('unavailable');
      await navigator.clipboard.writeText(url);
      setFallbackUrl(null);
      announce('Link copied to clipboard');
    } catch {
      setFallbackUrl(url);
      announce(
        'Copy unavailable — the snapshot link is shown in a field; select it to copy',
      );
    }
  };

  return (
    <div
      role="group"
      aria-label="Snapshot"
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5"
    >
      <Badge>Snapshot</Badge>
      {editing ? (
        <Input
          ref={renameInputRef}
          aria-label="Snapshot name"
          placeholder="Empty clears the name"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // IME guard (CR-2-6): Enter confirming a composition candidate
            // must not submit the pre-composition draft — let the IME
            // finish first (a second Enter then saves).
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              submitRename();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              cancelRename();
            }
          }}
          // Clicking away abandons the edit (Enter is the save gesture).
          onBlur={cancelRename}
          className="h-6 w-48 text-xs"
        />
      ) : (
        <span className="text-sm font-medium">
          {snapshot.name ?? (
            <span className="font-normal text-muted-foreground">unnamed</span>
          )}
        </span>
      )}
      <span className="text-xs text-muted-foreground">
        captured {formatUtcDateTime(snapshot.createdAt)}
      </span>
      <span className="text-xs text-muted-foreground">
        {snapshot.channels.length}{' '}
        {snapshot.channels.length === 1 ? 'channel' : 'channels'}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="sm" onClick={() => void copyLink()}>
          <CopyIcon aria-hidden="true" data-icon="inline-start" />
          Copy link
        </Button>
        <Button
          ref={pencilRef}
          variant="ghost"
          size="icon-sm"
          aria-label="Rename snapshot"
          onClick={startRename}
        >
          <PencilSimpleIcon aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
      {fallbackUrl !== null && (
        <Input
          ref={fallbackInputRef}
          readOnly
          aria-label="Snapshot link"
          value={fallbackUrl}
          onFocus={(event) => event.currentTarget.select()}
          className="h-6 w-full text-xs"
        />
      )}
    </div>
  );
}
