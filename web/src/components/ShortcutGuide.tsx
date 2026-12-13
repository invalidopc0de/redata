import { useEffect, useState } from 'react';
import { QuestionIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/**
 * The quick-guide content (CDR item 11) — ONE source for the popover and
 * its pin test. The list mirrors the ADOPTED gesture set (Mark's
 * constraint: no shortcuts for interactions the app doesn't have), and
 * it tracks the final map: the wheel and middle-drag PAN (item 12),
 * Ctrl/Cmd+wheel zooms at the cursor, drag-select and Ctrl/Cmd+drag zoom
 * a range, and the keys ride item 8's shared zoom actions (item 10).
 *
 * A row's keys are groups of chips: tokens within a group press together
 * (Ctrl+wheel), groups are alternatives (f / F).
 */
interface GuideRow {
  keys: string[][];
  label: string;
}

const SECTIONS: { title: string; rows: GuideRow[] }[] = [
  {
    title: 'Explore plot',
    rows: [
      { keys: [['f'], ['F']], label: 'Zoom to fit — the full-run overview' },
      { keys: [['i'], ['I'], ['+']], label: 'Zoom in ×2' },
      { keys: [['o'], ['O'], ['-']], label: 'Zoom out ×2' },
      { keys: [['c'], ['C']], label: 'Zoom in at the cursor' },
      {
        keys: [
          ['Ctrl', 'wheel'],
          ['Cmd', 'wheel'],
        ],
        label: 'Zoom at the cursor',
      },
      {
        keys: [['drag'], ['Ctrl', 'drag'], ['Cmd', 'drag']],
        label: 'Zoom to a range',
      },
      { keys: [['wheel']], label: 'Pan along time' },
      { keys: [['middle drag']], label: 'Pan' },
    ],
  },
  {
    title: 'Rows',
    rows: [
      { keys: [['drag onto empty space']], label: 'Start a row' },
      { keys: [['drag onto a row']], label: 'Merge into it' },
      { keys: [['Enter'], ['the inspector']], label: 'Add a channel' },
      { keys: [['drag a legend']], label: 'Reorder rows' },
      { keys: [['expand']], label: 'Focus mode' },
    ],
  },
  {
    title: 'Tree',
    rows: [
      { keys: [['↑'], ['↓'], ['Home'], ['End']], label: 'Move' },
      { keys: [['Enter'], ['Space']], label: 'Toggle a run, or add a channel' },
      { keys: [['Delete'], ['Backspace']], label: 'Remove a run' },
      { keys: [['Escape']], label: 'Clear the selection' },
      { keys: [['the filter']], label: 'Type to filter runs and channels' },
    ],
  },
];

/**
 * The shortcuts quick guide (CDR item 11 — Mark: "up on the right side
 * next to the docs button"): a "?" icon button in the app bar opening a
 * compact non-modal popover — "little" reads popover, not a modal dialog
 * (click-away and Escape dismiss, focus moves in and returns — the
 * popover primitive's). The `?` key opens it too, guarded like item 10's
 * hotkeys: not inside a text input (the tree filter keeps typing "?"), no
 * dialog open, bare key (Shift is part of "?" itself). Placement is global
 * (in the bar's right cluster, per Mark) though the content is
 * Explore-weighted.
 */
function ShortcutGuide() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== '?' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }
      if (
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts"
          >
            <QuestionIcon aria-hidden />
          </Button>
        }
      />
      <PopoverContent
        side="bottom"
        align="end"
        className="w-80 p-3"
        aria-label="Keyboard shortcuts"
      >
        <div className="flex flex-col gap-3">
          {SECTIONS.map((section) => (
            <section key={section.title}>
              <h2 className="mb-1 text-xs font-semibold text-foreground">
                {section.title}
              </h2>
              <ul className="flex flex-col gap-1">
                {section.rows.map((row) => (
                  <li
                    key={row.label}
                    className="flex items-baseline justify-between gap-2 text-xs"
                  >
                    <span className="flex shrink-0 items-baseline gap-1">
                      {row.keys.map((group, groupIndex) => (
                        <span key={group.join('+')}>
                          {groupIndex > 0 && (
                            <span className="text-muted-foreground"> / </span>
                          )}
                          {group.map((token, tokenIndex) => (
                            <span key={token}>
                              {tokenIndex > 0 && (
                                <span className="text-muted-foreground">
                                  {' + '}
                                </span>
                              )}
                              <kbd className="rounded border border-border bg-muted px-1 py-px font-mono text-[10px]">
                                {token}
                              </kbd>
                            </span>
                          ))}
                        </span>
                      ))}
                    </span>
                    <span className="text-right text-muted-foreground">
                      {row.label}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default ShortcutGuide;
