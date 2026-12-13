import type { ChannelRow } from '@/api/timeseries';

/**
 * A tree node the parent can act on. `path` is the dot-joined qualified path
 * from the run root (the run node's is ''); boundary nodes carry the stream
 * id (expanding one lazy-loads that stream's channels); leaf nodes carry the
 * channel row.
 *
 * Lives outside ChannelTree.tsx together with nodeKey so the tree component
 * exports only components (the react-refresh rule — CR-4-9).
 */
export interface TreeNodeRef {
  kind: 'run' | 'stream' | 'group' | 'channel';
  runId: string;
  path: string;
  streamId?: string;
  channel?: ChannelRow;
}

/** The stable identity of a node: expansion state and roving focus key it. */
export function nodeKey(
  ref: Pick<TreeNodeRef, 'kind' | 'runId' | 'path'>,
): string {
  return ref.kind === 'run'
    ? `run:${ref.runId}`
    : `node:${ref.runId}:${ref.path}`;
}
