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

// System is a hardware system under test that runs belong to.
type System struct {
	ID   uuid.UUID
	Name string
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
	// ListRuns returns runs newest first, fully loaded. limit and offset
	// are the caller's responsibility to clamp.
	ListRuns(ctx context.Context, limit, offset int) ([]Run, error)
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
	// ListProperties returns a run's properties ordered by name.
	ListProperties(ctx context.Context, runID uuid.UUID) ([]RunProperty, error)
}

// TsChannel is telemetry channel metadata for a run. The samples themselves
// live in Iceberg (Trino-managed); this row is the catalog entry the channel
// tree and the plot queries resolve channel ids against. (run_id, name) is
// unique — repeated uploads of the same channel name update this row.
type TsChannel struct {
	ID            uuid.UUID
	RunID         uuid.UUID
	Name          string
	Unit          *string
	SourceColumn  string
	IcebergColumn string
	RowCount      *int64
	TsMin         *time.Time
	TsMax         *time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// TsChannelUpsert is the input for UpsertTsChannel: metadata discovered
// from an ingested Parquet file's footer.
type TsChannelUpsert struct {
	RunID         uuid.UUID
	Name          string
	Unit          *string
	SourceColumn  string
	IcebergColumn string
	RowCount      *int64
	TsMin         *time.Time
	TsMax         *time.Time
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
	ChunkID      *uuid.UUID
	SessionID    *uuid.UUID
	CreatedAt    time.Time
	UpdatedAt    time.Time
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
// applied verbatim (nil clears any previous error); ChannelCount and
// TimeColumn are preserved when nil.
type IngestJobUpdate struct {
	Status       IngestJobStatus
	Error        *string
	ChannelCount *int
	TimeColumn   *string
}

// TsChannelStore persists telemetry channel metadata.
type TsChannelStore interface {
	// UpsertTsChannel inserts or updates (on run_id + name) a channel's
	// metadata from an ingest. ErrNotFound if the run does not exist.
	UpsertTsChannel(ctx context.Context, in TsChannelUpsert) (TsChannel, error)
	// ListTsChannels returns a run's channels ordered by name. An unknown
	// run yields an empty list, not an error.
	ListTsChannels(ctx context.Context, runID uuid.UUID) ([]TsChannel, error)
	// GetTsChannel returns one channel by id. ErrNotFound if missing (the
	// series query resolves plot channel ids through this).
	GetTsChannel(ctx context.Context, id uuid.UUID) (TsChannel, error)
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
	// update's error text and optional channel count / time column.
	// ErrNotFound if missing.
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

// Compile-time checks that the PostgreSQL store satisfies the interfaces.
var (
	_ SystemStore    = (*Postgres)(nil)
	_ RunStore       = (*Postgres)(nil)
	_ PropertyStore  = (*Postgres)(nil)
	_ TsChannelStore = (*Postgres)(nil)
	_ IngestStore    = (*Postgres)(nil)
)
