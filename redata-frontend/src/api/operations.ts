// All GraphQL operations live here, typed against the codegen'd result types
// in ./generated/graphql.ts. The TypedDocumentNode annotations give the urql
// hooks full end-to-end typing. After changing the server schema or these
// documents, run `bun run codegen`.
import { gql, type TypedDocumentNode } from '@urql/core';
import type {
  AddRbacRoleMemberMutation,
  AddRbacRoleMemberMutationVariables,
  AdminRoleMembersQuery,
  AdminRoleMembersQueryVariables,
  AdminRolesQuery,
  AdminRolesQueryVariables,
  AdminTagGrantsQuery,
  AdminTagGrantsQueryVariables,
  AdminTagsQuery,
  AdminTagsQueryVariables,
  AnnotationsQuery,
  AnnotationsQueryVariables,
  ApiTokensQuery,
  ApiTokensQueryVariables,
  ArtifactsQuery,
  ArtifactsQueryVariables,
  CreateAnnotationMutation,
  CreateAnnotationMutationVariables,
  CreatePlotSnapshotMutation,
  CreatePlotSnapshotMutationVariables,
  CreateRbacRoleMutation,
  CreateRbacRoleMutationVariables,
  CreateRbacTagMutation,
  CreateRbacTagMutationVariables,
  CreateRunMutation,
  CreateRunMutationVariables,
  DeleteAnnotationMutation,
  DeleteAnnotationMutationVariables,
  DeleteReviewMutation,
  DeleteReviewMutationVariables,
  DeleteRunMutation,
  DeleteRunMutationVariables,
  DeleteRunPropertyMutation,
  DeleteRunPropertyMutationVariables,
  CapabilityProbeQuery,
  CapabilityProbeQueryVariables,
  GroupsQuery,
  GroupsQueryVariables,
  IngestJobsQuery,
  IngestJobsQueryVariables,
  IssueApiTokenMutation,
  IssueApiTokenMutationVariables,
  KeycloakGroupsQuery,
  KeycloakGroupsQueryVariables,
  MeQuery,
  MeQueryVariables,
  MetadataRunsQuery,
  MetadataRunsQueryVariables,
  PlotSnapshotQuery,
  PlotSnapshotQueryVariables,
  PutStateMutation,
  PutStateMutationVariables,
  RemoveRbacRoleMemberMutation,
  RemoveRbacRoleMemberMutationVariables,
  RevokeApiTokenMutation,
  RevokeApiTokenMutationVariables,
  SetRbacTagGrantMutation,
  SetRbacTagGrantMutationVariables,
  SetRbacTagOwnerMutation,
  SetRbacTagOwnerMutationVariables,
  ReviewQuery,
  ReviewQueryVariables,
  ReviewsQuery,
  ReviewsQueryVariables,
  AllReviewsQuery,
  AllReviewsQueryVariables,
  RunChannelsQuery,
  RunChannelsQueryVariables,
  RunQuery,
  RunQueryVariables,
  RunReviewOffensesQuery,
  RunReviewOffensesQueryVariables,
  RunStreamsQuery,
  RunStreamsQueryVariables,
  RunsQuery,
  RunsQueryVariables,
  SeriesQuery,
  SeriesQueryVariables,
  SetRunPropertyMutation,
  SetRunPropertyMutationVariables,
  SystemsQuery,
  SystemsQueryVariables,
  UpdateAnnotationMutation,
  UpdateAnnotationMutationVariables,
  UpdateRunMutation,
  UpdateRunMutationVariables,
  UpdateRunPropertyMutation,
  UpdateRunPropertyMutationVariables,
  UserStateQuery,
  UserStateQueryVariables,
  UsersQuery,
  UsersQueryVariables,
} from './generated/graphql';

export const systemsQuery: TypedDocumentNode<
  SystemsQuery,
  SystemsQueryVariables
> = gql`
  query Systems {
    systems {
      id
      name
      groupId
    }
  }
`;

// The group tree, flat (run-browser D2, direction-round card 3): the
// client assembles the hierarchy from parentId. Counts are the server's
// subtree rollups. Read-only in v1 — the tree is migration-seeded deploy
// data (card 2).
export const groupsQuery: TypedDocumentNode<
  GroupsQuery,
  GroupsQueryVariables
