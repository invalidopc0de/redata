/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type AnnotationInput = {
  channelId?: string | number | null | undefined;
  end?: string | null | undefined;
  metadata?: Array<KeyValueInput> | null | undefined;
  name: string;
  runId: string | number;
  start: string;
};

export type CheckSeverity =
  | 'ERROR'
  | 'WARNING';

export type CheckStatus =
  | 'ERROR'
  | 'FAIL'
  | 'PASS'
  | 'SKIP';

export type IngestJobStatus =
  | 'COMPLETE'
  | 'FAILED'
  | 'INGESTING'
  | 'RECEIVED';

export type KeyValueInput = {
  key: string;
  value: string;
};

export type MemberKind =
  | 'GROUP'
  | 'USER';

export type NewRun = {
  name: string;
  systemId?: string | number | null | undefined;
};

export type NewRunProperty = {
  name: string;
  runId: string | number;
  value: string;
};

export type PlotSnapshotInput = {
  buckets?: number | null | undefined;
  channelIds: Array<string | number>;
  from: string;
  to: string;
  zoomFrom?: string | null | undefined;
  zoomTo?: string | null | undefined;
};

export type ReviewStatus =
  | 'COMPLETE'
  | 'RUNNING';

export type ReviewVerdict =
  | 'FAIL'
  | 'INCOMPLETE'
  | 'PASS';

export type SavedViewInput = {
  name: string;
  params: string;
};

export type SeriesInput = {
  buckets?: number | null | undefined;
  channelIds: Array<string | number>;
  from: string;
  to: string;
};

export type StateInput = {
  favorites: Array<string>;
  hiddenPresets: Array<string>;
  views: Array<SavedViewInput>;
};

export type TaggableObject =
  | 'GROUP'
  | 'RUN'
  | 'SYSTEM';

export type Tier =
  | 'ADMIN'
  | 'EDITOR'
  | 'REVIEWER'
  | 'UPLOADER'
  | 'VIEWER';

export type UpdateRun = {
  id: string | number;
  name: string;
};

export type UpdateRunProperty = {
  id: string | number;
  value: string;
};

export type VerificationStatus =
  | 'ERROR'
  | 'FAIL'
  | 'PASS'
  | 'SKIP'
  | 'WARNING';

export type SystemsQueryVariables = Exact<{ [key: string]: never; }>;


export type SystemsQuery = { systems: Array<{ id: string, name: string, groupId: string | null }> };

export type GroupsQueryVariables = Exact<{ [key: string]: never; }>;


export type GroupsQuery = { groups: Array<{ groupId: string, name: string, parentId: string | null, systemCount: number, runCount: number }> };

export type MetadataRunsQueryVariables = Exact<{
  limit?: number | null | undefined;
  offset?: number | null | undefined;
  systemId?: string | number | null | undefined;
  groupId?: string | number | null | undefined;
  from?: string | null | undefined;
  to?: string | null | undefined;
}>;


export type MetadataRunsQuery = { runs: Array<{ id: string, name: string, createdAt: string, system: { id: string, name: string } | null, properties: Array<{ id: string, name: string, value: string }> }> };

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

export type RunChannelsQueryVariables = Exact<{
  runId: string | number;
  streamId?: string | number | null | undefined;
}>;


export type RunChannelsQuery = { runChannels: Array<{ id: string, name: string, qualifiedName: string, unit: string | null, sourceColumn: string, valueType: string | null, metadata: string, rowCount: number | null, tsMin: string | null, tsMax: string | null, stream: { id: string, label: string } }> };

export type RunStreamsQueryVariables = Exact<{
  runId: string | number;
}>;


export type RunStreamsQuery = { runStreams: Array<{ id: string, label: string, channelCount: number }> };

export type IngestJobsQueryVariables = Exact<{
  runId: string | number;
}>;


export type IngestJobsQuery = { ingestJobs: Array<{ id: string, filename: string, sizeBytes: number, status: IngestJobStatus, error: string | null, channelCount: number | null, timeColumn: string | null, createdAt: string, updatedAt: string }> };

export type ArtifactsQueryVariables = Exact<{
  runId: string | number;
}>;


