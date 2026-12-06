// All GraphQL operations live here, typed against the codegen'd result types
// in ./generated/graphql.ts. The TypedDocumentNode annotations give the urql
// hooks full end-to-end typing. After changing the server schema or these
// documents, run `bun run codegen`.
import { gql, type TypedDocumentNode } from '@urql/core';
import type {
  CreateRunMutation,
  CreateRunMutationVariables,
  DeleteRunMutation,
  DeleteRunMutationVariables,
  DeleteRunPropertyMutation,
  DeleteRunPropertyMutationVariables,
  IngestJobsQuery,
  IngestJobsQueryVariables,
  RunChannelsQuery,
  RunChannelsQueryVariables,
  RunQuery,
  RunQueryVariables,
  RunsQuery,
  RunsQueryVariables,
  SeriesQuery,
  SeriesQueryVariables,
  SetRunPropertyMutation,
  SetRunPropertyMutationVariables,
  SystemsQuery,
  SystemsQueryVariables,
  UpdateRunMutation,
  UpdateRunMutationVariables,
  UpdateRunPropertyMutation,
  UpdateRunPropertyMutationVariables,
} from './generated/graphql';

export const systemsQuery: TypedDocumentNode<
  SystemsQuery,
  SystemsQueryVariables
> = gql`
  query Systems {
    systems {
      id
      name
    }
  }
`;

export const runsQuery: TypedDocumentNode<RunsQuery, RunsQueryVariables> = gql`
  query Runs($limit: Int, $offset: Int) {
    runs(limit: $limit, offset: $offset) {
      id
      name
      createdAt
      system {
        id
        name
      }
    }
  }
`;

export const runQuery: TypedDocumentNode<RunQuery, RunQueryVariables> = gql`
  query Run($id: ID!) {
    run(id: $id) {
      id
      name
      createdAt
      updatedAt
      system {
        id
        name
      }
      properties {
        id
        name
        value
      }
    }
  }
`;

export const createRunDocument: TypedDocumentNode<
  CreateRunMutation,
  CreateRunMutationVariables
> = gql`
  mutation CreateRun($input: NewRun!) {
    createRun(input: $input) {
      id
      name
    }
  }
`;

export const updateRunDocument: TypedDocumentNode<
  UpdateRunMutation,
  UpdateRunMutationVariables
> = gql`
  mutation UpdateRun($input: UpdateRun!) {
    updateRun(input: $input) {
      id
      name
    }
  }
`;

export const deleteRunDocument: TypedDocumentNode<
  DeleteRunMutation,
  DeleteRunMutationVariables
> = gql`
  mutation DeleteRun($id: ID!) {
    deleteRun(id: $id)
  }
`;

export const setRunPropertyDocument: TypedDocumentNode<
  SetRunPropertyMutation,
  SetRunPropertyMutationVariables
> = gql`
  mutation SetRunProperty($input: NewRunProperty!) {
    setRunProperty(input: $input) {
      id
      name
      value
    }
  }
`;

export const updateRunPropertyDocument: TypedDocumentNode<
  UpdateRunPropertyMutation,
  UpdateRunPropertyMutationVariables
> = gql`
  mutation UpdateRunProperty($input: UpdateRunProperty!) {
    updateRunProperty(input: $input) {
      id
      name
      value
    }
  }
`;

export const deleteRunPropertyDocument: TypedDocumentNode<
  DeleteRunPropertyMutation,
  DeleteRunPropertyMutationVariables
> = gql`
  mutation DeleteRunProperty($id: ID!) {
    deleteRunProperty(id: $id)
  }
`;

// --- Timeseries (slice 2) ---------------------------------------------------

// Channel catalog for one run — the tree lazy-loads this on run expand, and
// the inspector/RunInfo channels table reuse it (urql dedupes identical
// in-flight queries; there is no cache exchange, so each mount refetches).
export const runChannelsQuery: TypedDocumentNode<
  RunChannelsQuery,
  RunChannelsQueryVariables
> = gql`
  query RunChannels($runId: ID!) {
    runChannels(runId: $runId) {
      id
      name
      unit
      sourceColumn
      rowCount
      tsMin
      tsMax
    }
  }
`;

export const ingestJobsQuery: TypedDocumentNode<
  IngestJobsQuery,
  IngestJobsQueryVariables
> = gql`
  query IngestJobs($runId: ID!) {
    ingestJobs(runId: $runId) {
      id
      filename
      sizeBytes
      status
      error
      channelCount
      timeColumn
      createdAt
      updatedAt
    }
  }
`;

// Plot query: all plotted channels in one request (ids may span runs), one
// shared bucket axis; Values holds null where a bucket has no samples.
export const seriesQuery: TypedDocumentNode<SeriesQuery, SeriesQueryVariables> =
  gql`
    query Series($input: SeriesInput!) {
      series(input: $input) {
        channel {
          id
          name
          unit
        }
        timestamps
        values
      }
    }
  `;
