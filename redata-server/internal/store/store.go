// Package store is reData's persistence layer: domain types, store
// interfaces, and the PostgreSQL implementation.
//
// Resolvers depend on the interfaces, never on *Postgres directly, so they
// can be tested with in-memory fakes. The PostgreSQL implementation loads
// Run.System and Run.Properties eagerly so resolvers never issue N+1 queries.
package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
)

// Sentinel errors returned by store implementations. Resolvers map these to
// user-facing GraphQL errors; anything else is an internal failure.
var (
	// ErrNotFound means the requested row does not exist (or a foreign key
	// referenced a missing row).
	ErrNotFound = errors.New("not found")
	// ErrAlreadyExists means a unique constraint was violated.
	ErrAlreadyExists = errors.New("already exists")
	// ErrChunkConflict: the chunk_id is globally unique and the existing
	// job belongs to a different run — re-submitting that chunkId against
	// this run is a client error, not a dedup hit (returning the other
	// run's job would silently drop this run's data).
	ErrChunkConflict = errors.New("chunk id already used by another run")
)

// System is a hardware system under test that runs belong to. GroupID is
// the system's owning SystemGroup (run-browser D1); nil is the implicit
// root — membership is one-to-many, so a system appears in exactly one
// group path.
type System struct {
	ID      uuid.UUID
	Name    string
	GroupID *uuid.UUID
}

// SystemGroup is a recursive grouping node over systems (run-browser D1):
// a location, a type ("Launch Sites"), etc. ParentID nil is the implicit
// root. SystemCount and RunCount are SUBTREE rollups (the group's own
// descendants' systems and their runs), computed by ListGroups — they are
// zero on a group row fetched by any other path.
type SystemGroup struct {
	ID          uuid.UUID
	ParentID    *uuid.UUID
	Name        string
	SystemCount int
	RunCount    int
}

