import { WarningOctagonIcon } from '@phosphor-icons/react';
import { useQuery } from 'urql';
import { runQuery } from '@/api/operations';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';
import type { FlatGroup, FlatSystem } from '@/lib/treeModel';
import { RunDetail } from './RunDetail';

interface RunDetailPaneProps {
  /** The selected run's id ('' = nothing selected). */
  runId: string;
  systems: FlatSystem[];
  groups: FlatGroup[];
  /** The selected run was deleted: the page clears the run param. */
  onRunDeleted: () => void;
}

/** The group · system crumb for the selected run (D4's right pane top).
 * A system-less run shows the dash placeholder — the "No system" fact
 * lives in the run's own subheader, not duplicated here. */
function crumbFor(
  run: { system?: { id: string; name: string } | null } | null | undefined,
  systems: FlatSystem[],
  groups: FlatGroup[],
): string {
  if (!run?.system) return '—';
  const system = systems.find((s) => s.id === run.system!.id);
  const parts: string[] = [];
  let groupId = system?.groupId ?? null;
  const byId = new Map(groups.map((g) => [g.groupId, g]));
  // Walk up the group chain (bounded by the tree's depth — a cycle would
  // hang the loop; the seeded tree is acyclic by construction).
  const seen = new Set<string>();
  while (groupId && !seen.has(groupId)) {
    seen.add(groupId);
    const group = byId.get(groupId);
    if (!group) break;
    parts.unshift(group.name);
    groupId = group.parentId;
  }
  parts.push(run.system.name);
  return parts.join(' · ');
}

/**
 * The browser's right pane (run-browser D4): the selected run's details —
 * RunDetail, the old RunInfo page's content lifted whole.
 */
export function RunDetailPane({
  runId,
  systems,
  groups,
  onRunDeleted,
}: RunDetailPaneProps) {
  const [runState, refetchRun] = useQuery({
    query: runQuery,
    variables: { id: runId },
    // Skip the fetch entirely when nothing is selected.
    pause: runId === '',
  });

  const run = runState.data?.run ?? null;

  if (runId === '') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <p className="text-sm text-muted-foreground">
          Select a run to inspect it.
        </p>
      </div>
    );
  }

  if (runState.fetching && !runState.data) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Spinner />
      </div>
    );
  }

  if (runState.error) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <WarningOctagonIcon aria-hidden="true" />
          <AlertDescription>{runState.error.message}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!run) {
    // run-deleted / unknown id: loud, not a blank pane (US-runb.inspect).
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="text-center">
          <p className="text-sm font-medium">Run not found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            This run does not exist (or was deleted).
          </p>
        </div>
      </div>
    );
  }

  const refetchRunDetails = () => {
    void refetchRun();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b px-3 py-1.5 text-[10px] tracking-wide text-muted-foreground uppercase">
        {crumbFor(run, systems, groups)}
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
        <RunDetail
          run={run}
          onRunChanged={refetchRunDetails}
          onRunDeleted={onRunDeleted}
        />
      </div>
    </div>
  );
}