> = gql`
  query Groups {
    groups {
      groupId
      name
      parentId
      systemCount
      runCount
    }
  }
`;

// The browser's bounded metadata fetch (run-browser D3): id, name, system,
// created, properties — no telemetry — for the filtered set, capped at
// METADATA_FETCH_LIMIT rows. This is the facet/search/tree-count universe;
// the server applies the scope filters (system, group subtree, date range),
// the client applies search and property selections over what came back.
export const metadataRunsQuery: TypedDocumentNode<
  MetadataRunsQuery,
  MetadataRunsQueryVariables
> = gql`
  query MetadataRuns(
    $limit: Int
    $offset: Int
    $systemId: ID
    $groupId: ID
    $from: String
    $to: String
  ) {
    runs(
      limit: $limit
      offset: $offset
      systemId: $systemId
      groupId: $groupId
      from: $from
      to: $to
    ) {
      id
      name
      createdAt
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

// The browser's metadata-fetch cap (run-browser D3): 5000 rows ≈ a few
// hundred KB. Hitting it TRUNCATES the facet universe — the pane surfaces
// that ("showing first N — narrow to see more"); silent truncation is
// forbidden.
export const METADATA_FETCH_LIMIT = 5000;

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

// Channel catalog for one run — the tree lazy-loads this, and the
// inspector reuses it (urql dedupes identical in-flight queries;
// there is no cache exchange, so each mount refetches). The optional
// streamId is the tree's per-stream lazy load (stream-hierarchy D6/D7):
// one stream's channels instead of the whole run. Every row carries its
// qualified identity (name is the within-stream name; qualifiedName is
// the canonical, unique-per-run identity) and its stream.
export const runChannelsQuery: TypedDocumentNode<
  RunChannelsQuery,
  RunChannelsQueryVariables
> = gql`
  query RunChannels($runId: ID!, $streamId: ID) {
    runChannels(runId: $runId, streamId: $streamId) {
      id
      name
      qualifiedName
      stream {
        id
        label
      }
      unit
      sourceColumn
      valueType
      metadata
      rowCount
      tsMin
      tsMax
    }
  }
`;

// The run's streams (stream-hierarchy D7's tree skeleton): labels with
// their channel counts, implicit '' first. Streams with no channels are
// not listed (the server hides them). Loaded on run expand.
export const runStreamsQuery: TypedDocumentNode<
  RunStreamsQuery,
  RunStreamsQueryVariables
> = gql`
  query RunStreams($runId: ID!) {
    runStreams(runId: $runId) {
      id
      label
      channelCount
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

// Artifacts list (artifacts design D2): the section's rows. Upload and
// download ride REST (D2 — binary does not belong in the GraphQL body),
// so the section's writes are fetches and the list refetches after them.
export const artifactsQuery: TypedDocumentNode<
  ArtifactsQuery,
  ArtifactsQueryVariables
> = gql`
  query Artifacts($runId: ID!) {
    artifacts(runId: $runId) {
      id
      name
      sizeBytes
      sha256
      contentType
      uploadedBy
      uploadedAt
    }
  }
`;

// Plot query: all plotted channels in one request (ids may span runs), one
// shared bucket axis; Values holds null where a bucket has no samples.
// ValuesMin/ValuesMax mirror Values (plot-resolution D3/D4): the per-bucket
// envelope — null in ALL arrays for an empty bucket, min <= avg <= max
// otherwise (the server enforces the all-or-nothing contract).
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
        timestampsUs
        values
        valuesMin
        valuesMax
      }
    }
  `;

// --- Plot snapshots (plot-link slice) -----------------------------------------

// The frozen plot definition behind a short code: seeds Explore's snapshot
// mode (channels carry the captured labels; the series data is re-queried
// through `seriesQuery` on open). Unknown code → null, not an error (the
// run-not-found convention → the not-found notice). zoomFrom/zoomTo carry
// the visible zoom window when the capture was zoomed (null when unzoomed)
// — the seeded session opens with that window as its initial viewport.
// The session carries NO snapshot-specific chrome (round 6): the seeded
// view is indistinguishable from a self-built session; the URL is the only
// provenance.
export const plotSnapshotQuery: TypedDocumentNode<
  PlotSnapshotQuery,
  PlotSnapshotQueryVariables
> = gql`
  query PlotSnapshot($code: String!) {
    plotSnapshot(code: $code) {
      code
      createdAt
      from
      to
      buckets
      zoomFrom
      zoomTo
      channels {
        id
        name
        unit
        sourceColumn
        rowCount
        tsMin
        tsMax
        runId
        runName
      }
      tags {
        id
        runId
        channelId
        start
        end
        name
        metadata {
          key
          value
        }
        createdAt
        updatedAt
      }
    }
  }
