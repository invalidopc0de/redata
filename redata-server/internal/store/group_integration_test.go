package store

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The SystemGroup and faceted-runs integration tests (run-browser D1/D2).
// Like the rest of the suite they need REDATA_TEST_POSTGRES_URL and skip
// without it; the migration test builds its own scratch database the way
// the 00006 backfill test does.

// seedGroup inserts a group directly (v1 has no group mutations — the tree
// is seeded deploy data, so the test seeds it the way a deployment would).
func seedGroup(t *testing.T, p *Postgres, parentID *uuid.UUID, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := p.pool.QueryRow(context.Background(),
		`INSERT INTO redata_system_groups (parent_id, name) VALUES ($1, $2) RETURNING group_id`,
		parentID, name).Scan(&id)
	if err != nil {
		t.Fatalf("seeding group %q: %v", name, err)
	}
	return id
}

// seedSystemWithGroup inserts a system carrying a group assignment.
func seedSystemWithGroup(t *testing.T, p *Postgres, name string, groupID *uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := p.pool.QueryRow(context.Background(),
		`INSERT INTO redata_systems (name, group_id) VALUES ($1, $2) RETURNING system_id`,
		name, groupID).Scan(&id)
	if err != nil {
		t.Fatalf("seeding system %q: %v", name, err)
	}
	return id
}

// TestMigration00008GroupsBackfill exercises the upgrade path: a database
// created before the groups slice carries systems with no group. Migration
// 00008 must add the table (EMPTY — the topology is deploy data), add the
// nullable systems.group_id column, and leave every existing system at the
// implicit root (group_id NULL — the backfill). It also pins the two
// uniqueness rules the DDL promises: per-parent names, and root names via
// the partial index (Postgres treats NULL parents as distinct in UNIQUE,
// so the table constraint alone would let duplicate roots through).
func TestMigration00008GroupsBackfill(t *testing.T) {
	base := os.Getenv("REDATA_TEST_POSTGRES_URL")
	if base == "" {
		t.Skip("REDATA_TEST_POSTGRES_URL not set; skipping integration tests")
	}
	ctx := context.Background()

	baseURL, err := url.Parse(base)
	if err != nil {
		t.Fatalf("parsing REDATA_TEST_POSTGRES_URL: %v", err)
	}
	adminURL := *baseURL
	adminURL.Path = "/postgres"
	scratchURL := *baseURL
	scratchURL.Path = "/redata_groups_test"
	scratchDSN := scratchURL.String()

	admin, err := sql.Open("pgx", adminURL.String())
	if err != nil {
		t.Fatalf("opening admin connection: %v", err)
	}
	t.Cleanup(func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if _, err := admin.ExecContext(dropCtx, `DROP DATABASE IF EXISTS redata_groups_test`); err != nil {
			t.Errorf("dropping scratch database: %v", err)
		}
		admin.Close()
	})
	if _, err := admin.ExecContext(ctx, `DROP DATABASE IF EXISTS redata_groups_test`); err != nil {
		t.Fatalf("dropping leftover scratch database: %v", err)
	}
	if _, err := admin.ExecContext(ctx, `CREATE DATABASE redata_groups_test`); err != nil {
		t.Fatalf("creating scratch database: %v", err)
	}

	// Stage the pre-00008 state and seed a system the backfill must cover.
	if err := migrateTo(ctx, scratchDSN, 7); err != nil {
		t.Fatalf("migrating scratch database to v7: %v", err)
	}
	db, err := sql.Open("pgx", scratchDSN)
	if err != nil {
		t.Fatalf("opening scratch connection: %v", err)
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO redata_systems (name) VALUES ($1)`, "pre-group system"); err != nil {
		db.Close()
		t.Fatalf("seeding pre-group system: %v", err)
	}
	db.Close()

	if err := migrateTo(ctx, scratchDSN, 0); err != nil {
		t.Fatalf("migrating scratch database forward: %v", err)
	}

	q, err := sql.Open("pgx", scratchDSN)
	if err != nil {
		t.Fatalf("opening scratch connection: %v", err)
	}
	defer q.Close()

	// The table exists and ships empty (the topology is deploy data).
	var groupCount int
	if err := q.QueryRowContext(ctx, `SELECT count(*) FROM redata_system_groups`).Scan(&groupCount); err != nil {
		t.Fatalf("counting groups: %v", err)
	}
	if groupCount != 0 {
		t.Errorf("group count = %d, want 0 (the migration ships empty)", groupCount)
	}

	// The backfill: the pre-existing system sits at the implicit root.
	var nullGroups, total int
	if err := q.QueryRowContext(ctx,
		`SELECT count(*) FILTER (WHERE group_id IS NULL), count(*) FROM redata_systems`).
		Scan(&nullGroups, &total); err != nil {
		t.Fatalf("reading systems' groups: %v", err)
	}
	if total != 1 || nullGroups != 1 {
		t.Errorf("systems at implicit root = %d/%d, want 1/1", nullGroups, total)
	}

	// Root-name uniqueness: the partial index exists and rejects a
	// duplicate root name (the table's UNIQUE(parent_id, name) would not,
	// NULL parents being distinct).
	if _, err := q.ExecContext(ctx,
		`INSERT INTO redata_system_groups (name) VALUES ($1)`, "Launch Sites"); err != nil {
		t.Fatalf("seeding first root group: %v", err)
	}
	if _, err := q.ExecContext(ctx,
		`INSERT INTO redata_system_groups (name) VALUES ($1)`, "Launch Sites"); err == nil {
		t.Error("duplicate root group name accepted; want the partial unique index to refuse")
	}
}

func TestSystemGroupNameUniquenessPerParent(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	root := seedGroup(t, p, nil, "Launch Sites")
	// The same name under a different parent is fine (per-parent).
	seedGroup(t, p, &root, "Pad A")
	other := seedGroup(t, p, nil, "Bench")
	seedGroup(t, p, &other, "Pad A")

	// A duplicate under the same parent is not.
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_system_groups (parent_id, name) VALUES ($1, $2)`, root, "Pad A"); err == nil {
		t.Error("duplicate (parent, name) accepted; want a unique violation")
	} else if !errors.Is(mapErr(err), ErrAlreadyExists) {
		t.Errorf("duplicate (parent, name) err = %v, want ErrAlreadyExists", err)
	}
}

