import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CaretRightIcon,
  CubeIcon,
  MonitorIcon,
} from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/** One selectable run (the caller resolves the list — the dialog stays generic). */
export interface RunOption {
  id: string;
  name: string;
  /** The run's system name, or null/undefined for no system (the tree's group). */
  systemName?: string | null;
}

/** The detail panel's per-run facts (loaded on preview via `loadDetails`). */
export interface RunDetails {
  started: string;
  updated: string;
  systemName: string | null;
  properties: { name: string; value: string }[];
  streams: number;
  channels: number;
}

interface RunSelectorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every selectable run. */
  runs: RunOption[];
  /** Runs already in scope — shown as "Added" and disabled. */
  scopedRunIds: readonly string[];
  /** Commit the selection; the dialog closes and the parent applies it. */
  onAdd: (runIds: string[]) => void;
  /**
   * Loads one run's details for the preview panel (the dialog never fetches
   * on its own — the caller owns the data). Resolves null when the run's
   * details cannot be loaded. Omitted → the panel degrades to name + system.
   */
  loadDetails?: (runId: string) => Promise<RunDetails | null>;
}

type DetailsState =
  | { id: string; status: 'loading' }
  | { id: string; status: 'ok'; details: RunDetails }
  | { id: string; status: 'error' }
  | null;

/**
 * Run selector dialog (stream-hierarchy D11): the OS file-picker pattern for
 * putting runs into scope — two columns (Mark's approved mockup): a searchable
 * runs-by-system tree on the left, the selected run's basic info on the
 * right (started, system, tags/properties, contents), one Add for the whole
 * selection. A REUSABLE component: everything caller-specific arrives via
 * props (the run list, what's already scoped, the commit callback, the
 * detail loader), so any surface that needs "choose runs" can open it.
 * Explore's tree "+" button is its first home.
 *
 * Conventions kept from the slice-1 dialog (UploadTelemetryDialog): focus
 * starts on the search field, Esc/Cancel close, Enter in the list submits.
 * Runs already in scope stay visible as "Added" (disabled) so the choice
 * never doubles up silently. A run row click previews it on the right
 * (checkbox focus previews too); the checkbox is what selects.
 */