export type ArtifactsQuery = { artifacts: Array<{ id: string, name: string, sizeBytes: number, sha256: string, contentType: string | null, uploadedBy: string, uploadedAt: string }> };

export type SeriesQueryVariables = Exact<{
  input: SeriesInput;
}>;


export type SeriesQuery = { series: Array<{ timestamps: Array<number>, timestampsUs: Array<number>, values: Array<number | null>, valuesMin: Array<number | null>, valuesMax: Array<number | null>, channel: { id: string, name: string, unit: string | null } }> };

export type PlotSnapshotQueryVariables = Exact<{
  code: string;
}>;


export type PlotSnapshotQuery = { plotSnapshot: { code: string, createdAt: string, from: string, to: string, buckets: number, zoomFrom: string | null, zoomTo: string | null, channels: Array<{ id: string, name: string, unit: string | null, sourceColumn: string, rowCount: number | null, tsMin: string | null, tsMax: string | null, runId: string, runName: string }>, tags: Array<{ id: string, runId: string, channelId: string | null, start: string, end: string | null, name: string, createdAt: string, updatedAt: string, metadata: Array<{ key: string, value: string }> }> } | null };

export type CreatePlotSnapshotMutationVariables = Exact<{
  input: PlotSnapshotInput;
}>;


export type CreatePlotSnapshotMutation = { createPlotSnapshot: { code: string } };

export type AnnotationsQueryVariables = Exact<{
  runId: string | number;
}>;


export type AnnotationsQuery = { annotations: Array<{ id: string, runId: string, channelId: string | null, start: string, end: string | null, name: string, createdAt: string, updatedAt: string, metadata: Array<{ key: string, value: string }> }> };

export type CreateAnnotationMutationVariables = Exact<{
  input: AnnotationInput;
}>;


export type CreateAnnotationMutation = { createAnnotation: { id: string, runId: string, channelId: string | null, start: string, end: string | null, name: string, createdAt: string, updatedAt: string, metadata: Array<{ key: string, value: string }> } };

export type UpdateAnnotationMutationVariables = Exact<{
  id: string | number;
  name?: string | null | undefined;
  metadata?: Array<KeyValueInput> | KeyValueInput | null | undefined;
}>;


export type UpdateAnnotationMutation = { updateAnnotation: { id: string, runId: string, channelId: string | null, start: string, end: string | null, name: string, createdAt: string, updatedAt: string, metadata: Array<{ key: string, value: string }> } };

export type DeleteAnnotationMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteAnnotationMutation = { deleteAnnotation: boolean };

export type ApiTokensQueryVariables = Exact<{ [key: string]: never; }>;


export type ApiTokensQuery = { apiTokens: Array<{ id: string, name: string, createdAt: string }> };

export type IssueApiTokenMutationVariables = Exact<{
  name: string;
}>;


export type IssueApiTokenMutation = { issueApiToken: { plaintext: string, token: { id: string, name: string, createdAt: string } } };

export type RevokeApiTokenMutationVariables = Exact<{
  id: string | number;
}>;


export type RevokeApiTokenMutation = { revokeApiToken: boolean };

export type MeQueryVariables = Exact<{ [key: string]: never; }>;


export type MeQuery = { me: { subject: string, isAdmin: boolean, name: string | null, email: string | null } };

export type UsersQueryVariables = Exact<{ [key: string]: never; }>;


export type UsersQuery = { users: Array<{ subject: string, email: string, name: string }> };

export type UserStateQueryVariables = Exact<{ [key: string]: never; }>;


export type UserStateQuery = { state: { favorites: Array<string>, hiddenPresets: Array<string>, views: Array<{ name: string, params: string }> } };

export type PutStateMutationVariables = Exact<{
  input: StateInput;
}>;


export type PutStateMutation = { putState: { favorites: Array<string>, hiddenPresets: Array<string>, views: Array<{ name: string, params: string }> } };

export type AllReviewsQueryVariables = Exact<{ [key: string]: never; }>;