// TestListGroupsSubtreeRollups pins the recursive-CTE counts: a group's
// systemCount/runCount cover its whole subtree, not just its direct
// membership.
func TestListGroupsSubtreeRollups(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	launch := seedGroup(t, p, nil, "Launch Sites")
	padA := seedGroup(t, p, &launch, "Pad A")
	padB := seedGroup(t, p, &launch, "Pad B")
	bench := seedGroup(t, p, nil, "Bench")

	sysA := seedSystemWithGroup(t, p, "pad-a-rack", &padA)
	seedSystemWithGroup(t, p, "pad-b-rack", &padB)
	seedSystemWithGroup(t, p, "bench-rack", &bench)
	seedSystemWithGroup(t, p, "unassigned", nil) // implicit root

	if _, err := p.CreateRun(ctx, "pad-a flight", &sysA); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.CreateRun(ctx, "pad-a static fire", &sysA); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.CreateRun(ctx, "bench sweep", nil); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	groups, err := p.ListGroups(ctx)
	if err != nil {
		t.Fatalf("ListGroups: %v", err)
	}
	if len(groups) != 4 {
		t.Fatalf("ListGroups returned %d groups, want 4", len(groups))
	}

	byName := make(map[string]SystemGroup, len(groups))
	for _, g := range groups {
		byName[g.Name] = g
	}
	launchRow := byName["Launch Sites"]
	if launchRow.SystemCount != 2 || launchRow.RunCount != 2 {
		t.Errorf("Launch Sites rollup = %d systems / %d runs, want 2 / 2",
			launchRow.SystemCount, launchRow.RunCount)
	}
	if padA := byName["Pad A"]; padA.SystemCount != 1 || padA.RunCount != 2 {
		t.Errorf("Pad A rollup = %d systems / %d runs, want 1 / 2",
			padA.SystemCount, padA.RunCount)
	}
	if padB := byName["Pad B"]; padB.SystemCount != 1 || padB.RunCount != 0 {
		t.Errorf("Pad B rollup = %d systems / %d runs, want 1 / 0",
			padB.SystemCount, padB.RunCount)
	}
	if benchRow := byName["Bench"]; benchRow.SystemCount != 1 || benchRow.RunCount != 0 {
		t.Errorf("Bench rollup = %d systems / %d runs, want 1 / 0",
			benchRow.SystemCount, benchRow.RunCount)
	}
	if launchRow.ParentID != nil {
		t.Errorf("Launch Sites ParentID = %v, want nil (root)", *launchRow.ParentID)
	}
	if padA := byName["Pad A"]; padA.ParentID == nil || *padA.ParentID != launch {
		t.Errorf("Pad A ParentID = %v, want %v", padA.ParentID, launch)
	}
}

