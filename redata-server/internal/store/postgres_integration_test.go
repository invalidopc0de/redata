package store

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
)

// Integration tests run against a real PostgreSQL. They are skipped unless
// REDATA_TEST_POSTGRES_URL points at one, so `go test ./...` stays green on
// machines without Docker:
//
//	docker run -d --name redata-test-pg -e POSTGRES_DB=redata_test \
//	  -e POSTGRES_USER=redata -e POSTGRES_PASSWORD=redata -p 55432:5432 \
//	  postgres:14
//	REDATA_TEST_POSTGRES_URL=postgres://redata:redata@localhost:55432/redata_test?sslmode=disable \
//	  go test ./internal/store/ -v
func openTestStore(t *testing.T) *Postgres {
	t.Helper()
	dsn := os.Getenv("REDATA_TEST_POSTGRES_URL")
	if dsn == "" {
		t.Skip("REDATA_TEST_POSTGRES_URL not set; skipping integration tests")
	}

	ctx := context.Background()
	p, err := Open(ctx, dsn)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(p.Close)

	// Tests share one database; start each test from empty app tables so
	// they stay independent of ordering.
	if _, err := p.pool.Exec(ctx,
		`TRUNCATE redata_annotations, redata_plot_snapshots, redata_review_checks, redata_reviews, redata_ts_channels, redata_ts_ingests, redata_streams, redata_run_properties, redata_runs, redata_systems, redata_system_groups CASCADE`); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	return p
}

func TestSystemCreateAndList(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	zeta, err := p.CreateSystem(ctx, "Zephyr engine stand")
	if err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}
	if _, err := p.CreateSystem(ctx, "Avionics bench"); err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}

	systems, err := p.ListSystems(ctx)
	if err != nil {
		t.Fatalf("ListSystems: %v", err)
	}
	if len(systems) != 2 {
		t.Fatalf("ListSystems returned %d systems, want 2", len(systems))
	}
	if systems[0].Name != "Avionics bench" || systems[1].Name != "Zephyr engine stand" {
		t.Errorf("ListSystems not ordered by name: %q, %q", systems[0].Name, systems[1].Name)
	}
	if systems[1].ID != zeta.ID {
		t.Errorf("system id mismatch: %v vs %v", systems[1].ID, zeta.ID)
	}
}

func TestSystemDuplicateName(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	if _, err := p.CreateSystem(ctx, "dup"); err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}
	_, err := p.CreateSystem(ctx, "dup")
	if !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate CreateSystem = %v, want ErrAlreadyExists", err)
	}
}

func TestRunLifecycle(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	created, err := p.CreateRun(ctx, "static fire #1", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if created.System != nil {
		t.Errorf("run without system got %+v", created.System)
	}
	if created.CreatedAt.IsZero() || !created.UpdatedAt.Equal(created.CreatedAt) {
		t.Errorf("timestamps not initialized: created=%v updated=%v", created.CreatedAt, created.UpdatedAt)
	}

	got, err := p.GetRun(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetRun: %v", err)
	}
	if got.Name != "static fire #1" || got.ID != created.ID {
		t.Errorf("GetRun = %+v, want name %q", got, "static fire #1")
	}

	updated, err := p.UpdateRun(ctx, created.ID, "static fire #1 (rerun)")
	if err != nil {
		t.Fatalf("UpdateRun: %v", err)
	}
	if updated.Name != "static fire #1 (rerun)" {
		t.Errorf("UpdateRun name = %q", updated.Name)
	}
	if updated.UpdatedAt.Before(updated.CreatedAt) {
		t.Errorf("UpdatedAt %v before CreatedAt %v", updated.UpdatedAt, updated.CreatedAt)
	}

	if err := p.DeleteRun(ctx, created.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}
	if _, err := p.GetRun(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetRun after delete = %v, want ErrNotFound", err)
	}
	if err := p.DeleteRun(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second DeleteRun = %v, want ErrNotFound", err)
	}
}

func TestRunUnknownSystem(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, err := p.CreateRun(ctx, "orphan", uuidPtr(uuid.New()))
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("CreateRun with unknown system = %v, want ErrNotFound", err)
	}
}

func TestRunWithSystem(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	sys, err := p.CreateSystem(ctx, "Zephyr engine stand")
	if err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}
	run, err := p.CreateRun(ctx, "hot fire #7", uuidPtr(sys.ID))
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if run.System == nil || run.System.ID != sys.ID || run.System.Name != sys.Name {
		t.Fatalf("CreateRun system = %+v, want %+v", run.System, sys)
	}

	got, err := p.GetRun(ctx, run.ID)
	if err != nil {
		t.Fatalf("GetRun: %v", err)
	}
	if got.System == nil || got.System.ID != sys.ID {
		t.Errorf("GetRun system = %+v, want %+v", got.System, sys)
	}

	runs, err := p.ListRuns(ctx, RunFilter{Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].System == nil || runs[0].System.ID != sys.ID {
		t.Errorf("ListRuns did not preload system: %+v", runs)
	}
}