`;

// One-click capture: the server resolves the ids and freezes the catalog rows
// under a fresh code (never touching the lakehouse). The input carries the
// QUERIED range as from/to plus zoomFrom/zoomTo when the user was zoomed
// (D7's zoom refinement — both-or-neither). Only the code comes back — the
// link it addresses is all the UI needs; opening it re-fetches the full
// definition. This is the ONLY snapshot mutation: snapshots are fully
// immutable (round 6 — naming was removed).
export const createPlotSnapshotDocument: TypedDocumentNode<
  CreatePlotSnapshotMutation,
  CreatePlotSnapshotMutationVariables
> = gql`
  mutation CreatePlotSnapshot($input: PlotSnapshotInput!) {
    createPlotSnapshot(input: $input) {
      code
    }
  }
`;

//
// Annotations (the tag slice)
//

// Every tag operation selects the same shape: the anchor (a point when end
// is null, a span when it is set), the optional channel association, and
// the ordered metadata pairs. The anchor times are the server's six-digit
// RFC3339 UTC strings — the app's epoch parser reads them unchanged.
export const annotationsQuery: TypedDocumentNode<
  AnnotationsQuery,
  AnnotationsQueryVariables
> = gql`
  query Annotations($runId: ID!) {
    annotations(runId: $runId) {
      id
      runId
      channelId
      start
      end
      name
      metadata {
        key
        value
      }
      createdAt
      updatedAt
    }
  }
`;

// Tag creation (REQ-ann.create): the server's rejections (empty name,
// unparseable time, end before start, unknown run or channel) surface as
// GraphQL errors with the verbatim reason — the placement form shows them
// in its error line and announces them.
export const createAnnotationDocument: TypedDocumentNode<
  CreateAnnotationMutation,
  CreateAnnotationMutationVariables
> = gql`
  mutation CreateAnnotation($input: AnnotationInput!) {
    createAnnotation(input: $input) {
      id
      runId
      channelId
      start
      end
      name
      metadata {
        key
        value
      }
      createdAt
      updatedAt
    }
  }
`;

// Tag update: name and/or metadata (the given fields apply; the absent
// ones keep their values — the server's field semantics).
export const updateAnnotationDocument: TypedDocumentNode<
  UpdateAnnotationMutation,
  UpdateAnnotationMutationVariables
> = gql`
  mutation UpdateAnnotation($id: ID!, $name: String, $metadata: [KeyValueInput!]) {
    updateAnnotation(id: $id, name: $name, metadata: $metadata) {
      id
      runId
      channelId
      start
      end
      name
      metadata {
        key
        value
      }
      createdAt
      updatedAt
    }
  }
`;

// Tag deletion: permanent (the UI confirms with the destructive idiom —
// REQ-ann.manage).
export const deleteAnnotationDocument: TypedDocumentNode<
  DeleteAnnotationMutation,
  DeleteAnnotationMutationVariables
> = gql`
  mutation DeleteAnnotation($id: ID!) {
    deleteAnnotation(id: $id)
  }
`;

// API tokens (auth design "API tokens"): the account menu's surface. The
// issue mutation's plaintext rides the answer once — the store keeps only
// the sha256, and no later read returns it.
export const apiTokensQuery: TypedDocumentNode<
  ApiTokensQuery,
  ApiTokensQueryVariables
> = gql`
  query ApiTokens {
    apiTokens {
      id
      name
      createdAt
    }
  }
`;

export const issueApiTokenDocument: TypedDocumentNode<
  IssueApiTokenMutation,
  IssueApiTokenMutationVariables
> = gql`
  mutation IssueApiToken($name: String!) {
    issueApiToken(name: $name) {
      token {
        id
        name
        createdAt
      }
      plaintext
    }
  }