func TestSubtreeSystemIDs(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	launch := seedGroup(t, p, nil, "Launch Sites")
	padA := seedGroup(t, p, &launch, "Pad A")
	sysA := seedSystemWithGroup(t, p, "pad-a-rack", &padA)
	sysRoot := seedSystemWithGroup(t, p, "launch-direct", &launch)
	seedSystemWithGroup(t, p, "elsewhere", nil)

	ids, err := p.SubtreeSystemIDs(ctx, launch)
	if err != nil {
		t.Fatalf("SubtreeSystemIDs: %v", err)
	}
	if len(ids) != 2 {
		t.Fatalf("subtree ids = %d, want 2 (the direct system plus the child group's)", len(ids))
	}
	found := map[uuid.UUID]bool{}
	for _, id := range ids {
		found[id] = true
	}
	if !found[sysA] || !found[sysRoot] {
		t.Errorf("subtree ids missing an expected system: %v", ids)
	}

	// A leaf group sees only its own systems.
	leafIDs, err := p.SubtreeSystemIDs(ctx, padA)
	if err != nil {
		t.Fatalf("SubtreeSystemIDs(leaf): %v", err)
	}
	if len(leafIDs) != 1 || leafIDs[0] != sysA {
		t.Errorf("leaf subtree = %v, want just %v", leafIDs, sysA)
	}

	// An unknown group yields an empty list, not an error.
	none, err := p.SubtreeSystemIDs(ctx, uuid.New())
	if err != nil {
		t.Fatalf("SubtreeSystemIDs(unknown): %v", err)
	}
	if len(none) != 0 {
		t.Errorf("unknown group subtree = %v, want empty", none)
	}
}

// seedRunAt inserts a run with an explicit created_at (the date-range tests
// need inclusive-boundary precision the server's now() default cannot give).
func seedRunAt(t *testing.T, p *Postgres, name string, systemID *uuid.UUID, created time.Time) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := p.pool.QueryRow(context.Background(),
		`INSERT INTO redata_runs (name, system_id, created_at) VALUES ($1, $2, $3) RETURNING run_id`,
		name, systemID, created).Scan(&id)
	if err != nil {
		t.Fatalf("seeding run %q: %v", name, err)
	}
	return id
}

func TestListRunsSystemFilter(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	sysA := seedSystemWithGroup(t, p, "rack-a", nil)
	sysB := seedSystemWithGroup(t, p, "rack-b", nil)
	seedRunAt(t, p, "on-a", &sysA, time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "on-b", &sysB, time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC))

	runs, err := p.ListRuns(ctx, RunFilter{SystemID: &sysA, Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].Name != "on-a" {
		t.Errorf("system filter = %v, want just on-a", runs)
	}
}

