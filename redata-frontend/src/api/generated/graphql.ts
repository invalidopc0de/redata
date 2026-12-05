/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type NewRun = {
  name: string;
  systemId?: string | number | null | undefined;
};

export type NewRunProperty = {
  name: string;
  runId: string | number;
  value: string;
};

export type UpdateRun = {
  id: string | number;
  name: string;
};

export type UpdateRunProperty = {
  id: string | number;
  value: string;
};

export type SystemsQueryVariables = Exact<{ [key: string]: never; }>;


export type SystemsQuery = { systems: Array<{ id: string, name: string }> };

export type RunsQueryVariables = Exact<{
  limit?: number | null | undefined;
  offset?: number | null | undefined;
}>;


export type RunsQuery = { runs: Array<{ id: string, name: string, createdAt: string, system: { id: string, name: string } | null }> };

export type RunQueryVariables = Exact<{
  id: string | number;
}>;


export type RunQuery = { run: { id: string, name: string, createdAt: string, updatedAt: string, system: { id: string, name: string } | null, properties: Array<{ id: string, name: string, value: string }> } | null };

export type CreateRunMutationVariables = Exact<{
  input: NewRun;
}>;


export type CreateRunMutation = { createRun: { id: string, name: string } };

export type UpdateRunMutationVariables = Exact<{
  input: UpdateRun;
}>;


export type UpdateRunMutation = { updateRun: { id: string, name: string } };

export type DeleteRunMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteRunMutation = { deleteRun: boolean };

export type SetRunPropertyMutationVariables = Exact<{
  input: NewRunProperty;
}>;


export type SetRunPropertyMutation = { setRunProperty: { id: string, name: string, value: string } };

export type UpdateRunPropertyMutationVariables = Exact<{
  input: UpdateRunProperty;
}>;


export type UpdateRunPropertyMutation = { updateRunProperty: { id: string, name: string, value: string } };

export type DeleteRunPropertyMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteRunPropertyMutation = { deleteRunProperty: boolean };