func TestDeleteRunCascadesProperties(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "cascade victim", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.SetProperty(ctx, run.ID, "thrust", "12k lbf"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}

	if err := p.DeleteRun(ctx, run.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}
	props, err := p.ListProperties(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListProperties: %v", err)
	}
	if len(props) != 0 {
		t.Errorf("properties survived cascade: %+v", props)
	}
}

func TestListRunsOrderAndPaging(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	// Insert with explicit, distinct created_at values so ordering is
	// deterministic regardless of clock resolution.
	base := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	for i, name := range []string{"oldest", "middle", "newest"} {
		_, err := p.pool.Exec(ctx,
			`INSERT INTO redata_runs (name, created_at, updated_at) VALUES ($1, $2, $2)`,
			name, base.Add(time.Duration(i)*time.Hour))
		if err != nil {
			t.Fatalf("insert %s: %v", name, err)
		}
	}

	first, err := p.ListRuns(ctx, RunFilter{Limit: 2})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(first) != 2 || first[0].Name != "newest" || first[1].Name != "middle" {
		t.Fatalf("page 1 = %+v, want [newest middle]", first)
	}

	second, err := p.ListRuns(ctx, RunFilter{Limit: 2, Offset: 2})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(second) != 1 || second[0].Name != "oldest" {
		t.Fatalf("page 2 = %+v, want [oldest]", second)
	}
}

func TestGetRunPreloadsProperties(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "getrun host", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.SetProperty(ctx, run.ID, "thrust", "12k lbf"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}

	got, err := p.GetRun(ctx, run.ID)
	if err != nil {
		t.Fatalf("GetRun: %v", err)
	}
	if len(got.Properties) != 1 {
		t.Fatalf("GetRun properties = %+v, want 1 (regression: attachProperties copy bug)", got.Properties)
	}
	if got.Properties[0].Name != "thrust" || got.Properties[0].Value != "12k lbf" {
		t.Errorf("GetRun property = %+v", got.Properties[0])
	}
}

func TestListRunsPreloadsProperties(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "props host", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.SetProperty(ctx, run.ID, "fuel", "LOX/RP-1"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}
	if _, err := p.SetProperty(ctx, run.ID, "ambient_c", "18"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}

	runs, err := p.ListRuns(ctx, RunFilter{Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 {
		t.Fatalf("ListRuns returned %d runs, want 1", len(runs))
	}
	props := runs[0].Properties
	if len(props) != 2 {
		t.Fatalf("list did not preload properties: %+v", props)
	}
	// Ordered by name: ambient_c before fuel.
	if props[0].Name != "ambient_c" || props[1].Name != "fuel" {
		t.Errorf("properties not ordered by name: %+v", props)
	}
}

func TestPropertyUpsert(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "upsert host", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	first, err := p.SetProperty(ctx, run.ID, "thrust", "10k")
	if err != nil {
		t.Fatalf("SetProperty: %v", err)
	}
	second, err := p.SetProperty(ctx, run.ID, "thrust", "12k")
	if err != nil {
		t.Fatalf("SetProperty (upsert): %v", err)
	}
	if second.ID != first.ID {
		t.Errorf("upsert created a new row: %v vs %v", second.ID, first.ID)
	}
	if second.Value != "12k" {
		t.Errorf("upsert value = %q, want 12k", second.Value)
	}

	props, err := p.ListProperties(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListProperties: %v", err)
	}
	if len(props) != 1 {
		t.Errorf("ListProperties = %d rows, want 1", len(props))
	}
}

func TestPropertyUnknownRun(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, err := p.SetProperty(ctx, uuid.New(), "k", "v")
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetProperty on unknown run = %v, want ErrNotFound", err)
	}
}

func TestPropertyUpdateAndDelete(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "prop crud", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	pr, err := p.SetProperty(ctx, run.ID, " oxidizer flow", "40 kg/s")
	if err != nil {
		t.Fatalf("SetProperty: %v", err)
	}

	updated, err := p.UpdateProperty(ctx, pr.ID, "42 kg/s")
	if err != nil {
		t.Fatalf("UpdateProperty: %v", err)
	}
	if updated.Value != "42 kg/s" || updated.Name != " oxidizer flow" {
		t.Errorf("UpdateProperty = %+v", updated)
	}

	if err := p.DeleteProperty(ctx, pr.ID); err != nil {
		t.Fatalf("DeleteProperty: %v", err)
	}
	if err := p.DeleteProperty(ctx, pr.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second DeleteProperty = %v, want ErrNotFound", err)
	}
	if _, err := p.UpdateProperty(ctx, pr.ID, "x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("UpdateProperty on deleted = %v, want ErrNotFound", err)
	}
}

func uuidPtr(u uuid.UUID) *uuid.UUID { return &u }