export function RunSelectorDialog({
  open,
  onOpenChange,
  runs,
  scopedRunIds,
  onAdd,
  loadDetails,
}: RunSelectorDialogProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  // Collapsed system groups ("" = the no-system group); empty = all open.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<DetailsState>(null);
  // Detail loads are cached per run for the dialog's open session; the
  // generation guard drops the landing of a preview the user has since
  // clicked away from (the CR-2-1 pattern).
  const detailsCacheRef = useRef(new Map<string, Promise<RunDetails | null>>());
  const previewGenRef = useRef(0);

  // Reset transient state whenever the dialog closes (add or cancel).
  useEffect(() => {
    if (!open) {
      setSearch('');
      setSelected(new Set());
      setPreviewId(null);
      setCollapsed(new Set());
      setDetails(null);
      previewGenRef.current += 1; // invalidate any in-flight detail load
      detailsCacheRef.current = new Map();
    }
  }, [open]);

  const scoped = useMemo(() => new Set(scopedRunIds), [scopedRunIds]);
  const q = search.trim().toLowerCase();

  // Runs grouped by system: named systems alpha, the no-system group last.
  // A run matches the filter on its own name OR its system's name (a system
  // match shows every run under it); groups with nothing visible drop out.
  const groups = useMemo(() => {
    const bySystem = new Map<string, RunOption[]>();
    for (const r of runs) {
      const sys = r.systemName ?? '';
      if (
        q !== '' &&
        !r.name.toLowerCase().includes(q) &&
        !sys.toLowerCase().includes(q)
      ) {
        continue;
      }
      if (!bySystem.has(sys)) bySystem.set(sys, []);
      bySystem.get(sys)!.push(r);
    }
    return [...bySystem.entries()].sort(([a], [b]) =>
      a === '' ? (b === '' ? 0 : 1) : b === '' ? -1 : a.localeCompare(b),
    );
  }, [runs, q]);

  const toggleSystem = (system: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(system)) next.delete(system);
      else next.add(system);
      return next;
    });
  };

  /** Preview a run: right-panel facts via the caller's loader (cached). */
  const preview = (id: string) => {
    setPreviewId(id);
    if (!loadDetails) return;
    let pending = detailsCacheRef.current.get(id);
    if (!pending) {
      pending = loadDetails(id);
      detailsCacheRef.current.set(id, pending);
    }
    const gen = ++previewGenRef.current;
    setDetails({ id, status: 'loading' });
    void pending.then(
      (d) => {
        if (gen !== previewGenRef.current) return; // superseded
        setDetails(d ? { id, status: 'ok', details: d } : { id, status: 'error' });
      },
      () => {
        if (gen !== previewGenRef.current) return;
        setDetails({ id, status: 'error' });
      },
    );
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = () => {
    if (selected.size === 0) return;
    onAdd([...selected]);
    onOpenChange(false);
  };

  const previewRun = runs.find((r) => r.id === previewId) ?? null;
  const okDetails = details?.status === 'ok' ? details.details : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-2xl"
        onOpenAutoFocus={(event) => {
          // Focus starts on the search field (Radix would otherwise focus
          // the first tabbable control — a system disclosure button).
          event.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle asChild>
            <h1 className="font-heading text-sm font-medium">
              Add runs to explore
            </h1>
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-[1.35fr_1fr] sm:gap-0">
            {/* Left: the runs-by-system tree + the filter that drives it. */}
            <div className="min-w-0 sm:border-r sm:border-border sm:pr-3">
              <Input
                ref={searchRef}
                type="search"
                aria-label="Search runs"
                placeholder="Filter runs and systems…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-7 text-xs"
              />
              {/* FIXED height, not max-height: the dialog is translate-
                  centered, so any content-height change re-centers it and
                  shifts every row vertically. The preview panel grows on
                  checkbox focus (onFocus → preview), and with a short
                  filtered list the right column used to drive the dialog
                  height — the re-centering moved the checkbox out from under
                  the cursor between mousedown and mouseup, so the click never
                  fired and the box never toggled (reproduced 10/10 on the
                  production bundle; the old max-h let the dialog shrink with
                  the filter into exactly that regime). A fixed list height
                  keeps the left column taller than the preview panel can
                  ever get, so nothing reflows on preview or filter. */}
              <div
                role="group"
                aria-label="Runs by system"
                className="mt-2 h-72 overflow-y-auto pr-1"
              >
                {runs.length === 0 && (
                  <p className="px-2 py-1 text-sm text-muted-foreground">
                    No runs available.
                  </p>
                )}
                {runs.length > 0 && groups.length === 0 && (
                  <p className="px-2 py-1 text-sm text-muted-foreground">
                    No runs match the search.
                  </p>
                )}
                {groups.map(([system, groupRuns], gi) => {
                  // While filtering every group is forced open (matches must
                  // be reachable without a hunt).
                  const isOpen = q !== '' || !collapsed.has(system);
                  // Index-based: system names can hold spaces (no valid id
                  // chars), and within one render button + group share it.
                  const groupId = `rs-group-${gi}`;
                  return (
                    <div key={system}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-controls={groupId}
                        onClick={() => toggleSystem(system)}
                        className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-sm font-semibold hover:bg-accent"
                      >
                        <CaretRightIcon
                          aria-hidden="true"
                          className={cn(
                            'size-3 shrink-0 text-muted-foreground transition-transform',
                            isOpen && 'rotate-90',
                          )}
                        />
                        <MonitorIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">
                          {system === '' ? 'No system' : system}
                        </span>
                        <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
                          {groupRuns.length}
                        </span>
                      </button>
                      {/* Always mounted so aria-controls never dangles; the
                          hidden attribute is the collapsed state. */}
                      <div id={groupId} hidden={!isOpen}>
                        {groupRuns.map((r) => {
                          const isScoped = scoped.has(r.id);
                          const isPreview = previewId === r.id;
                          const nameId = `rs-run-name-${r.id}`;
                          return (
                            <div
                              key={r.id}
                              className={cn(
                                'flex items-center gap-2 rounded px-2 py-1 text-sm',
                                isPreview && 'bg-accent',
                                isScoped && 'opacity-60',
                              )}
                            >
                              <input
                                type="checkbox"
                                className="size-3.5 shrink-0 accent-[var(--primary)]"
                                checked={selected.has(r.id)}
                                disabled={isScoped}
                                aria-labelledby={nameId}
                                onFocus={() => preview(r.id)}
                                onChange={() => toggle(r.id)}
                              />
                              <CubeIcon
                                aria-hidden="true"
                                className="size-3.5 shrink-0 text-muted-foreground"
                              />
                              {/* The name is the preview trigger: a real
                                  button (native keyboard activation keeps
                                  jsx-a11y happy) but OUT of the tab order —
                                  keyboard preview comes from the checkbox's
                                  focus, so tabbing stays one stop per run. */}
                              <button
                                type="button"
                                tabIndex={-1}
                                aria-label={`Preview ${r.name}`}
                                onClick={() => preview(r.id)}
                                className="min-w-0 flex-1 cursor-default truncate text-left"
                              >
                                <span id={nameId}>{r.name}</span>
                              </button>
                              {isScoped && (
                                <Badge
                                  variant="secondary"
                                  className="ml-auto shrink-0 text-xs"
                                >
                                  Added
                                </Badge>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: the previewed run's basic info. */}
            <div className="min-w-0 sm:pl-3">
              {!previewRun ? (
                <p className="text-xs text-muted-foreground">
                  Select a run to see its details.
                </p>
              ) : (
                <>
                  <h2 className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate" title={previewRun.name}>
                      {previewRun.name}
                    </span>
                    {scoped.has(previewRun.id) && (
                      <Badge
                        variant="secondary"
                        className="shrink-0 text-xs"
                      >
                        Added
                      </Badge>
                    )}
                  </h2>
                  {!loadDetails ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Details are unavailable.
                    </p>
                  ) : details?.id === previewRun.id &&
                    details.status === 'loading' ? (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Spinner className="size-3" aria-hidden="true" />
                      Loading details…
                    </p>
                  ) : details?.id === previewRun.id &&
                    details.status === 'error' ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Could not load details for this run.
                    </p>
                  ) : okDetails && details?.id === previewRun.id ? (
                    <dl className="mt-2 grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1.5 text-xs">
                      <dt className="text-muted-foreground">Started</dt>
                      <dd className="min-w-0 break-words">
                        {new Date(okDetails.started).toLocaleString()}
                      </dd>
                      <dt className="text-muted-foreground">System</dt>
                      <dd className="min-w-0 break-words">
                        {okDetails.systemName ?? 'No system'}
                      </dd>
                      <dt className="text-muted-foreground">Tags</dt>
                      <dd className="min-w-0">
                        {okDetails.properties.length === 0 ? (
                          <span className="text-muted-foreground">
                            No properties
                          </span>
                        ) : (
                          okDetails.properties.map((p, i) => (
                            <span
                              key={`${p.name}-${i}`}
                              className="mr-1 mb-1 inline-block rounded-full border border-border bg-muted px-1.5 font-mono text-[0.6875rem]"
                            >
                              {p.name} = {p.value}
                            </span>
                          ))
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Contents</dt>
                      <dd>
                        {okDetails.streams} stream
                        {okDetails.streams === 1 ? '' : 's'} ·{' '}
                        {okDetails.channels} channels
                      </dd>
                      <dt className="text-muted-foreground">Updated</dt>
                      <dd className="min-w-0 break-words">
                        {new Date(okDetails.updated).toLocaleString()}
                      </dd>
                    </dl>
                  ) : null}
                  {scoped.has(previewRun.id) && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Already in scope — adding is a no-op.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
          <DialogFooter className="mt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={selected.size === 0}>
              {selected.size === 0
                ? 'Add'
                : `Add ${selected.size} run${selected.size === 1 ? '' : 's'}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