func TestListRunsGroupSubtreeFilter(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	launch := seedGroup(t, p, nil, "Launch Sites")
	padA := seedGroup(t, p, &launch, "Pad A")
	sysA := seedSystemWithGroup(t, p, "pad-a-rack", &padA)
	sysOutside := seedSystemWithGroup(t, p, "outside", nil)
	seedRunAt(t, p, "in-subtree", &sysA, time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "outside", &sysOutside, time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC))

	// The subtree rollup: filtering on the PARENT group sees the child
	// group's system's runs too.
	runs, err := p.ListRuns(ctx, RunFilter{GroupID: &launch, Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].Name != "in-subtree" {
		t.Errorf("group filter = %v, want just in-subtree", runs)
	}

	// And a system-less run is never in any group's rollup.
	seedRunAt(t, p, "no-system", nil, time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC))
	runs, err = p.ListRuns(ctx, RunFilter{GroupID: &launch, Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 {
		t.Errorf("group filter with a system-less run = %v, want just in-subtree", runs)
	}
}

func TestListRunsNameFilter(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	seedRunAt(t, p, "Static Fire #1", nil, time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "static fire #2", nil, time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "Hot Fire", nil, time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC))

	// Case-insensitive substring.
	runs, err := p.ListRuns(ctx, RunFilter{Name: "STATIC fire", Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 2 {
		t.Errorf("name filter = %d runs, want 2 (case-insensitive substring)", len(runs))
	}

	// LIKE metacharacters in the input match literally, not as wildcards.
	seedRunAt(t, p, "100% throttle", nil, time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC))
	runs, err = p.ListRuns(ctx, RunFilter{Name: "100%", Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].Name != "100% throttle" {
		t.Errorf("wildcard-escaping name filter = %v, want just the literal match", runs)
	}
}

func TestListRunsDateRangeFilter(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	midday := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	seedRunAt(t, p, "before", nil, midday.Add(-48*time.Hour))
	seedRunAt(t, p, "at-start", nil, midday.Add(-24*time.Hour))
	seedRunAt(t, p, "at-end", nil, midday)
	seedRunAt(t, p, "after", nil, midday.Add(24*time.Hour))

	from := midday.Add(-24 * time.Hour)
	to := midday
	runs, err := p.ListRuns(ctx, RunFilter{From: &from, To: &to, Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	// Both bounds are inclusive.
	names := make([]string, 0, len(runs))
	for _, r := range runs {
		names = append(names, r.Name)
	}
	if len(names) != 2 {
		t.Fatalf("range filter = %v, want at-start and at-end", names)
	}
	if names[0] != "at-end" || names[1] != "at-start" {
		t.Errorf("range filter order = %v, want newest first (at-end, at-start)", names)
	}
}

func TestListRunsPropertyFilter(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run := storeRunForProps(t, p)
	if _, err := p.SetProperty(ctx, run.ID, "vehicle", "V42"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}
	if _, err := p.SetProperty(ctx, run.ID, "test-type", "static"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}
	other, err := p.CreateRun(ctx, "other", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if _, err := p.SetProperty(ctx, other.ID, "vehicle", "V43"); err != nil {
		t.Fatalf("SetProperty: %v", err)
	}

	// Exact key AND value.
	runs, err := p.ListRuns(ctx, RunFilter{PropertyKey: "vehicle", PropertyValue: "V42", Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].ID != run.ID {
		t.Errorf("property filter = %v, want just the V42 run", runs)
	}

	// The value alone (no key) is ignored — no filter.
	runs, err = p.ListRuns(ctx, RunFilter{PropertyValue: "V42", Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 2 {
		t.Errorf("value-without-key filter = %d runs, want all 2", len(runs))
	}

	// Exact match, not substring: "V4" matches nothing.
	runs, err = p.ListRuns(ctx, RunFilter{PropertyKey: "vehicle", PropertyValue: "V4", Limit: 10})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 0 {
		t.Errorf("substring property match = %v, want none (exact semantics)", runs)
	}
}

// storeRunForProps creates a run with a fixed created_at for the property
// tests (ordering stays deterministic).
func storeRunForProps(t *testing.T, p *Postgres) Run {
	t.Helper()
	id := seedRunAt(t, p, "prop run", nil, time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC))
	run, err := p.GetRun(context.Background(), id)
	if err != nil {
		t.Fatalf("GetRun: %v", err)
	}
	return run
}

func TestListRunsCombinesFilters(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	group := seedGroup(t, p, nil, "Launch Sites")
	sys := seedSystemWithGroup(t, p, "rack", &group)
	seedRunAt(t, p, "static fire V42", &sys, time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "static fire V43", &sys, time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
	seedRunAt(t, p, "hot fire V42", nil, time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC))

	from := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	to := time.Date(2026, 12, 15, 23, 59, 59, 0, time.UTC)
	runs, err := p.ListRuns(ctx, RunFilter{
		GroupID: &group, Name: "static", From: &from, To: &to,
		PropertyKey: "vehicle", PropertyValue: "V42", Limit: 10,
	})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 0 {
		t.Errorf("combined filter = %v, want none (no run matches every clause)", runs)
	}

	// Drop the property clause: the group + name + range clauses match one.
	runs, err = p.ListRuns(ctx, RunFilter{
		GroupID: &group, Name: "static", From: &from, To: &to, Limit: 10,
	})
	if err != nil {
		t.Fatalf("ListRuns: %v", err)
	}
	if len(runs) != 1 || runs[0].Name != "static fire V42" {
		t.Errorf("combined filter = %v, want just static fire V42", runs)
	}
}

func TestCountCitingRun(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, thrust, _ := snapshotFixture(t, p)
	frozen := freezeResolved(t, p, []uuid.UUID{thrust.ID})
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if _, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: from.Add(time.Hour), Buckets: 1200, Channels: frozen,
	}); err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}

	count, err := p.CountCitingRun(ctx, run.ID)
	if err != nil {
		t.Fatalf("CountCitingRun: %v", err)
	}
	if count != 1 {
		t.Errorf("count = %d, want 1", count)
	}

	// A run no snapshot cites counts zero.
	other, err := p.CreateRun(ctx, "uncited", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	zero, err := p.CountCitingRun(ctx, other.ID)
	if err != nil {
		t.Fatalf("CountCitingRun(uncited): %v", err)
	}
	if zero != 0 {
		t.Errorf("uncited count = %d, want 0", zero)
	}
}