`;

export const revokeApiTokenDocument: TypedDocumentNode<
  RevokeApiTokenMutation,
  RevokeApiTokenMutationVariables
> = gql`
  mutation RevokeApiToken($id: ID!) {
    revokeApiToken(id: $id)
  }
`;

export const meQuery: TypedDocumentNode<MeQuery, MeQueryVariables> = gql`
  query Me {
    me {
      subject
      isAdmin
      name
      email
    }
  }
`;

export const usersQuery: TypedDocumentNode<UsersQuery, UsersQueryVariables> = gql`
  query Users {
    users {
      subject
      email
      name
    }
  }
`;

export const userStateQuery: TypedDocumentNode<
  UserStateQuery,
  UserStateQueryVariables
> = gql`
  query UserState {
    state {
      favorites
      views {
        name
        params
      }
      hiddenPresets
    }
  }
`;

export const putStateDocument: TypedDocumentNode<
  PutStateMutation,
  PutStateMutationVariables
> = gql`
  mutation PutState($input: StateInput!) {
    putState(input: $input) {
      favorites
      views {
        name
        params
      }
      hiddenPresets
    }
  }
`;

//
// Reviews (the reviews slice)
//

// Column 1 of the board (D5, amendment A4): EVERY review — running and
// complete — newest first, each carrying its run, the grouping header.
// The board polls this while any review runs (D4). Verifications are not
// selected: column 1 lists reviews; the detail query carries the derived
// set (D2).
export const allReviewsQuery: TypedDocumentNode<
  AllReviewsQuery,
  AllReviewsQueryVariables
> = gql`
  query AllReviews {
    reviews {
      id
      runId
      run {
        id
        name
      }
      name
      status
      verdict
      startedAt
      finishedAt
      schemaVersion
    }
  }
`;

// The deep-linked review (D5): the full detail payload — verifications
// derived from the check rows (D2), each with its aggregate status (D3)
// and its checks. Unknown id → null (the not-found convention): the board
// renders a not-found state rather than an empty one.
export const reviewQuery: TypedDocumentNode<ReviewQuery, ReviewQueryVariables> =
  gql`
    query Review($id: ID!) {
      review(id: $id) {
        id
        runId
        run {
          id
          name
        }
        name
        status
        verdict
        startedAt
        finishedAt
        metadata
        schemaVersion
        verifications {
          name
          status
          firstRecordedAt
          checks {
            verification
            check
            params
            status
            severity
            message
            details
            recordedAt
            offenses {
              channel
              from
              to
            }
            offensesTruncated
          }
        }
      }
    }
  `;

// The Run info section (D6): every review of the run, newest first. The
// section already knows its run, so `run` is not selected; verifications
// are not selected either — the rows deep-link to the board.
export const reviewsQuery: TypedDocumentNode<ReviewsQuery, ReviewsQueryVariables> =
  gql`
    query Reviews($runId: ID!) {
      reviews(runId: $runId) {
        id
        name
        status
        verdict
        startedAt
        finishedAt
      }
    }
  `;

// The review deletion (A5): permanent, cascading the review's check rows
// with it. The gate (creator-or-admin) refuses with the verbatim reason;
// the UI confirms the deletion before calling.
export const deleteReviewDocument: TypedDocumentNode<
  DeleteReviewMutation,
  DeleteReviewMutationVariables
> = gql`
  mutation DeleteReview($id: ID!) {
    deleteReview(id: $id)
  }
`;

// The inspector's Offenses section (amendment A3): the run's reviews with
// the offense anchors their checks recorded, so Explore can merge them
// (the same mergeOffenses the board's chips use) into the lane bands and
// the list. Verifications carry only what the merge and the provenance
// line need — no aggregate status, no message.
export const runReviewOffensesQuery: TypedDocumentNode<
  RunReviewOffensesQuery,
  RunReviewOffensesQueryVariables
> = gql`
  query RunReviewOffenses($runId: ID!) {
    reviews(runId: $runId) {
      id
      name
      verifications {
        checks {
          verification
          check
          params
          offenses {
            channel
            from
            to
          }
        }
      }
    }
  }
