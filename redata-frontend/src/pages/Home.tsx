import { useState, type FormEvent } from 'react';
import {
  MagnifyingGlassIcon,
  PlusIcon,
  TrayIcon,
  WarningOctagonIcon,
} from '@phosphor-icons/react';
import { useMutation, useQuery } from 'urql';
import { Link, useSearchParams } from 'react-router';
import Nav from '../components/Nav';
import { RunFilterBar } from '../components/RunFilterBar';
import { useInertBackground } from '../a11y/useInertBackground';
import {
  isRunFiltersActive,
  runFilterPredicate,
  type RunFilters,
} from '../lib/runFilters';
import { createRunDocument, runsQuery, systemsQuery } from '../api/operations';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';

// The server caps run lists at 500 (its default is 50); filtering is
// client-side until server-side search lands (a later roadmap-adjacent
// item) — the same cap the old standalone Search page fetched under.
const RUNS_FETCH_LIMIT = 500;

function Home() {
  const [runsState, refetchRuns] = useQuery({
    query: runsQuery,
    variables: { limit: RUNS_FETCH_LIMIT },
  });
  const [systemsState] = useQuery({ query: systemsQuery });

  // The New Run dialog's system choices. The "none" sentinel maps to no
  // system, matching the filter bar's empty-value convention.
  const systemItems = [
    { label: 'No system', value: 'none' },
    ...(systemsState.data?.systems ?? []).map((system) => ({
      label: system.name,
      value: system.id,
    })),
  ];

  // Run-list filters live in the URL — shareable, surviving refresh and
  // back/forward — and are the single source of truth for the RunFilterBar.
  // Empty values are omitted so the address stays clean.
  const [searchParams, setSearchParams] = useSearchParams();
  const filters: RunFilters = {
    q: searchParams.get('q') ?? '',
    system: searchParams.get('system') ?? '',
    from: searchParams.get('from') ?? '',
    to: searchParams.get('to') ?? '',
  };
  const updateFilters = (patch: Partial<RunFilters>) => {
    const next = { ...filters, ...patch };
    const params = new URLSearchParams();
    if (next.q) params.set('q', next.q);
    if (next.system) params.set('system', next.system);
    if (next.from) params.set('from', next.from);
    if (next.to) params.set('to', next.to);
    // replace: filter tweaks must not spam the history stack per keystroke.
    setSearchParams(params, { replace: true });
  };

  const [newRunOpen, setNewRunOpen] = useState(false);
  useInertBackground(newRunOpen);
  const [runName, setRunName] = useState('');
  const [runSystemId, setRunSystemId] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [, createRun] = useMutation(createRunDocument);

  // Native constraint validation gates submission (required name): the
  // browser blocks the submit, shows its bubble, and focuses the first
  // invalid field — so the button stays enabled (Modern Web Guidance).
  const submitNewRun = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError(null);
    setSubmitting(true);
    const result = await createRun({
      input: { name: runName.trim(), systemId: runSystemId || undefined },
    });
    setSubmitting(false);
    if (result.error) {
      setCreateError(result.error.message);
      return;
    }
    setNewRunOpen(false);
    setRunName('');
    setRunSystemId('');
    refetchRuns();
  };

  const runs = runsState.data?.runs ?? [];
  const matchesFilters = runFilterPredicate(filters);
  const visibleRuns = runs.filter(matchesFilters);
  const filtersActive = isRunFiltersActive(filters);

  // Count-line fragments: the list always says what it is showing and why
  // (feedback for the gulf of evaluation).
  const dayLabel = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString();
  const systemName = filters.system
    ? (systemsState.data?.systems.find((s) => s.id === filters.system)?.name ??
      '—')
    : '';
  const createdPart =
    filters.from && filters.to
      ? `${dayLabel(filters.from)} – ${dayLabel(filters.to)}`
      : filters.from
        ? `from ${dayLabel(filters.from)}`
        : filters.to
          ? `until ${dayLabel(filters.to)}`
          : '';

  return (
    <>
      <Nav />
      {/* The Runs column is narrower than the other pages': the list is
          three short columns, and the filter bar matches its width. */}
      <main className="mx-auto w-full max-w-[720px] px-4 pt-6 pb-12">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight">Runs</h1>
          <Button onClick={() => setNewRunOpen(true)}>
            <PlusIcon aria-hidden="true" data-icon="inline-start" />
            New Run
          </Button>
        </div>

        <div className="mb-3">
          <RunFilterBar
            filters={filters}
            onChange={updateFilters}
            systems={systemsState.data?.systems ?? []}
          />
        </div>

        {filtersActive && !runsState.fetching && !runsState.error && (
          <p className="mb-2 text-muted-foreground">
            {visibleRuns.length} of {runs.length} runs
            {filters.q.trim() ? ` matching "${filters.q.trim()}"` : ''}
            {filters.system ? ` · system: ${systemName}` : ''}
            {createdPart ? ` · created ${createdPart}` : ''}
            {runs.length >= RUNS_FETCH_LIMIT
              ? ` (most recent ${RUNS_FETCH_LIMIT})`
              : ''}
          </p>
        )}

        {/* Unfiltered but at the server cap: disclose the truncation — a
            silent cap misleads (the old Search page always showed it). */}
        {!filtersActive &&
          !runsState.fetching &&
          !runsState.error &&
          runs.length >= RUNS_FETCH_LIMIT && (
            <p className="mb-2 text-muted-foreground">
              Showing the most recent {RUNS_FETCH_LIMIT} runs.
            </p>
          )}

        {runsState.fetching && <Spinner />}
        {runsState.error && (
          <Alert variant="destructive">
            <WarningOctagonIcon aria-hidden="true" />
            <AlertDescription>{runsState.error.message}</AlertDescription>
          </Alert>
        )}

        {!runsState.fetching &&
          !runsState.error &&
          (runs.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <TrayIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No runs yet</EmptyTitle>
                <EmptyDescription>
                  Create the first run to start recording test data.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={() => setNewRunOpen(true)}>
                  <PlusIcon aria-hidden="true" data-icon="inline-start" />
                  New Run
                </Button>
              </EmptyContent>
            </Empty>
          ) : visibleRuns.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MagnifyingGlassIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No matching runs</EmptyTitle>
                <EmptyDescription>
                  Try broadening or clearing the filters.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Table
              containerProps={{
                role: 'region',
                'aria-label': 'Runs',
                tabIndex: 0,
              }}
            >
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Name</TableHead>
                  <TableHead scope="col">System</TableHead>
                  <TableHead scope="col">Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRuns.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell>
                      <Link
                        to={`/run/${run.id}`}
                        className="text-link hover:underline"
                      >
                        {run.name}
                      </Link>
                    </TableCell>
                    <TableCell>{run.system?.name ?? '—'}</TableCell>
                    <TableCell>
                      {new Date(run.createdAt).toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ))}
      </main>

      <Dialog
        open={newRunOpen}
        onOpenChange={setNewRunOpen}
        disablePointerDismissal
      >
        {/* Draft is preserved on error/dismiss; outside clicks never
                    close the form (slice-1 behavior), Esc still does. */}
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            {/* h1: the modal is its own heading scope
                (Modern Web Guidance; slice-1 titleTagName="h1"). */}
            <DialogTitle render={<h1>New Run</h1>} />
          </DialogHeader>
          <form onSubmit={submitNewRun}>
            <FieldGroup className="gap-3">
              <Field>
                <FieldLabel htmlFor="new-run-name">Name</FieldLabel>
                <Input
                  id="new-run-name"
                  name="name"
                  required
                  placeholder="static fire #1"
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="new-run-system">System</FieldLabel>
                {/* Hint above the control so select popups never
                                    cover it (Modern Web Guidance). */}
                <FieldDescription id="new-run-system-hint">
                  Optional. Immutable after creation.
                </FieldDescription>
                <Select
                  items={systemItems}
                  value={runSystemId || 'none'}
                  onValueChange={(v) =>
                    setRunSystemId(v && v !== 'none' ? v : '')
                  }
                >
                  <SelectTrigger
                    id="new-run-system"
                    aria-describedby="new-run-system-hint"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {systemItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              {createError && (
                <Alert variant="destructive">
                  <WarningOctagonIcon aria-hidden="true" />
                  <AlertDescription>{createError}</AlertDescription>
                </Alert>
              )}
            </FieldGroup>
            <DialogFooter className="mt-3">
              <DialogClose render={<Button type="button" variant="outline" />}>
                Cancel
              </DialogClose>
              <Button type="submit" disabled={submitting}>
                {submitting ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <PlusIcon aria-hidden="true" data-icon="inline-start" />
                )}
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default Home;
