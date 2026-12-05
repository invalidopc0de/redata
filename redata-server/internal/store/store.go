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

// Compile-time checks that the PostgreSQL store satisfies the interfaces.
var (
	_ SystemStore   = (*Postgres)(nil)
	_ RunStore      = (*Postgres)(nil)
	_ PropertyStore = (*Postgres)(nil)
)
