import { useEffect, useRef, useState, type ReactElement } from 'react';
import { CheckCircleIcon, CopyIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

interface CapturePopoverProps {
  /** Controlled open state — the page sets it on every successful capture
   *  (re-shows and re-anchors on repeats); click-away/Escape close it. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The captured snapshot's shareable URL — the Copy-link row re-copies it. */
  url: string;
  /** Whether the automatic clipboard copy succeeded (wording + fallback). */
  copied: boolean;
  /** Polite live-region announcements (the page owns the single status region). */
  announce: (text: string) => void;
  /** The anchor element (the toolbar's Snapshot button). Base UI anchors
   *  popovers to their trigger, so this renders as the PopoverTrigger; its
   *  press is filtered out of onOpenChange below, so only the page's
   *  capture flow opens the popover. */
  children: ReactElement;
}

/**
 * The capture confirmation popover (design D7, round 6 — it replaces the
 * provenance strip, which is removed along with naming): a small non-modal
 * popup anchored to the toolbar's Snapshot button confirming the capture,
 * with a Copy-link row. The row re-copies the URL and is the fallback when
 * the automatic clipboard write was refused (permissions, non-secure
 * origin); if that write is also refused, the URL drops into a selectable
 * read-only field (the strip's fallback idiom). Dismissed by click-away or
 * Escape; focus moves into the content on open and returns to the anchor on
 * close.
 */
export function CapturePopover({
  open,
  onOpenChange,
  url,
  copied,
  announce,
  children,
}: CapturePopoverProps) {
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);

  // A new capture re-shows the popover: clear the previous fallback field.
  useEffect(() => {
    setFallbackUrl(null);
  }, [url]);

  // The fallback field is immediately usable: focused and fully selected.
  useEffect(() => {
    if (fallbackUrl !== null) {
      fallbackInputRef.current?.focus();
      fallbackInputRef.current?.select();
    }
  }, [fallbackUrl]);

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
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // The anchor button's own press must not toggle the popup: the page
        // opens it only after a successful capture. Click-away and Escape
        // still reach the page and close it.
        if (details.reason === 'trigger-press') return;
        onOpenChange(next);
      }}
    >
      <PopoverTrigger render={children} />
      <PopoverContent
        side="bottom"
        align="end"
        aria-label="Snapshot captured"
        className="w-64"
      >
        <div className="flex items-start gap-2 px-3 py-2.5 text-xs">
          <CheckCircleIcon
            aria-hidden="true"
            className="mt-px size-4 shrink-0 text-primary"
          />
          <span>
            {copied ? 'Snapshot created — link copied' : 'Snapshot created'}
          </span>
        </div>
        <div className="border-t p-1">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => void copyLink()}
          >
            <CopyIcon aria-hidden="true" data-icon="inline-start" />
            Copy link
          </Button>
          {fallbackUrl !== null && (
            <Input
              ref={fallbackInputRef}
              readOnly
              aria-label="Snapshot link"
              value={fallbackUrl}
              onFocus={(event) => event.currentTarget.select()}
              className="mt-1 h-6 text-xs"
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