export type AllReviewsQuery = { reviews: Array<{ id: string, runId: string, name: string, status: ReviewStatus, verdict: ReviewVerdict | null, startedAt: string, finishedAt: string | null, schemaVersion: number, run: { id: string, name: string } }> };

export type ReviewQueryVariables = Exact<{
  id: string | number;
}>;


export type ReviewQuery = { review: { id: string, runId: string, name: string, status: ReviewStatus, verdict: ReviewVerdict | null, startedAt: string, finishedAt: string | null, metadata: string, schemaVersion: number, run: { id: string, name: string }, verifications: Array<{ name: string, status: VerificationStatus, firstRecordedAt: string, checks: Array<{ verification: string, check: string, params: string, status: CheckStatus, severity: CheckSeverity, message: string, details: string | null, recordedAt: string, offensesTruncated: number, offenses: Array<{ channel: string, from: string, to: string | null }> }> }> } | null };

export type ReviewsQueryVariables = Exact<{
  runId: string | number;
}>;


export type ReviewsQuery = { reviews: Array<{ id: string, name: string, status: ReviewStatus, verdict: ReviewVerdict | null, startedAt: string, finishedAt: string | null }> };

export type DeleteReviewMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteReviewMutation = { deleteReview: boolean };

export type RunReviewOffensesQueryVariables = Exact<{
  runId: string | number;
}>;


export type RunReviewOffensesQuery = { reviews: Array<{ id: string, name: string, verifications: Array<{ checks: Array<{ verification: string, check: string, params: string, offenses: Array<{ channel: string, from: string, to: string | null }> }> }> }> };

export type AdminRolesQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminRolesQuery = { rbacRoles: Array<{ id: string, name: string }> };

export type AdminRoleMembersQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminRoleMembersQuery = { rbacRoleMembers: Array<{ roleId: string, kind: MemberKind, member: string }> };

export type AdminTagsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminTagsQuery = { rbacTags: Array<{ id: string, name: string, owner: { id: string, name: string } }> };

export type AdminTagGrantsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminTagGrantsQuery = { rbacTagGrants: Array<{ tagId: string, tier: Tier, role: { id: string, name: string } }> };

export type KeycloakGroupsQueryVariables = Exact<{ [key: string]: never; }>;


export type KeycloakGroupsQuery = { keycloakGroups: Array<string> };

export type CapabilityProbeQueryVariables = Exact<{
  subject: string | number;
  objectType: TaggableObject;
  objectId: string | number;
}>;


export type CapabilityProbeQuery = { capabilityProbe: { subject: string, fullAccess: boolean, capabilities: Array<string>, tags: Array<{ name: string, inheritedFrom: string | null }>, tiers: Array<{ tier: Tier, granted: boolean, grants: Array<{ tagName: string, roleName: string, direct: boolean, groups: Array<string> }> }> } };

export type CreateRbacRoleMutationVariables = Exact<{
  name: string;
}>;


export type CreateRbacRoleMutation = { createRbacRole: { id: string, name: string } };

export type AddRbacRoleMemberMutationVariables = Exact<{
  roleId: string | number;
  kind: MemberKind;
  member: string;
}>;


export type AddRbacRoleMemberMutation = { addRbacRoleMember: boolean };

export type RemoveRbacRoleMemberMutationVariables = Exact<{
  roleId: string | number;
  kind: MemberKind;
  member: string;
}>;


export type RemoveRbacRoleMemberMutation = { removeRbacRoleMember: boolean };

export type CreateRbacTagMutationVariables = Exact<{
  name: string;
  ownerRoleId: string | number;
}>;


export type CreateRbacTagMutation = { createRbacTag: { id: string, name: string, owner: { id: string, name: string } } };

export type SetRbacTagOwnerMutationVariables = Exact<{
  tagId: string | number;
  ownerRoleId: string | number;
}>;


export type SetRbacTagOwnerMutation = { setRbacTagOwner: { id: string, name: string, owner: { id: string, name: string } } };

export type SetRbacTagGrantMutationVariables = Exact<{
  tagId: string | number;
  tier: Tier;
  roleId: string | number;
  granted: boolean;
}>;


export type SetRbacTagGrantMutation = { setRbacTagGrant: boolean };