// Run is a single test run. System and Properties are populated by the
// PostgreSQL implementation (System is nil when the run has no system).
type Run struct {
	ID         uuid.UUID
	Name       string
	System     *System
	Properties []RunProperty
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// RunProperty is a key/value metadata pair attached to a run. The (RunID,
// Name) pair is unique.
type RunProperty struct {
	ID    uuid.UUID
	RunID uuid.UUID
	Name  string
	Value string
}

// SystemStore persists systems.
type SystemStore interface {
	// CreateSystem inserts a system; ErrAlreadyExists if the name is taken.
	CreateSystem(ctx context.Context, name string) (System, error)
	// ListSystems returns all systems ordered by name.
	ListSystems(ctx context.Context) ([]System, error)
	// GetSystem returns one system; ErrNotFound if missing.
	GetSystem(ctx context.Context, id uuid.UUID) (System, error)
}

// GroupStore persists SystemGroups (run-browser D1). Read-only in v1: the
// tree is migration-seeded deploy data, and management CRUD is a deferred
// slice (direction-round card 2).
type GroupStore interface {
	// ListGroups returns all groups ordered by name, each with its subtree
	// systemCount/runCount rollups.
	ListGroups(ctx context.Context) ([]SystemGroup, error)
}

// RunFilter narrows a run listing (run-browser D2). Every field is
// optional; the active ones combine with AND. Limit and Offset are the
// caller's responsibility to clamp.
type RunFilter struct {
	// SystemID restricts to one system's runs.
	SystemID *uuid.UUID
	// GroupID restricts to the runs of the group's subtree's systems
	// (the subtree rollup — same recursive CTE as the group counts).
	GroupID *uuid.UUID
	// Name is a case-insensitive substring of the run name (ILIKE; LIKE
	// metacharacters in the input are escaped, so it matches literally).
	Name string
	// From and To bound created_at inclusively.
	From *time.Time
	To   *time.Time
	// PropertyKey and PropertyValue restrict to runs carrying that exact
	// key/value pair; PropertyKey empty means no property filter (a
	// PropertyValue without a key is ignored).
	PropertyKey   string
	PropertyValue string
	Limit         int
	Offset        int
}

// RunStore persists runs.
type RunStore interface {
	// CreateRun inserts a run; systemID may be nil. ErrNotFound if the
	// system does not exist.
	CreateRun(ctx context.Context, name string, systemID *uuid.UUID) (Run, error)
	// UpdateRun renames a run and bumps UpdatedAt. ErrNotFound if missing.
	UpdateRun(ctx context.Context, id uuid.UUID, name string) (Run, error)
	// DeleteRun removes a run, cascading to its properties. ErrNotFound if
	// missing.
	DeleteRun(ctx context.Context, id uuid.UUID) error
	// GetRun returns one fully loaded run. ErrNotFound if missing.
	GetRun(ctx context.Context, id uuid.UUID) (Run, error)
	// ListRuns returns the runs matching the filter, newest first, fully
	// loaded. Limit and Offset are the caller's responsibility to clamp.
	ListRuns(ctx context.Context, filter RunFilter) ([]Run, error)
}

// PropertyStore persists run properties.
type PropertyStore interface {
	// SetProperty upserts on (runID, name): setting an existing key
	// updates its value in place. ErrNotFound if the run does not exist.
	SetProperty(ctx context.Context, runID uuid.UUID, name, value string) (RunProperty, error)
	// UpdateProperty changes a property's value. ErrNotFound if missing.
	UpdateProperty(ctx context.Context, id uuid.UUID, value string) (RunProperty, error)
	// DeleteProperty removes a property. ErrNotFound if missing.
	DeleteProperty(ctx context.Context, id uuid.UUID) error
	// GetProperty returns one property — the resolver reads the run off it
	// to scope the write. ErrNotFound if missing.
	GetProperty(ctx context.Context, id uuid.UUID) (RunProperty, error)
	// ListProperties returns a run's properties ordered by name.
	ListProperties(ctx context.Context, runID uuid.UUID) ([]RunProperty, error)
}

// Stream is a logical data stream within a run — the flight/test-vehicle
// shape of one run (design D1). Its Label IS the dedup stream_id value: the
// same string stamped on the run table's rows and used as the dedup scope, so
// hierarchy and dedup are one concept. Labels are generic dotted paths
// (fc1.gps1, or deeper), opaque to the server — no level means anything the
// schema assumes. The empty label ” is the implicit run-wide stream plain
// uploads land in.
type Stream struct {
	ID    uuid.UUID
	RunID uuid.UUID
	Label string
	// ChannelCount is the number of the stream's channels. Only ListStreams
	// populates it (a grouped count); ResolveStream leaves it zero.
	ChannelCount int
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

// StreamStore persists a run's logical data streams.
type StreamStore interface {
	// ResolveStream gets or creates the run's stream with the given label
	// (the dedup stream_id value; '' is the implicit run-wide stream). This is
	// how ingest binds a file's stream label to a stream entity — the stream
	// appears on the first ingest of its label (no pre-registration). The
	// (run_id, label) pair is unique. ErrNotFound if the run does not exist.
	ResolveStream(ctx context.Context, runID uuid.UUID, label string) (Stream, error)
	// ListStreams returns a run's streams ordered by label (the implicit
	// '' stream sorts first), each with its channel count. Streams with no
	// channels are not listed — a failed ingest can leave a stream row
	// behind, and the tree must not show empty stream nodes. An unknown run
	// yields an empty list, not an error.
	ListStreams(ctx context.Context, runID uuid.UUID) ([]Stream, error)
}

// TsBoundLayout renders catalog time bounds (tsMin/tsMax — GraphQL fields
// and the snapshot JSONB payload alike) as fixed-width RFC3339 with six
// fractional digits: microsecond precision at a uniform string shape
// (RFC3339Nano's trailing-zero trimming would make the shape variable, and
// second-precision rendering truncated up to 999999 microseconds of a bound the
// plot's sub-second zoom keys off). The parse side stays time.Parse(time.
// RFC3339), which accepts fractional seconds whether or not the layout has
// them — payloads written before microsecond bounds (and any fraction-less strings)
// keep parsing, so the wire-shape change is additive.
const TsBoundLayout = "2006-01-02T15:04:05.000000Z07:00"

// TsChannel is telemetry channel metadata for a run. The samples themselves
// live in Iceberg (Trino-managed); this row is the catalog entry the channel
// tree and the plot queries resolve channel ids against. A channel belongs to
// exactly one stream (StreamID); its identity is the qualified name
// (QualifiedName = <stream label>.<within-stream name>, the bare name for the
// implicit stream), unique per run — (run_id, qualified_name) is unique, so
// repeated uploads of the same channel update this row and two streams may
// each carry an "altitude" channel.
type TsChannel struct {
	ID            uuid.UUID
	RunID         uuid.UUID
	StreamID      uuid.UUID
	Name          string
	QualifiedName string
	Unit          *string
	SourceColumn  string
	IcebergColumn string
	// ValueType is the Iceberg/Trino column type the channel was
	// registered with (channel-types Option 2): the fact Iceberg already
	// holds, recorded at registration instead of discarded. Null means
	// "not recorded" — channels registered before the column existed —
	// and readers fall back to float formatting.
	ValueType *string
	// Metadata is the channel's declared metadata object (jsonb): the
	// enum label map and whatever else the source declares per channel
	// — the ingest contract carries it at file level and discovery
	// distributes it by column. Never null: an undeclared channel reads
	// as "{}". Scanned as the raw JSON bytes.
	Metadata []byte
	RowCount *int64
	TsMin    *time.Time
	TsMax    *time.Time
	// Stats (timestamp-precision design D7-D9): the lazily-computed sampled
	// estimates and the cache key they were computed under. Null until the
	// first stats read computes them; the key (StatsRowCount, StatsTsMax)
	// records the channel's row count and max timestamp at compute time, so
	// a read whose current values differ knows the estimates are stale.
	SampleRateHz     *float64
	DeltaMeanNs      *float64
	DeltaStddevNs    *float64
	QuantizationStep *float64
	StatsRowCount    *int64
	StatsTsMax       *time.Time
	StatsComputedAt  *time.Time
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

// TsChannelStats is the stats payload UpdateTsChannelStats persists: the
// four estimates (any nil where unsupported — a single-sample channel has
// no deltas, a continuous channel no quantization step) plus the cache key
// — the channel's row count and max timestamp at compute time.
type TsChannelStats struct {
	SampleRateHz     *float64
	DeltaMeanNs      *float64
	DeltaStddevNs    *float64
	QuantizationStep *float64
	RowCount         *int64
	TsMax            *time.Time
}

// TsChannelUpsert is the input for UpsertTsChannel: metadata discovered
// from an ingested Parquet file's footer, plus the stream the file's rows are
// labeled with and the channel's qualified name within it.
type TsChannelUpsert struct {
	RunID         uuid.UUID
	StreamID      uuid.UUID
	Name          string
	QualifiedName string
	Unit          *string
	SourceColumn  string
	IcebergColumn string
	// ValueType is the channel's Iceberg/Trino column type (ChannelSpec.
	// SQLType — computed for the DDL, now recorded instead of discarded).
	// Last-writer-wins like the other metadata: a re-upload of the same
	// channel carries the same type (evolution never retypes), so the
	// rewrite is a no-op in practice.
	ValueType string
	// Metadata is the channel's declared metadata object, as raw JSON
	// bytes (ChannelSpec.Metadata — the ingest contract's file-level
	// declaration, distributed by column at discovery). Nil or empty
	// stores as "{}" (the column is NOT NULL); last-writer-wins like
	// the other metadata.
	Metadata []byte
	RowCount *int64
	TsMin    *time.Time
	TsMax    *time.Time
}

// TsChannelWithRun is a channel catalog row joined with its run's name —
// the shape plot capture resolves ids into before freezing the definition
// (the run name is denormalized into the snapshot payload so a citation
// names the run its channels came from).
type TsChannelWithRun struct {
	TsChannel
	RunName string
}

// IngestJobStatus is an ingest job's lifecycle state:
// received → ingesting → complete | failed (terminal).
type IngestJobStatus string

const (
	IngestStatusReceived  IngestJobStatus = "received"
	IngestStatusIngesting IngestJobStatus = "ingesting"
	IngestStatusComplete  IngestJobStatus = "complete"
	IngestStatusFailed    IngestJobStatus = "failed"
)

// IngestJob is one uploaded Parquet file moving through the ingest pipeline.
// ChunkID is the client-minted idempotency key (nil for plain uploads);
// SessionID is a client-side grouping tag — the server holds no session
// state.
type IngestJob struct {
	ID           uuid.UUID
	RunID        uuid.UUID
	Filename     string
	SizeBytes    int64
	Status       IngestJobStatus
	Error        *string
	ChannelCount *int
	TimeColumn   *string
	// DeduplicatedRows is the number of rows a MERGE dedup load discarded
	// (staged minus inserted; design D15). Nil when the job never took the
	// dedup path (the file carried no msg_id); 0 means the path ran and
	// discarded nothing.
	DeduplicatedRows *int64
	ChunkID          *uuid.UUID
	SessionID        *uuid.UUID
	CreatedAt        time.Time
	UpdatedAt        time.Time
}

// IngestJobCreate is the input for CreateIngestJob.
type IngestJobCreate struct {
	RunID      uuid.UUID
	Filename   string
	SizeBytes  int64
	TimeColumn *string // explicit override from the upload; the worker resolves/overwrites it from the file
	ChunkID    *uuid.UUID
	SessionID  *uuid.UUID
}

// IngestJobUpdate carries the fields UpdateIngestJobStatus sets. Error is
// applied verbatim (nil clears any previous error); ChannelCount, TimeColumn
// and DeduplicatedRows are preserved when nil.
type IngestJobUpdate struct {
	Status           IngestJobStatus
	Error            *string
	ChannelCount     *int
	TimeColumn       *string
	DeduplicatedRows *int64
}

// TsChannelStore persists telemetry channel metadata.
type TsChannelStore interface {
	// UpsertTsChannel inserts or updates (on run_id + qualified_name) a
	// channel's metadata from an ingest. ErrNotFound if the run does not
	// exist.
	UpsertTsChannel(ctx context.Context, in TsChannelUpsert) (TsChannel, error)
	// ListTsChannels returns a run's channels ordered by name. An unknown
	// run yields an empty list, not an error.
	ListTsChannels(ctx context.Context, runID uuid.UUID) ([]TsChannel, error)
	// ListTsChannelsByStream returns one stream's channels ordered by name —
	// the tree's lazy-load when a stream node expands. An unknown run or
	// stream yields an empty list, not an error.
	ListTsChannelsByStream(ctx context.Context, runID uuid.UUID, streamID uuid.UUID) ([]TsChannel, error)
	// GetTsChannel returns one channel by id. ErrNotFound if missing (the
	// series query resolves plot channel ids through this).
	GetTsChannel(ctx context.Context, id uuid.UUID) (TsChannel, error)
	// GetTsChannelsByIDs resolves channel ids to catalog rows with their
	// run names — the lookup plot capture freezes into a snapshot. Found
	// channels come back in the input ids' order (duplicates collapsed);
	// ids matching no channel are reported in missing (input order,
	// deduplicated) instead of failing the whole lookup, so the caller can
	// name every missing id in one error. Internal to capture: no GraphQL
	// surface exposes it (design D2).
	GetTsChannelsByIDs(ctx context.Context, ids []uuid.UUID) (channels []TsChannelWithRun, missing []uuid.UUID, err error)
	// UpdateTsChannelStats persists a channel's computed stats (design D9)
	// together with the cache key — the row count and max timestamp at
	// compute time — and stamps stats_computed_at. A later read compares
	// the key against the channel's current row_count/ts_max and treats a
	// mismatch as stale. ErrNotFound if missing.
	UpdateTsChannelStats(ctx context.Context, id uuid.UUID, st TsChannelStats) (TsChannel, error)
}

// IngestStore persists ingest jobs.
type IngestStore interface {
	// CreateIngestJob inserts a job in status received. When ChunkID is set
	// and already known, the existing job is returned with created=false —
	// idempotent flush retries (design D11) — unless that job FAILED, in
	// which case it is revived in place (status received, error cleared)
	// and returned with created=true so the retry can succeed. ErrNotFound
	// if the run does not exist.
	CreateIngestJob(ctx context.Context, in IngestJobCreate) (job IngestJob, created bool, err error)
	// GetIngestJob returns one job. ErrNotFound if missing.
	GetIngestJob(ctx context.Context, id uuid.UUID) (IngestJob, error)
	// GetIngestJobByChunkID returns the job for a chunk id. ErrNotFound if
	// unknown (the upload handler's early-dedup path uses this before
	// streaming a body).
	GetIngestJobByChunkID(ctx context.Context, chunkID uuid.UUID) (IngestJob, error)
	// ListIngestJobs returns a run's jobs newest first.
	ListIngestJobs(ctx context.Context, runID uuid.UUID) ([]IngestJob, error)
	// UpdateIngestJobStatus moves a job to a new status, applying the
	// update's error text and optional channel count / time column /
	// deduplicated-row count. ErrNotFound if missing.
	UpdateIngestJobStatus(ctx context.Context, id uuid.UUID, up IngestJobUpdate) (IngestJob, error)
	// DeleteIngestJob removes a job row — the upload handler rolls back a
	// job when staging its file fails, so the client's chunk retry starts
	// clean. ErrNotFound if missing.
	DeleteIngestJob(ctx context.Context, id uuid.UUID) error
	// MarkInterruptedJobs fails every job left in received/ingesting — a
	// restart cannot safely resume them because re-ingest is not idempotent
	// (design D8) — and returns how many were marked.
	MarkInterruptedJobs(ctx context.Context) (int, error)
}

// PlotSnapshotChannel is one frozen catalog row: a plotted channel's
// metadata as captured — labels, units, and run identity at capture time,
// so renames after capture do not leak into a citation. Mirrors the
// GraphQL PlotSnapshotChannel fields (the JSONB payload uses the same
// camelCase shape with RFC3339 UTC timestamps).
type PlotSnapshotChannel struct {
	ID           uuid.UUID
	Name         string
	Unit         *string
	SourceColumn string
	RowCount     *int64
	TsMin        *time.Time
	TsMax        *time.Time
	RunID        uuid.UUID
	RunName      string
}

// PlotSnapshotCreate is the input for CreatePlotSnapshot: the frozen plot
// definition. The code and CreatedAt are server-generated. ZoomFrom/ZoomTo
// are the visible zoom window when the capture was taken zoomed (design
// D7's zoom refinement) — both set or both nil; from/to stay the queried
// range either way. Tags is the run's tag set frozen at capture
// (annotations design D3): ALL of the captured runs' tags as of capture
// time, ordered by start then name.
type PlotSnapshotCreate struct {
	RangeFrom time.Time
	RangeTo   time.Time
	Buckets   int
	ZoomFrom  *time.Time
	ZoomTo    *time.Time
	Channels  []PlotSnapshotChannel
	Tags      []PlotSnapshotTag
}

// PlotSnapshotTag is a tag frozen at capture time (annotations design
// D3): the tag's full shape as the replay renders it — the same fields
// the GraphQL Annotation type carries, so the frozen payload needs no
// second wire dialect. The embedded set is the captured runs' tags as of
// capture; changes after capture never leak into the citation.
type PlotSnapshotTag struct {
	ID        uuid.UUID
	RunID     uuid.UUID
	ChannelID *uuid.UUID
	Start     time.Time
	End       *time.Time
	Name      string
	Metadata  []AnnotationKeyValue
	CreatedAt time.Time
	UpdatedAt time.Time
}

// PlotSnapshot is a frozen plot definition behind a short code. A snapshot
// is FULLY IMMUTABLE (design D7, round 6): no field can be modified and
// there is no name — createPlotSnapshot is the only snapshot mutation.
// (The `name` DB column from 00003 stays — 00003 is already applied on
// dev volumes — but the store neither reads nor writes it.) ZoomFrom/ZoomTo
// are nil for an unzoomed capture.
type PlotSnapshot struct {
	Code      string
	CreatedAt time.Time
	RangeFrom time.Time
	RangeTo   time.Time
	Buckets   int
	ZoomFrom  *time.Time
	ZoomTo    *time.Time
	Channels  []PlotSnapshotChannel
	Tags      []PlotSnapshotTag
}

// PlotSnapshotStore persists plot snapshots. Deliberately there is no
// delete and no update of any kind: snapshots are fully immutable
// write-once citations read by code (design D7/D9, round 6 — naming was
// removed, so no mutation exists that touches a snapshot after capture).
type PlotSnapshotStore interface {
	// CreatePlotSnapshot inserts a definition under a fresh server-generated
	// code; on a primary-key collision the code is regenerated and the
	// insert retried (bounded, design D8).
	CreatePlotSnapshot(ctx context.Context, in PlotSnapshotCreate) (PlotSnapshot, error)
	// GetPlotSnapshot returns the snapshot for a code. ErrNotFound if the
	// code is unknown (the resolver turns that into a null result — the
	// run-not-found convention).
	GetPlotSnapshot(ctx context.Context, code string) (PlotSnapshot, error)
	// CountCitingRun counts the snapshots whose frozen channels carry the
	// run's id — the run's citation count (run-browser's "Found via"
	// provenance: review documents cite runs through snapshots). A run
	// with no citations counts zero.
	CountCitingRun(ctx context.Context, runID uuid.UUID) (int, error)
}

// AnnotationKeyValue is one metadata pair of a tag (annotations design
// D1/D2): an open key set, ordered by the tag's insertion order. The
// metadata JSONB column stores these as an array of {k, v} objects — the
// array preserves insertion order, which a JSONB object would not.
type AnnotationKeyValue struct {
	Key   string
	Value string
}

// Annotation is a run-scoped tag (annotations design D1): an anchor
// (TStart at the storage time precision + optional TEnd — a span when the
// end is set, a point when it is not), an optional channel association
// (ChannelID nil is a run-level tag), a required non-empty Name, and
// ordered key/value Metadata. CreatedBy is the authoring subject (auth
// design: "Roles" — the author-or-admin management rule); nil for tags
// created before RBAC, which only admins may manage.
type Annotation struct {
	ID        uuid.UUID
	RunID     uuid.UUID
	ChannelID *uuid.UUID
	TStart    time.Time
	TEnd      *time.Time
	Name      string
	Metadata  []AnnotationKeyValue
	CreatedBy *string
	CreatedAt time.Time
	UpdatedAt time.Time
}

// AnnotationCreate is the input for CreateAnnotation. The resolver
// validates the rejection set (REQ-ann.create) before the store write; the
// store enforces the foreign keys and the non-empty-name check. CreatedBy
// carries the authoring subject (the wall's identity) for the
// author-or-admin management rule.
type AnnotationCreate struct {
	RunID     uuid.UUID
	ChannelID *uuid.UUID
	TStart    time.Time
	TEnd      *time.Time
	Name      string
	Metadata  []AnnotationKeyValue
	CreatedBy *string
}

// AnnotationUpdate carries the fields UpdateAnnotation sets. Name and
// Metadata are applied when non-nil (nil keeps the current value); an
// update with both nil only stamps UpdatedAt.
type AnnotationUpdate struct {
	Name     *string
	Metadata *[]AnnotationKeyValue
}

// AnnotationStore persists tags (annotations design D1/D2).
type AnnotationStore interface {
	// CreateAnnotation inserts a tag. ErrNotFound if the run (or the
	// referenced channel) does not exist — the resolver checks both
	// beforehand to surface the verbatim rejection reason, so a not-found
	// here means a concurrent delete raced the check.
	CreateAnnotation(ctx context.Context, in AnnotationCreate) (Annotation, error)
	// UpdateAnnotation changes a tag's name and/or metadata (nil fields
	// keep their current values) and stamps UpdatedAt. ErrNotFound if
	// missing.
	UpdateAnnotation(ctx context.Context, id uuid.UUID, up AnnotationUpdate) (Annotation, error)
	// DeleteAnnotation removes a tag. ErrNotFound if missing.
	DeleteAnnotation(ctx context.Context, id uuid.UUID) error
	// ListAnnotations returns a run's tags ordered by start, then name
	// (the annotations query's contract). An unknown run yields an empty
	// list, not an error (the resolver checks the run's existence to keep
	// the loud-reference convention).
	ListAnnotations(ctx context.Context, runID uuid.UUID) ([]Annotation, error)
	// GetAnnotation returns one tag — the author-or-admin check reads the
	// author and the run off it before mutating. ErrNotFound if missing.
	GetAnnotation(ctx context.Context, id uuid.UUID) (Annotation, error)
}

// AuthTokenStore persists API tokens (auth design: "API tokens"). The
// plaintext is the caller's: the resolver generates it, hands its sha256
// here, and returns the plaintext to the user once — the database never
// sees it. The wall's bearer path resolves tokens through the auth
// package's own seam (LookupApiTokenByHash lives there).
type AuthTokenStore interface {
	// IssueApiToken records a new token for the subject and returns its
	// metadata row (id, name, created_at).
	IssueApiToken(ctx context.Context, subject, name, tokenHash string) (AuthToken, error)
	// ListApiTokens returns the subject's unrevoked tokens, newest first.
	ListApiTokens(ctx context.Context, subject string) ([]AuthToken, error)
	// RevokeApiToken marks one of the subject's tokens revoked and
	// reports whether a row changed (unknown, foreign, or already-
	// revoked ids do not).
	RevokeApiToken(ctx context.Context, subject string, id uuid.UUID) (bool, error)
}

// Role is a RBAC role (auth design: "Roles"). The matrix: viewer reads
// (the wall is already the read gate), editor writes scoped to their
// systems, admin adds role management, run delete, and tag management.
type Role string

const (
	// RoleNone is the absence of a role — viewer-equivalent read-only.
	RoleNone Role = ""
	// RoleViewer reads everything the wall lets them reach.
	RoleViewer Role = "viewer"
	// RoleEditor writes scoped to the systems they hold editor or admin on.
	RoleEditor Role = "editor"
	// RoleAdmin adds role management, run delete, and tag management.
	RoleAdmin Role = "admin"
)

// Rank orders the roles for the matrix's "at least" checks:
// none < viewer < editor < admin.
func (r Role) Rank() int {
	switch r {
	case RoleViewer:
		return 1
	case RoleEditor:
		return 2
	case RoleAdmin:
		return 3
	default:
		return 0
	}
}

// RoleScopeType is the tier a role row is set at (migration 00013): the
// instance tier is global (the matrix's admin), a group tier inherits down
// the recursive subtree, a system tier overrides the inherited role for
// that system.
type RoleScopeType string

const (
	RoleScopeInstance RoleScopeType = "instance"
	RoleScopeGroup    RoleScopeType = "group"
	RoleScopeSystem   RoleScopeType = "system"
)

// RoleRow is one role assignment: the subject's role at one scope.
type RoleRow struct {
	Subject   string
	Role      Role
	ScopeType RoleScopeType
	ScopeID   *uuid.UUID // nil for the instance scope
}

// AuthUser is a user who has signed in at least once (the users list —
// there is no standalone user administration in v1; users appear by
// logging in).
type AuthUser struct {
	Subject string
	Email   string
	Name    string
}

// RoleState is one scope's resolution for one subject (the roles query's
// row): the role set directly at the scope, the resolved effective role,
// and where the effective role comes from. FromType is the zero value when
// the role is set here or when there is no role at all.
type RoleState struct {
	ScopeType RoleScopeType
	ScopeID   *uuid.UUID // nil for the instance scope
	Role      Role
	Effective Role
	FromType  RoleScopeType
	FromID    *uuid.UUID
}

// RoleStore persists the role rows (auth design: "Roles") and resolves a
// subject's effective role. The resolution order: the system's own row
// wins, else the nearest ancestor group with a row (walking up from the
// system's group), else the instance row, else none.
type RoleStore interface {
	// SetRole upserts the subject's role at one scope. The instance scope
	// carries no scope id; group and system scopes must name an existing
	// group/system (the resolver checks — the scope is polymorphic and
	// carries no foreign key, migration 00013).
	SetRole(ctx context.Context, subject string, scopeType RoleScopeType, scopeID *uuid.UUID, role Role) error
	// ClearRole removes the role row at one scope. Idempotent: clearing a
	// scope that carries no row is not an error.
	ClearRole(ctx context.Context, subject string, scopeType RoleScopeType, scopeID *uuid.UUID) error
	// ListSubjectRoles returns every role row of one subject.
	ListSubjectRoles(ctx context.Context, subject string) ([]RoleRow, error)
	// ListAuthUsers returns the signed-in users ordered by display name.
	ListAuthUsers(ctx context.Context) ([]AuthUser, error)
	// IsInstanceAdmin reports whether the subject holds the instance-tier
	// admin role — the role-management gate (the matrix's admin).
	IsInstanceAdmin(ctx context.Context, subject string) (bool, error)
	// ResolveRole returns the subject's effective role on a system: the
	// system row, else the nearest ancestor group's, else the instance
	// row, else none. systemID nil (a write target with no system)
	// resolves against the instance tier alone; groupID is the system's
	// group (nil when the system is ungrouped).
	ResolveRole(ctx context.Context, subject string, systemID, groupID *uuid.UUID) (Role, error)
	// RoleStates returns the subject's state for every scope — the
	// instance row, then each group, then each system (the roles query's
	// contract; the panel assembles names and tree order client-side).
	RoleStates(ctx context.Context, subject string) ([]RoleState, error)
}

// AuthState is the per-user state bundle (auth design: "Per-user state"):
// favorites order, saved views, hidden preset names — one jsonb row per
// user. The whole bundle reads and writes as one: single writer per user,
// no merge semantics in v1.
type AuthState struct {
	Favorites     []string        `json:"favorites"`
	Views         []AuthStateView `json:"views"`
	HiddenPresets []string        `json:"hiddenPresets"`
}

// AuthStateView is one saved view (run-browser D6): the name and the
// param set it applies.
type AuthStateView struct {
	Name   string `json:"name"`
	Params string `json:"params"`
}

// AuthStateStore persists the per-user state bundle (auth design:
// "Per-user state"). The row is migration 00013's redata_auth_state.
type AuthStateStore interface {
	// GetAuthState returns the subject's bundle. A user who never wrote
	// state reads back the empty bundle — the state query is not a
	// loud-reference surface (every signed-in user has a state, even if
	// it is empty).
	GetAuthState(ctx context.Context, subject string) (AuthState, error)
	// PutAuthState upserts the subject's whole bundle.
	PutAuthState(ctx context.Context, subject string, st AuthState) error
}

// ReviewStatus is a review's lifecycle state (reviews design D3): running
// from createReview until finishReview. pyreviewer's PENDING state never
// crosses the wire — the review_started event fires as the review begins
// running — so the store holds the two states the stream can express.
type ReviewStatus string

const (
	ReviewStatusRunning  ReviewStatus = "running"
	ReviewStatusComplete ReviewStatus = "complete"
)

// ReviewVerdict is a finished review's overall verdict (pyreviewer's
// Verdict): pass, fail, or incomplete (could not be fully evaluated —
// ERROR-status results).
type ReviewVerdict string

const (
	ReviewVerdictPass       ReviewVerdict = "pass"
	ReviewVerdictFail       ReviewVerdict = "fail"
	ReviewVerdictIncomplete ReviewVerdict = "incomplete"
)

// CheckStatus is a check result's state (pyreviewer's Status): pass, fail
// (criterion violated), error (could not evaluate), or skip (not
// applicable).
type CheckStatus string

const (
	CheckStatusPass  CheckStatus = "pass"
	CheckStatusFail  CheckStatus = "fail"
	CheckStatusError CheckStatus = "error"
	CheckStatusSkip  CheckStatus = "skip"
)

// CheckSeverity is a check's severity (pyreviewer's Severity): error (the
// default — an ERROR-severity FAIL fails the review's verdict) or warning
// (visible, never verdict-changing).
type CheckSeverity string

const (
	CheckSeverityError   CheckSeverity = "error"
	CheckSeverityWarning CheckSeverity = "warning"
)

// Review is one review session against a run (reviews design D1/D2). The
// status is the client's lifecycle (running until finishReview); the
// verdict is null until the review finishes. Metadata is the review's
// metadata object as raw JSONB bytes — pyreviewer's review metadata plus
// the producer's own review_id under "producer_id" (D10). SchemaVersion
// rides per review (D9): stored and reported, never rejected.
type Review struct {
	ID            uuid.UUID
	RunID         uuid.UUID
	Name          string
	Status        ReviewStatus
	Verdict       *ReviewVerdict
	StartedAt     time.Time
	FinishedAt    *time.Time
	Metadata      []byte
	SchemaVersion int
	// CreatedBy is the creator's IdP subject (reviews design A5: the
	// delete gate is creator-or-admin); nil for reviews created before
	// authorship existed — admin-deletable only.
	CreatedBy *string
}

// ReviewCreate is the input for CreateReview. Metadata nil stores as "{}";
// SchemaVersion zero stores as 1 (pyreviewer's SCHEMA_VERSION starts at 1).
type ReviewCreate struct {
	RunID         uuid.UUID
	Name          string
	StartedAt     time.Time
	Metadata      []byte
	SchemaVersion int
	// CreatedBy is the caller's subject, stamped by the resolver (the wall
	// guarantees it); nil stores NULL.
	CreatedBy *string
}

// ReviewCheck is one recorded check result (reviews design D2). Its
// identity is the natural key — review, verification, check, params,
// recorded_at (D8): there is no surrogate id, and a retried mutation
// resends the same event without duplicating the row. Params is raw JSONB
// bytes, never nil ("{}" when the check carries none — the column is NOT
// NULL so the unique key covers it); Details is raw JSONB bytes, nil when
// the check recorded none.
type ReviewCheck struct {
	ReviewID     uuid.UUID
	Verification string
	Check        string
	Params       []byte
	Status       CheckStatus
	Severity     CheckSeverity
	Message      string
	Details      []byte
	RecordedAt   time.Time
	// Offenses is the raw jsonb anchor list (reviews amendment A2); nil
	// when the check recorded none. OffensesTruncated is the record-time
	// cap's overflow count (A2 addendum): 0 when the author stayed under
	// the cap.
	Offenses          []byte
	OffensesTruncated int
}

// ReviewCheckCreate is the input for RecordCheckResult. Params nil stores
// as "{}"; Severity empty stores as error (pyreviewer's default);
// RecordedAt zero stamps the server's clock (which makes a retry
// non-idempotent — the sink adapter always supplies the event's
// timestamp, reviews design D8).
type ReviewCheckCreate struct {
	ReviewID     uuid.UUID
	Verification string
	Check        string
	Params       []byte
	Status       CheckStatus
	Severity     CheckSeverity
	Message      string
	Details      []byte
	RecordedAt   time.Time
	// Offenses is the raw jsonb anchor list to store (reviews amendment
	// A2); nil stores NULL. The resolver applies the record-time cap
	// before it gets here.
	Offenses []byte
	// OffensesTruncated is the cap's overflow count (A2 addendum).
	OffensesTruncated int
}

// ReviewStore persists reviews and their check results (reviews design
// D2). Verifications are NOT stored: a verification exists the moment its
// first check row lands (D2), and the read side derives them from the
// check rows.
type ReviewStore interface {
	// CreateReview inserts a review in status running. ErrNotFound if the
	// run does not exist.
	CreateReview(ctx context.Context, in ReviewCreate) (Review, error)
	// GetReview returns one review. ErrNotFound if missing.
	GetReview(ctx context.Context, id uuid.UUID) (Review, error)
	// ListAllReviews returns every review, newest first (the board's
	// column 1 lists them all — reviews design amendment A4).
	ListAllReviews(ctx context.Context) ([]Review, error)
	// ListReviewsForRun returns a run's reviews — running and finished —
	// newest first (reviews design D6). An unknown run yields an empty
	// list, not an error (the resolver checks the run's existence to keep
	// the loud-reference convention).
	ListReviewsForRun(ctx context.Context, runID uuid.UUID) ([]Review, error)
	// FinishReview completes a running review with its verdict and stamps
	// the finish time. Finishing an already-complete review overwrites the
	// verdict and time (a retried review_finished event carries the same
	// values; a different verdict is a client fault the server does not
	// police in v1). ErrNotFound if missing.
	FinishReview(ctx context.Context, id uuid.UUID, verdict ReviewVerdict, finishedAt time.Time) (Review, error)
	// DeleteReview removes a review permanently (reviews design A5): its
	// check rows — and with them their offenses — cascade with it (the
	// foreign key), because a review without its checks is not a review.
	// The gate (creator-or-admin) lives in the resolver. ErrNotFound if
	// missing.
	DeleteReview(ctx context.Context, id uuid.UUID) error
	// RecordCheckResult upserts a check result on the natural key (reviews
	// design D8): a retried mutation cannot duplicate the row. The first
	// write wins — a conflict returns the stored row unchanged. ErrNotFound
	// if the review does not exist.
	RecordCheckResult(ctx context.Context, in ReviewCheckCreate) (ReviewCheck, error)
	// ListReviewChecks returns a review's check results ordered by
	// recorded time, then verification, then check name — the order the
	// board renders in and the verification derivation groups on (first
	// appearance in this order IS first-recorded, D2). An unknown review
	// yields an empty list, not an error.
	ListReviewChecks(ctx context.Context, reviewID uuid.UUID) ([]ReviewCheck, error)
}

// ArtifactStore is the metadata slice of the artifacts surface (artifacts
// design D1/D2): the rows in Postgres; the bytes live in the object store.
type ArtifactStore interface {
	// CreateArtifact inserts the metadata row for bytes already staged.
	// ErrNotFound if the run does not exist.
	CreateArtifact(ctx context.Context, in ArtifactCreate) (Artifact, error)
	// GetArtifact returns one artifact. ErrNotFound if missing.
	GetArtifact(ctx context.Context, id uuid.UUID) (Artifact, error)
	// ListArtifactsForRun returns a run's artifacts, newest upload first.
	// An unknown run yields an empty list, not an error (the resolver
	// checks the run's existence to keep the loud-reference convention).
	ListArtifactsForRun(ctx context.Context, runID uuid.UUID) ([]Artifact, error)
	// DeleteArtifact removes the metadata row. ErrNotFound if missing.
	DeleteArtifact(ctx context.Context, id uuid.UUID) error
}

// Compile-time checks that the PostgreSQL store satisfies the interfaces.
var (
	_ SystemStore       = (*Postgres)(nil)
	_ RunStore          = (*Postgres)(nil)
	_ PropertyStore     = (*Postgres)(nil)
	_ StreamStore       = (*Postgres)(nil)
	_ TsChannelStore    = (*Postgres)(nil)
	_ IngestStore       = (*Postgres)(nil)
	_ PlotSnapshotStore = (*Postgres)(nil)
	_ AnnotationStore   = (*Postgres)(nil)
	_ AuthTokenStore    = (*Postgres)(nil)
	_ RoleStore         = (*Postgres)(nil)
	_ AuthStateStore    = (*Postgres)(nil)
	_ ReviewStore       = (*Postgres)(nil)
	_ ArtifactStore     = (*Postgres)(nil)
)