`;

//
// The v5 RBAC admin surface (design.md): the /admin page's reads and
// writes. Every document rides the instance-admin gate server-side, and
// the wall rejects the page itself for everyone else — the nav tab
// renders for instance admins only.
//

export const adminRolesQuery: TypedDocumentNode<
  AdminRolesQuery,
  AdminRolesQueryVariables
> = gql`
  query AdminRoles {
    rbacRoles {
      id
      name
    }
  }
`;

export const adminRoleMembersQuery: TypedDocumentNode<
  AdminRoleMembersQuery,
  AdminRoleMembersQueryVariables
> = gql`
  query AdminRoleMembers {
    rbacRoleMembers {
      roleId
      kind
      member
    }
  }
`;

export const adminTagsQuery: TypedDocumentNode<AdminTagsQuery, AdminTagsQueryVariables> = gql`
  query AdminTags {
    rbacTags {
      id
      name
      owner {
        id
        name
      }
    }
  }
`;

export const adminTagGrantsQuery: TypedDocumentNode<
  AdminTagGrantsQuery,
  AdminTagGrantsQueryVariables
> = gql`
  query AdminTagGrants {
    rbacTagGrants {
      tagId
      tier
      role {
        id
        name
      }
    }
  }
`;

export const keycloakGroupsQuery: TypedDocumentNode<
  KeycloakGroupsQuery,
  KeycloakGroupsQueryVariables
> = gql`
  query KeycloakGroups {
    keycloakGroups
  }
`;

export const capabilityProbeQuery: TypedDocumentNode<
  CapabilityProbeQuery,
  CapabilityProbeQueryVariables
> = gql`
  query CapabilityProbe($subject: ID!, $objectType: TaggableObject!, $objectId: ID!) {
    capabilityProbe(subject: $subject, objectType: $objectType, objectId: $objectId) {
      subject
      fullAccess
      tags {
        name
        inheritedFrom
      }
      tiers {
        tier
        granted
        grants {
          tagName
          roleName
          direct
          groups
        }
      }
      capabilities
    }
  }
`;

export const createRbacRoleDocument: TypedDocumentNode<
  CreateRbacRoleMutation,
  CreateRbacRoleMutationVariables
> = gql`
  mutation CreateRbacRole($name: String!) {
    createRbacRole(name: $name) {
      id
      name
    }
  }
`;

export const addRbacRoleMemberDocument: TypedDocumentNode<
  AddRbacRoleMemberMutation,
  AddRbacRoleMemberMutationVariables
> = gql`
  mutation AddRbacRoleMember($roleId: ID!, $kind: MemberKind!, $member: String!) {
    addRbacRoleMember(roleId: $roleId, kind: $kind, member: $member)
  }
`;

export const removeRbacRoleMemberDocument: TypedDocumentNode<
  RemoveRbacRoleMemberMutation,
  RemoveRbacRoleMemberMutationVariables
> = gql`
  mutation RemoveRbacRoleMember($roleId: ID!, $kind: MemberKind!, $member: String!) {
    removeRbacRoleMember(roleId: $roleId, kind: $kind, member: $member)
  }
`;

export const createRbacTagDocument: TypedDocumentNode<
  CreateRbacTagMutation,
  CreateRbacTagMutationVariables
> = gql`
  mutation CreateRbacTag($name: String!, $ownerRoleId: ID!) {
    createRbacTag(name: $name, ownerRoleId: $ownerRoleId) {
      id
      name
      owner {
        id
        name
      }
    }
  }
`;

export const setRbacTagOwnerDocument: TypedDocumentNode<
  SetRbacTagOwnerMutation,
  SetRbacTagOwnerMutationVariables
> = gql`
  mutation SetRbacTagOwner($tagId: ID!, $ownerRoleId: ID!) {
    setRbacTagOwner(tagId: $tagId, ownerRoleId: $ownerRoleId) {
      id
      name
      owner {
        id
        name
      }
    }
  }
`;

export const setRbacTagGrantDocument: TypedDocumentNode<
  SetRbacTagGrantMutation,
  SetRbacTagGrantMutationVariables
> = gql`
  mutation SetRbacTagGrant(
    $tagId: ID!
    $tier: Tier!
    $roleId: ID!
    $granted: Boolean!
  ) {
    setRbacTagGrant(tagId: $tagId, tier: $tier, roleId: $roleId, granted: $granted)
  }
`;
