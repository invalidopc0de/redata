package graph

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/series"
	"github.com/invalidopc0de/redata-server/internal/stats"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// testContext is the wall's subject on a test context: these tests drive
// the resolvers directly (no wall in front), and the bootstrap subject is
// exempt from RBAC by construction — so they stay about what they tested
// before roles. The enforcement pins use fake role stores with ordinary
// subjects.
func testContext() context.Context {
	return auth.WithSubject(context.Background(), auth.BootstrapSubject)
}

// The fakes below implement the store interfaces in memory so resolver
// behavior (validation, error mapping, clamping, model conversion) can be
// tested without a database.

type fakeSystems struct {
	systems []store.System
	err     error
}

func (f *fakeSystems) CreateSystem(_ context.Context, name string) (store.System, error) {
	if f.err != nil {
		return store.System{}, f.err
	}
	s := store.System{ID: uuid.New(), Name: name}
	f.systems = append(f.systems, s)
	return s, nil
}

func (f *fakeSystems) ListSystems(_ context.Context) ([]store.System, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.systems, nil
}

func (f *fakeSystems) GetSystem(_ context.Context, id uuid.UUID) (store.System, error) {
	if f.err != nil {
		return store.System{}, f.err
	}
	for _, s := range f.systems {
		if s.ID == id {
			return s, nil
		}
	}
	return store.System{}, store.ErrNotFound
}

type fakeRuns struct {
	// props, when set, emulates the real store's invariants: runs come back
	// fully loaded with their properties, and deleting a run cascades.
	props               *fakeProps
	runs                []store.Run
	err                 error
	gotLimit, gotOffset int
	gotFilter           store.RunFilter
	getCalls            int // GetRun invocations (pins fetch-per-query claims)
}

// withProps attaches the run's properties, mirroring store.GetRun/ListRuns.
func (f *fakeRuns) withProps(run store.Run) store.Run {
	if f.props != nil {
		run.Properties = f.props.listFor(run.ID)
	}
	return run
}

func (f *fakeRuns) CreateRun(_ context.Context, name string, systemID *uuid.UUID) (store.Run, error) {
	if f.err != nil {
		return store.Run{}, f.err
	}
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	run := store.Run{ID: uuid.New(), Name: name, CreatedAt: now, UpdatedAt: now}
	if systemID != nil {
		run.System = &store.System{ID: *systemID, Name: "fake system"}
	}
	f.runs = append(f.runs, run)
	return f.withProps(run), nil
}

func (f *fakeRuns) UpdateRun(_ context.Context, id uuid.UUID, name string) (store.Run, error) {
	if f.err != nil {
		return store.Run{}, f.err
	}
	for i := range f.runs {
		if f.runs[i].ID == id {
			f.runs[i].Name = name
			f.runs[i].UpdatedAt = f.runs[i].CreatedAt.Add(time.Hour)
			return f.withProps(f.runs[i]), nil
		}
	}
	return store.Run{}, store.ErrNotFound
}

func (f *fakeRuns) DeleteRun(_ context.Context, id uuid.UUID) error {
	if f.err != nil {
		return f.err
	}
	for i := range f.runs {
		if f.runs[i].ID == id {
			f.runs = append(f.runs[:i], f.runs[i+1:]...)
			if f.props != nil {
				f.props.deleteForRun(id)
			}
			return nil
		}
	}
	return store.ErrNotFound
}

func (f *fakeRuns) GetRun(_ context.Context, id uuid.UUID) (store.Run, error) {
	f.getCalls++
	if f.err != nil {
		return store.Run{}, f.err
	}
	for _, run := range f.runs {
		if run.ID == id {
			return f.withProps(run), nil
		}
	}
	return store.Run{}, store.ErrNotFound
}

func (f *fakeRuns) ListRuns(_ context.Context, filter store.RunFilter) ([]store.Run, error) {
	f.gotFilter = filter
	f.gotLimit, f.gotOffset = filter.Limit, filter.Offset
	if f.err != nil {
		return nil, f.err
	}
	offset := filter.Offset
	if offset > len(f.runs) {
		offset = len(f.runs)
	}
	end := offset + filter.Limit
	if end > len(f.runs) {
		end = len(f.runs)
	}
	runs := make([]store.Run, 0, end-offset)
	for _, run := range f.runs[offset:end] {
		runs = append(runs, f.withProps(run))
	}
	return runs, nil
}

// fakeGroups serves the groups query in memory.
type fakeGroups struct {
	groups []store.SystemGroup
	err    error
}

func (f *fakeGroups) ListGroups(_ context.Context) ([]store.SystemGroup, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.groups, nil
}

type fakeProps struct {
	props      []store.RunProperty
	err        error
	gotSetName string
}

func (f *fakeProps) SetProperty(_ context.Context, runID uuid.UUID, name, value string) (store.RunProperty, error) {
	f.gotSetName = name
	if f.err != nil {
		return store.RunProperty{}, f.err
	}
	for i := range f.props {
		if f.props[i].RunID == runID && f.props[i].Name == name {
			f.props[i].Value = value
			return f.props[i], nil
		}
	}
	pr := store.RunProperty{ID: uuid.New(), RunID: runID, Name: name, Value: value}
	f.props = append(f.props, pr)
	return pr, nil
}

func (f *fakeProps) UpdateProperty(_ context.Context, id uuid.UUID, value string) (store.RunProperty, error) {
	if f.err != nil {
		return store.RunProperty{}, f.err
	}
	for i := range f.props {
		if f.props[i].ID == id {
			f.props[i].Value = value
			return f.props[i], nil
		}
	}
	return store.RunProperty{}, store.ErrNotFound
}

func (f *fakeProps) DeleteProperty(_ context.Context, id uuid.UUID) error {
	if f.err != nil {
		return f.err
	}
	for i := range f.props {
		if f.props[i].ID == id {
			f.props = append(f.props[:i], f.props[i+1:]...)
			return nil
		}
	}
	return store.ErrNotFound
}

func (f *fakeProps) ListProperties(_ context.Context, runID uuid.UUID) ([]store.RunProperty, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.listFor(runID), nil
}

func (f *fakeProps) GetProperty(_ context.Context, id uuid.UUID) (store.RunProperty, error) {
	if f.err != nil {
		return store.RunProperty{}, f.err
	}
	for _, p := range f.props {
		if p.ID == id {
			return p, nil
		}
	}
	return store.RunProperty{}, store.ErrNotFound
}

// listFor returns a run's properties ordered by insertion; mirrors the
// store's ORDER BY name closely enough for resolver tests.
func (f *fakeProps) listFor(runID uuid.UUID) []store.RunProperty {
	var out []store.RunProperty
	for _, p := range f.props {
		if p.RunID == runID {
			out = append(out, p)
		}
	}
	return out
}

// deleteForRun removes a run's properties, mirroring ON DELETE CASCADE.
func (f *fakeProps) deleteForRun(runID uuid.UUID) {
	kept := f.props[:0]
	for _, p := range f.props {
		if p.RunID != runID {
			kept = append(kept, p)
		}
	}
	f.props = kept
}

func newTestResolver(systems *fakeSystems, runs *fakeRuns, props *fakeProps) *Resolver {
	return &Resolver{SystemStore: systems, RunStore: runs, PropertyStore: props}
}

func strPtr(s string) *string { return &s }

func TestCreateSystemRejectsEmptyName(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().CreateSystem(testContext(), model.NewSystem{Name: "   "})
	if err == nil || !strings.Contains(err.Error(), "must not be empty") {
		t.Fatalf("err = %v, want empty-name error", err)
	}
}

func TestCreateSystemDuplicate(t *testing.T) {
	fake := &fakeSystems{err: store.ErrAlreadyExists}
	r := newTestResolver(fake, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().CreateSystem(testContext(), model.NewSystem{Name: "dup"})
	if err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("err = %v, want already-exists error", err)
	}
}

func TestCreateRunHappyPath(t *testing.T) {
	sysID := uuid.New()
	r := newTestResolver(&fakeSystems{systems: []store.System{{ID: sysID, Name: "pad"}}}, &fakeRuns{}, &fakeProps{})

	run, err := r.Mutation().CreateRun(testContext(), model.NewRun{
		Name:     "  static fire #1  ",
		SystemID: strPtr(sysID.String()),
	})
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	if run.Name != "static fire #1" {
		t.Errorf("name not trimmed: %q", run.Name)
	}
	if _, err := uuid.Parse(run.ID); err != nil {
		t.Errorf("id %q is not a UUID: %v", run.ID, err)
	}
	if run.System == nil || run.System.ID != sysID.String() {
		t.Errorf("system = %+v, want %v", run.System, sysID)
	}
	if run.Properties == nil {
		t.Error("properties is nil; non-null list must serialize as []")
	}
	if _, err := time.Parse(time.RFC3339, run.CreatedAt); err != nil {
		t.Errorf("createdAt %q not RFC3339: %v", run.CreatedAt, err)
	}
	if _, err := time.Parse(time.RFC3339, run.UpdatedAt); err != nil {
		t.Errorf("updatedAt %q not RFC3339: %v", run.UpdatedAt, err)
	}
}

func TestCreateRunUnknownSystem(t *testing.T) {
	runs := &fakeRuns{err: store.ErrNotFound}
	r := newTestResolver(&fakeSystems{}, runs, &fakeProps{})
	_, err := r.Mutation().CreateRun(testContext(), model.NewRun{
		Name:     "orphan",
		SystemID: strPtr(uuid.New().String()),
	})
	if err == nil || err.Error() != "system not found" {
		t.Fatalf("err = %v, want 'system not found'", err)
	}
}

func TestCreateRunInvalidSystemID(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().CreateRun(testContext(), model.NewRun{
		Name:     "bad",
		SystemID: strPtr("not-a-uuid"),
	})
	if err == nil || !strings.Contains(err.Error(), "must be a UUID") {
		t.Fatalf("err = %v, want UUID validation error", err)
	}
}

func TestRunQueryMissingIsNull(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	run, err := r.Query().Run(testContext(), uuid.New().String())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if run != nil {
		t.Errorf("run = %+v, want nil for unknown id", run)
	}
}

func TestRunQueryInvalidID(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Query().Run(testContext(), "nope")
	if err == nil || !strings.Contains(err.Error(), "must be a UUID") {
		t.Fatalf("err = %v, want UUID validation error", err)
	}
}

func TestRunsClampLimitAndOffset(t *testing.T) {
	tests := []struct {
		name          string
		limit, offset *int32
		wantLimit     int
		wantOffset    int
	}{
		{"defaults", nil, nil, defaultRunLimit, 0},
		{"cap oversized limit", int32Ptr(10000), nil, maxRunLimit, 0},
		{"clamp below-minimum", int32Ptr(-5), int32Ptr(-3), 1, 0},
		{"pass-through", int32Ptr(10), int32Ptr(3), 10, 3},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			runs := &fakeRuns{}
			r := newTestResolver(&fakeSystems{}, runs, &fakeProps{})
			if _, err := r.Query().Runs(testContext(), tt.limit, tt.offset,
				nil, nil, nil, nil, nil, nil, nil); err != nil {
				t.Fatalf("Runs: %v", err)
			}
			if runs.gotLimit != tt.wantLimit || runs.gotOffset != tt.wantOffset {
				t.Errorf("store got limit=%d offset=%d, want %d/%d",
					runs.gotLimit, runs.gotOffset, tt.wantLimit, tt.wantOffset)
			}
		})
	}
}

func TestRunsEmptyListIsNotNull(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	runs, err := r.Query().Runs(testContext(), nil, nil, nil, nil, nil, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("Runs: %v", err)
	}
	if runs == nil {
		t.Fatal("runs is nil; non-null list must serialize as []")
	}
}

func TestRunsFilterPassThrough(t *testing.T) {
	runs := &fakeRuns{}
	r := newTestResolver(&fakeSystems{}, runs, &fakeProps{})
	sysID := uuid.New().String()
	groupID := uuid.New().String()
	if _, err := r.Query().Runs(testContext(),
		int32Ptr(100), int32Ptr(5),
		strPtr(sysID), strPtr(groupID), strPtr("static fire"),
		strPtr("2026-12-01T00:00:00Z"), strPtr("2026-12-31T23:59:59Z"),
		strPtr("vehicle"), strPtr("V42"),
	); err != nil {
		t.Fatalf("Runs: %v", err)
	}
	got := runs.gotFilter
	if got.SystemID == nil || got.SystemID.String() != sysID {
		t.Errorf("filter.SystemID = %v, want %s", got.SystemID, sysID)
	}
	if got.GroupID == nil || got.GroupID.String() != groupID {
		t.Errorf("filter.GroupID = %v, want %s", got.GroupID, groupID)
	}
	if got.Name != "static fire" {
		t.Errorf("filter.Name = %q, want %q", got.Name, "static fire")
	}
	if got.From == nil || !got.From.Equal(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("filter.From = %v, want 2026-12-01T00:00Z", got.From)
	}
	if got.To == nil || !got.To.Equal(time.Date(2026, 12, 31, 23, 59, 59, 0, time.UTC)) {
		t.Errorf("filter.To = %v, want 2026-12-31T23:59:59Z", got.To)
	}
	if got.PropertyKey != "vehicle" || got.PropertyValue != "V42" {
		t.Errorf("filter property = %q/%q, want vehicle/V42", got.PropertyKey, got.PropertyValue)
	}
	if got.Limit != 100 || got.Offset != 5 {
		t.Errorf("filter limit/offset = %d/%d, want 100/5", got.Limit, got.Offset)
	}
}

func TestRunsFilterEmptyNameIsNoFilter(t *testing.T) {
	runs := &fakeRuns{}
	r := newTestResolver(&fakeSystems{}, runs, &fakeProps{})
	if _, err := r.Query().Runs(testContext(),
		nil, nil, nil, nil, strPtr("   "), nil, nil, nil, nil,
	); err != nil {
		t.Fatalf("Runs: %v", err)
	}
	if runs.gotFilter.Name != "" {
		t.Errorf("filter.Name = %q, want empty (whitespace-only name is no filter)", runs.gotFilter.Name)
	}
}

func TestRunsFilterInvalidInputs(t *testing.T) {
	tests := []struct {
		name                        string
		systemID, groupID, from, to *string
		want                        string
	}{
		{"systemId", strPtr("nope"), nil, nil, nil, "systemId"},
		{"groupId", nil, strPtr("nope"), nil, nil, "groupId"},
		{"from", nil, nil, strPtr("yesterday"), nil, "from"},
		{"to", nil, nil, nil, strPtr("yesterday"), "to"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
			_, err := r.Query().Runs(testContext(),
				nil, nil, tt.systemID, tt.groupID, nil, tt.from, tt.to, nil, nil)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("err = %v, want a %s validation error", err, tt.want)
			}
		})
	}
}

func TestGroupsRollups(t *testing.T) {
	parentID := uuid.New()
	groups := &fakeGroups{groups: []store.SystemGroup{
		{ID: parentID, Name: "Launch Sites", SystemCount: 3, RunCount: 12},
		{ID: uuid.New(), ParentID: &parentID, Name: "Pad A", SystemCount: 1, RunCount: 4},
	}}
	r := &Resolver{GroupStore: groups}
	got, err := r.Query().Groups(testContext())
	if err != nil {
		t.Fatalf("Groups: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("Groups returned %d groups, want 2", len(got))
	}
	if got[0].GroupID != parentID.String() || got[0].SystemCount != 3 || got[0].RunCount != 12 {
		t.Errorf("group[0] = %+v, want the parent with its rollups", got[0])
	}
	if got[0].ParentID != nil {
		t.Errorf("root group ParentID = %v, want nil", *got[0].ParentID)
	}
	if got[1].ParentID == nil || *got[1].ParentID != parentID.String() {
		t.Errorf("child group ParentID = %v, want %s", got[1].ParentID, parentID)
	}
}

func TestGroupsEmptyListIsNotNull(t *testing.T) {
	r := &Resolver{GroupStore: &fakeGroups{}}
	groups, err := r.Query().Groups(testContext())
	if err != nil {
		t.Fatalf("Groups: %v", err)
	}
	if groups == nil {
		t.Fatal("groups is nil; non-null list must serialize as []")
	}
}

func TestSnapshotCitations(t *testing.T) {
	runID := uuid.New()
	snaps := &fakeSnapshotStore{citations: map[uuid.UUID]int{runID: 3}}
	r := &Resolver{SnapshotStore: snaps}
	count, err := r.Query().SnapshotCitations(testContext(), runID.String())
	if err != nil {
		t.Fatalf("SnapshotCitations: %v", err)
	}
	if count != 3 {
		t.Errorf("count = %d, want 3", count)
	}

	// An uncited run counts zero — the count is a query, not a loud reference.
	zero, err := r.Query().SnapshotCitations(testContext(), uuid.New().String())
	if err != nil {
		t.Fatalf("SnapshotCitations uncited: %v", err)
	}
	if zero != 0 {
		t.Errorf("uncited count = %d, want 0", zero)
	}

	if _, err := r.Query().SnapshotCitations(testContext(), "nope"); err == nil ||
		!strings.Contains(err.Error(), "runId") {
		t.Fatalf("err = %v, want a runId validation error", err)
	}
}

func TestUpdateRunNotFound(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().UpdateRun(testContext(), model.UpdateRun{
		ID:   uuid.New().String(),
		Name: "x",
	})
	if err == nil || err.Error() != "run not found" {
		t.Fatalf("err = %v, want 'run not found'", err)
	}
}

func TestDeleteRun(t *testing.T) {
	runs := &fakeRuns{}
	r := newTestResolver(&fakeSystems{}, runs, &fakeProps{})

	created, err := runs.CreateRun(testContext(), "gone soon", nil)
	if err != nil {
		t.Fatal(err)
	}
	ok, err := r.Mutation().DeleteRun(testContext(), created.ID.String())
	if err != nil || !ok {
		t.Fatalf("DeleteRun = (%v, %v), want (true, nil)", ok, err)
	}
	_, err = r.Mutation().DeleteRun(testContext(), created.ID.String())
	if err == nil || err.Error() != "run not found" {
		t.Fatalf("second DeleteRun err = %v, want 'run not found'", err)
	}
}

func TestSetRunProperty(t *testing.T) {
	props := &fakeProps{}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	runID := uuid.New()
	seedRun(r, runID, "run")

	property, err := r.Mutation().SetRunProperty(testContext(), model.NewRunProperty{
		RunID: runID.String(),
		Name:  "  thrust  ",
		Value: "12k lbf",
	})
	if err != nil {
		t.Fatalf("SetRunProperty: %v", err)
	}
	if props.gotSetName != "thrust" {
		t.Errorf("name not trimmed at store boundary: %q", props.gotSetName)
	}
	if property.Name != "thrust" || property.Value != "12k lbf" {
		t.Errorf("property = %+v", property)
	}
	if _, err := uuid.Parse(property.ID); err != nil {
		t.Errorf("property id %q is not a UUID", property.ID)
	}
	// The schema promises RunProperty.run is non-null (S-1).
	if property.Run == nil || property.Run.ID != runID.String() || property.Run.Name != "run" {
		t.Errorf("property.run = %+v, want the seeded run", property.Run)
	}
}

// seedRun puts a run in the resolver's fake run store, for resolvers that
// stamp the parent run onto nested types (S-1).
func seedRun(r *Resolver, id uuid.UUID, name string) {
	r.RunStore.(*fakeRuns).runs = append(r.RunStore.(*fakeRuns).runs, store.Run{
		ID: id, Name: name,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	})
}

func TestUpdateRunPropertyPopulatesRun(t *testing.T) {
	props := &fakeProps{}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	runID := uuid.New()
	seedRun(r, runID, "run")
	pr, err := props.SetProperty(testContext(), runID, "k", "v1")
	if err != nil {
		t.Fatal(err)
	}

	got, err := r.Mutation().UpdateRunProperty(testContext(), model.UpdateRunProperty{
		ID:    pr.ID.String(),
		Value: "v2",
	})
	if err != nil {
		t.Fatalf("UpdateRunProperty: %v", err)
	}
	if got.Value != "v2" {
		t.Errorf("value = %q, want v2", got.Value)
	}
	// The schema promises RunProperty.run is non-null (S-1): the updated
	// property names its run.
	if got.Run == nil || got.Run.ID != runID.String() || got.Run.Name != "run" {
		t.Errorf("property.run = %+v, want the seeded run", got.Run)
	}
}

func TestRunPropertiesPopulatesRun(t *testing.T) {
	props := &fakeProps{}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	runID := uuid.New()
	seedRun(r, runID, "run")
	if _, err := props.SetProperty(testContext(), runID, "a", "1"); err != nil {
		t.Fatal(err)
	}
	if _, err := props.SetProperty(testContext(), runID, "b", "2"); err != nil {
		t.Fatal(err)
	}

	got, err := r.Query().RunProperties(testContext(), runID.String())
	if err != nil {
		t.Fatalf("RunProperties: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("props = %d, want 2", len(got))
	}
	// Every property carries the parent run (schema: non-null, S-1); an
	// unknown run still lists empty (the resolver's convention — pinned by
	// TestRunPropertiesEmptyForUnknownRun).
	for _, p := range got {
		if p.Run == nil || p.Run.ID != runID.String() || p.Run.Name != "run" {
			t.Errorf("property %q run = %+v, want the seeded run", p.Name, p.Run)
		}
	}
}

func TestNestedRunPropertiesCarryTheirRun(t *testing.T) {
	// CR-4-1: RunProperty.run is non-null everywhere a property surfaces —
	// including nested inside a Run (run.properties.run), built by
	// toModelRun. Each property points back at its run; gqlgen executes
	// query-driven, so the self-reference is safe.
	props := &fakeProps{}
	runs := &fakeRuns{props: props} // the fake attaches properties, like the real GetRun
	r := newTestResolver(&fakeSystems{}, runs, props)
	runID := uuid.New()
	seedRun(r, runID, "run")
	if _, err := props.SetProperty(testContext(), runID, "k", "v"); err != nil {
		t.Fatal(err)
	}

	got, err := r.Query().Run(testContext(), runID.String())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if got == nil || len(got.Properties) != 1 {
		t.Fatalf("run = %+v, want the seeded run with 1 property", got)
	}
	p := got.Properties[0]
	if p.Run == nil {
		t.Fatal("property.run is nil; the nested path violates the non-null schema")
	}
	if p.Run.ID != got.ID || p.Run.Name != got.Name {
		t.Errorf("property.run = %+v, want the enclosing run", p.Run)
	}
	// Depth 2: the property's run's own properties carry the run too.
	if len(p.Run.Properties) != 1 || p.Run.Properties[0].Run == nil {
		t.Error("nested run.properties[0].run is nil")
	}
}

func TestStampedRunNestedPropertiesCarryTheirRun(t *testing.T) {
	// The S-1 stamping routes through toModelRun too: a channel's run's
	// properties must carry their run (CR-4-1's newly activated path —
	// runChannels { run { properties { run } } }).
	props := &fakeProps{}
	runs := &fakeRuns{props: props}
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	r.RunStore = runs
	runID, _ := tsChannelFixture(r)
	if _, err := props.SetProperty(testContext(), runID, "k", "v"); err != nil {
		t.Fatal(err)
	}

	got, err := r.Query().RunChannels(testContext(), runID.String(), nil)
	if err != nil {
		t.Fatalf("RunChannels: %v", err)
	}
	if len(got) != 1 || got[0].Run == nil {
		t.Fatalf("channels = %+v", got)
	}
	if len(got[0].Run.Properties) != 1 {
		t.Fatalf("channel.run.properties = %d, want 1", len(got[0].Run.Properties))
	}
	if got[0].Run.Properties[0].Run == nil {
		t.Error("channel.run.properties[0].run is nil — the nested path the stamping activates")
	}
}

func TestSetRunPropertyUnknownRun(t *testing.T) {
	props := &fakeProps{err: store.ErrNotFound}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	_, err := r.Mutation().SetRunProperty(testContext(), model.NewRunProperty{
		RunID: uuid.New().String(),
		Name:  "k",
		Value: "v",
	})
	if err == nil || err.Error() != "run not found" {
		t.Fatalf("err = %v, want 'run not found'", err)
	}
}

func TestUpdateRunPropertyNotFound(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().UpdateRunProperty(testContext(), model.UpdateRunProperty{
		ID:    uuid.New().String(),
		Value: "v",
	})
	if err == nil || err.Error() != "property not found" {
		t.Fatalf("err = %v, want 'property not found'", err)
	}
}

func TestDeleteRunProperty(t *testing.T) {
	props := &fakeProps{}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	runID := uuid.New()
	seedRun(r, runID, "run")

	pr, err := props.SetProperty(testContext(), runID, "k", "v")
	if err != nil {
		t.Fatal(err)
	}
	ok, err := r.Mutation().DeleteRunProperty(testContext(), pr.ID.String())
	if err != nil || !ok {
		t.Fatalf("DeleteRunProperty = (%v, %v), want (true, nil)", ok, err)
	}
	_, err = r.Mutation().DeleteRunProperty(testContext(), pr.ID.String())
	if err == nil || err.Error() != "property not found" {
		t.Fatalf("second delete err = %v, want 'property not found'", err)
	}
}

func TestRunPropertiesEmptyForUnknownRun(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	props, err := r.Query().RunProperties(testContext(), uuid.New().String())
	if err != nil {
		t.Fatalf("RunProperties: %v", err)
	}
	if props == nil || len(props) != 0 {
		t.Errorf("props = %+v, want empty non-nil list", props)
	}
}

func TestInternalErrorsDoNotLeak(t *testing.T) {
	boom := errors.New("dial tcp 10.0.0.5:5432: connect: connection refused (internal)")
	r := newTestResolver(&fakeSystems{err: boom}, &fakeRuns{}, &fakeProps{})
	_, err := r.Query().Systems(testContext())
	if err == nil {
		t.Fatal("err = nil, want generic internal error")
	}
	if strings.Contains(err.Error(), "10.0.0.5") || strings.Contains(err.Error(), "connection refused") {
		t.Errorf("internal details leaked into client error: %v", err)
	}
}

func int32Ptr(v int32) *int32 { return &v }

// ---- timeseries fakes ----

type fakeChannelStore struct {
	byRun    map[uuid.UUID][]store.TsChannel
	runNames map[uuid.UUID]string
	err      error
}

func (f *fakeChannelStore) GetTsChannel(_ context.Context, id uuid.UUID) (store.TsChannel, error) {
	if f.err != nil {
		return store.TsChannel{}, f.err
	}
	for _, channels := range f.byRun {
		for _, ch := range channels {
			if ch.ID == id {
				return ch, nil
			}
		}
	}
	return store.TsChannel{}, store.ErrNotFound
}

// GetTsChannelsByIDs mirrors the real store: input order preserved,
// duplicates collapsed, missing ids reported in input order.
func (f *fakeChannelStore) GetTsChannelsByIDs(_ context.Context, ids []uuid.UUID) ([]store.TsChannelWithRun, []uuid.UUID, error) {
	if f.err != nil {
		return nil, nil, f.err
	}
	found := make(map[uuid.UUID]store.TsChannel)
	for _, channels := range f.byRun {
		for _, ch := range channels {
			found[ch.ID] = ch
		}
	}
	channels := make([]store.TsChannelWithRun, 0, len(ids))
	var missing []uuid.UUID
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		ch, ok := found[id]
		if !ok {
			missing = append(missing, id)
			continue
		}
		channels = append(channels, store.TsChannelWithRun{TsChannel: ch, RunName: f.runNames[ch.RunID]})
	}
	return channels, missing, nil
}

func (f *fakeChannelStore) UpsertTsChannel(_ context.Context, _ store.TsChannelUpsert) (store.TsChannel, error) {
	panic("unused in resolver tests")
}

// UpdateTsChannelStats mirrors the real store: the estimates and cache key
// land on the catalog row, and the updated row comes back.
func (f *fakeChannelStore) UpdateTsChannelStats(_ context.Context, id uuid.UUID, st store.TsChannelStats) (store.TsChannel, error) {
	if f.err != nil {
		return store.TsChannel{}, f.err
	}
	for _, channels := range f.byRun {
		for i, ch := range channels {
			if ch.ID != id {
				continue
			}
			ch.SampleRateHz = st.SampleRateHz
			ch.DeltaMeanNs = st.DeltaMeanNs
			ch.DeltaStddevNs = st.DeltaStddevNs
			ch.QuantizationStep = st.QuantizationStep
			ch.StatsRowCount = st.RowCount
			ch.StatsTsMax = st.TsMax
			now := time.Now()
			ch.StatsComputedAt = &now
			f.byRun[ch.RunID][i] = ch
			return ch, nil
		}
	}
	return store.TsChannel{}, store.ErrNotFound
}

func (f *fakeChannelStore) ListTsChannels(_ context.Context, runID uuid.UUID) ([]store.TsChannel, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.byRun[runID], nil
}

func (f *fakeChannelStore) ListTsChannelsByStream(_ context.Context, runID uuid.UUID, streamID uuid.UUID) ([]store.TsChannel, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []store.TsChannel
	for _, ch := range f.byRun[runID] {
		if ch.StreamID == streamID {
			out = append(out, ch)
		}
	}
	return out, nil
}

// fakeStreamStore serves the run's streams to the stream-stamping paths
// (runChannels, series) and the runStreams query. The real ListStreams
// hides channel-less streams and orders by label; the fake returns what a
// test seeds, so the graph tests pin the stamping/query logic while the
// ordering/hiding rules stay pinned by the store's integration tests.
type fakeStreamStore struct {
	byRun     map[uuid.UUID][]store.Stream
	listCalls int
	err       error
}

func (f *fakeStreamStore) ResolveStream(_ context.Context, _ uuid.UUID, _ string) (store.Stream, error) {
	panic("unused in resolver tests")
}

func (f *fakeStreamStore) ListStreams(_ context.Context, runID uuid.UUID) ([]store.Stream, error) {
	f.listCalls++
	if f.err != nil {
		return nil, f.err
	}
	return f.byRun[runID], nil
}

type fakeIngestStore struct {
	jobs []store.IngestJob
	err  error
}

func (f *fakeIngestStore) GetIngestJob(_ context.Context, id uuid.UUID) (store.IngestJob, error) {
	if f.err != nil {
		return store.IngestJob{}, f.err
	}
	for _, job := range f.jobs {
		if job.ID == id {
			return job, nil
		}
	}
	return store.IngestJob{}, store.ErrNotFound
}

func (f *fakeIngestStore) ListIngestJobs(_ context.Context, _ uuid.UUID) ([]store.IngestJob, error) {
	if f.err != nil {
		return nil, f.err
	}
	return f.jobs, nil
}

func (f *fakeIngestStore) CreateIngestJob(_ context.Context, _ store.IngestJobCreate) (store.IngestJob, bool, error) {
	panic("unused in resolver tests")
}

func (f *fakeIngestStore) GetIngestJobByChunkID(_ context.Context, _ uuid.UUID) (store.IngestJob, error) {
	panic("unused in resolver tests")
}

func (f *fakeIngestStore) UpdateIngestJobStatus(_ context.Context, _ uuid.UUID, _ store.IngestJobUpdate) (store.IngestJob, error) {
	panic("unused in resolver tests")
}

func (f *fakeIngestStore) DeleteIngestJob(_ context.Context, _ uuid.UUID) error {
	panic("unused in resolver tests")
}

func (f *fakeIngestStore) MarkInterruptedJobs(_ context.Context) (int, error) {
	panic("unused in resolver tests")
}

// fakeSnapshotStore implements store.PlotSnapshotStore in memory; codes are
// deterministic so tests can address snapshots. lastCreate records the most
// recent create input so tests can assert validation/clamping at the store
// boundary.
type fakeSnapshotStore struct {
	snapshots  []store.PlotSnapshot
	lastCreate store.PlotSnapshotCreate
	err        error
	// citations, when set, is what CountCitingRun returns (the fake has no
	// JSONB to scan); nil means zero.
	citations map[uuid.UUID]int
}

func (f *fakeSnapshotStore) CreatePlotSnapshot(_ context.Context, in store.PlotSnapshotCreate) (store.PlotSnapshot, error) {
	if f.err != nil {
		return store.PlotSnapshot{}, f.err
	}
	f.lastCreate = in
	snap := store.PlotSnapshot{
		Code:      fmt.Sprintf("snap%04d", len(f.snapshots)+1),
		CreatedAt: time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC),
		RangeFrom: in.RangeFrom,
		RangeTo:   in.RangeTo,
		Buckets:   in.Buckets,
		ZoomFrom:  in.ZoomFrom,
		ZoomTo:    in.ZoomTo,
		Channels:  in.Channels,
		Tags:      in.Tags,
	}
	f.snapshots = append(f.snapshots, snap)
	return snap, nil
}

func (f *fakeSnapshotStore) GetPlotSnapshot(_ context.Context, code string) (store.PlotSnapshot, error) {
	if f.err != nil {
		return store.PlotSnapshot{}, f.err
	}
	for _, snap := range f.snapshots {
		if snap.Code == code {
			return snap, nil
		}
	}
	return store.PlotSnapshot{}, store.ErrNotFound
}

func (f *fakeSnapshotStore) CountCitingRun(_ context.Context, runID uuid.UUID) (int, error) {
	if f.err != nil {
		return 0, f.err
	}
	return f.citations[runID], nil
}

// fakeSeriesReader feeds the real series.Service canned rows.
type fakeSeriesReader struct {
	rows [][]any
	err  error
	sql  string
}

func (f *fakeSeriesReader) QueryRows(_ context.Context, query string) ([][]any, error) {
	f.sql = query
	return f.rows, f.err
}

func newTsTestResolver(channels *fakeChannelStore, ingest *fakeIngestStore, reader *fakeSeriesReader) *Resolver {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	r.ChannelStore = channels
	r.StreamStore = &fakeStreamStore{}
	r.IngestStore = ingest
	r.SnapshotStore = &fakeSnapshotStore{}
	// Capture freezes the runs' tags (annotations design D3): every
	// timeseries fixture gets the empty annotation store unless a test
	// seeds one.
	r.AnnotationStore = &fakeAnnotationStore{}
	r.Plot = series.NewService(channels, reader, series.Config{Catalog: "iceberg", Namespace: "telemetry"})
	// The stats service shares the channel store and reader; tests that do
	// not select the stats fields never reach it.
	r.Stats = stats.NewService(channels, reader, stats.Config{Catalog: "iceberg", Namespace: "telemetry"})
	return r
}

// tsChannelFixture registers a run, its implicit stream, and a channel
// under that stream, and returns the run id plus the channel. The run is
// seeded into the resolver's run store so the run-existence check in
// RunChannels/IngestJobs passes; the stream so the RunChannel.stream
// stamping (design D6) finds the channel's stream.
func tsChannelFixture(r *Resolver) (uuid.UUID, store.TsChannel) {
	runID := uuid.New()
	seedRun(r, runID, "run")
	unit := "lbf"
	stream := store.Stream{
		ID: uuid.New(), RunID: runID, Label: "",
		ChannelCount: 1,
		CreatedAt:    time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
		UpdatedAt:    time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
	}
	r.StreamStore.(*fakeStreamStore).byRun = map[uuid.UUID][]store.Stream{runID: {stream}}
	ch := store.TsChannel{
		ID:            uuid.New(),
		RunID:         runID,
		StreamID:      stream.ID,
		Name:          "thrust",
		QualifiedName: "thrust",
		Unit:          &unit,
		SourceColumn:  "thrust [lbf]",
		IcebergColumn: "thrust",
		CreatedAt:     time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
		UpdatedAt:     time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
	}
	rowCount := int64(1234)
	ch.RowCount = &rowCount
	cs := r.ChannelStore.(*fakeChannelStore)
	cs.byRun = map[uuid.UUID][]store.TsChannel{runID: {ch}}
	cs.runNames = map[uuid.UUID]string{runID: "run"}
	return runID, ch
}

func TestRunChannelsListsAndErrors(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	runID, ch := tsChannelFixture(r)

	got, err := r.Query().RunChannels(testContext(), runID.String(), nil)
	if err != nil {
		t.Fatalf("RunChannels: %v", err)
	}
	if len(got) != 1 || got[0].ID != ch.ID.String() {
		t.Fatalf("channels = %+v, want the fixture", got)
	}
	if got[0].Name != "thrust" || got[0].Unit == nil || *got[0].Unit != "lbf" {
		t.Errorf("model conversion wrong: %+v", got[0])
	}
	if got[0].SourceColumn != "thrust [lbf]" {
		t.Errorf("sourceColumn = %q", got[0].SourceColumn)
	}
	if got[0].RowCount == nil || *got[0].RowCount != 1234 {
		t.Errorf("rowCount = %v", got[0].RowCount)
	}
	// The fixture channel predates type recording: null stays null on the
	// wire — "not recorded" (channel-types Option 2).
	if got[0].ValueType != nil {
		t.Errorf("valueType = %v, want null for an unrecorded channel", *got[0].ValueType)
	}
	// The schema promises RunChannel.run is non-null (S-1): the parent
	// run rides along on every channel.
	if got[0].Run == nil {
		t.Fatal("channel.run is nil; non-null field must be populated")
	}
	if got[0].Run.ID != runID.String() || got[0].Run.Name != "run" {
		t.Errorf("channel.run = %+v, want the fixture run", got[0].Run)
	}
	if got[0].Run.Properties == nil {
		t.Error("channel.run.properties is nil; non-null list must serialize as []")
	}
	// Design D6: the channel carries its qualified identity and its stream.
	if got[0].QualifiedName != "thrust" {
		t.Errorf("qualifiedName = %q, want the implicit stream's bare name", got[0].QualifiedName)
	}
	// The schema promises RunChannel.stream is non-null: the channel's
	// stream rides along, labelled and counted, with its run stamped (S-1).
	if got[0].Stream == nil {
		t.Fatal("channel.stream is nil; non-null field must be populated")
	}
	if got[0].Stream.Label != "" || got[0].Stream.ChannelCount != 1 {
		t.Errorf("channel.stream = %+v, want the implicit stream with count 1", got[0].Stream)
	}
	if got[0].Stream.Run == nil || got[0].Stream.Run.ID != runID.String() {
		t.Errorf("channel.stream.run = %+v, want the fixture run", got[0].Stream.Run)
	}

	unknown, err := r.Query().RunChannels(testContext(), uuid.New().String(), nil)
	if err == nil || err.Error() != "run not found" {
		t.Errorf("unknown run = (%v, %v), want 'run not found'", unknown, err)
	}
	if _, err := r.Query().RunChannels(testContext(), "nope", nil); err == nil ||
		!strings.Contains(err.Error(), "must be a UUID") {
		t.Errorf("bad id err = %v, want UUID validation", err)
	}
}

// TestRunChannelValueTypeWire pins the channel-types slice's wire field:
// the catalog's recorded Iceberg/Trino type rides the RunChannel query
// verbatim (boolean, bigint — the kinds the slice opens), and the
// conversion carries it through.
func TestRunChannelValueTypeWire(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	runID, ch := tsChannelFixture(r)

	valve := "boolean"
	limit := "bigint"
	cs := r.ChannelStore.(*fakeChannelStore)
	valveCh := ch
	valveCh.ID = uuid.New()
	valveCh.Name = "valve"
	valveCh.QualifiedName = "valve"
	valveCh.SourceColumn = "valve"
	valveCh.IcebergColumn = "valve"
	valveCh.Unit = nil
	valveCh.ValueType = &valve
	limitCh := ch
	limitCh.ID = uuid.New()
	limitCh.Name = "limit_switch"
	limitCh.QualifiedName = "limit_switch"
	limitCh.SourceColumn = "limit_switch"
	limitCh.IcebergColumn = "limit_switch"
	limitCh.Unit = nil
	limitCh.ValueType = &limit
	cs.byRun[runID] = []store.TsChannel{valveCh, limitCh}

	got, err := r.Query().RunChannels(testContext(), runID.String(), nil)
	if err != nil {
		t.Fatalf("RunChannels: %v", err)
	}
	byName := map[string]*model.RunChannel{}
	for _, m := range got {
		byName[m.Name] = m
	}
	if byName["valve"] == nil || byName["valve"].ValueType == nil ||
		*byName["valve"].ValueType != "boolean" {
		t.Errorf("valve valueType = %v, want boolean", byName["valve"])
	}
	if byName["limit_switch"] == nil || byName["limit_switch"].ValueType == nil ||
		*byName["limit_switch"].ValueType != "bigint" {
		t.Errorf("limit valueType = %v, want bigint", byName["limit_switch"])
	}
}

func TestRunStreams(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	runID, ch := tsChannelFixture(r)

	// A second, labelled stream carrying a channel of its own — the fixture
	// seeded the run's implicit '' stream with "thrust".
	gps := store.Stream{
		ID: uuid.New(), RunID: runID, Label: "fc1.gps1", ChannelCount: 1,
		CreatedAt: time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
		UpdatedAt: time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC),
	}
	ss := r.StreamStore.(*fakeStreamStore)
	ss.byRun[runID] = append(ss.byRun[runID], gps)
	cs := r.ChannelStore.(*fakeChannelStore)
	altitude := store.TsChannel{
		ID: uuid.New(), RunID: runID, StreamID: gps.ID,
		Name: "altitude", QualifiedName: "fc1.gps1.altitude",
		SourceColumn: "altitude", IcebergColumn: "fc1_gps1_altitude",
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	}
	cs.byRun[runID] = append(cs.byRun[runID], altitude)

	got, err := r.Query().RunStreams(testContext(), runID.String())
	if err != nil {
		t.Fatalf("RunStreams: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("RunStreams = %d streams, want 2", len(got))
	}
	// The fake serves seed order; the store's label ordering (implicit
	// first) is pinned by the store integration tests. Assert by label.
	byLabel := map[string]*model.Stream{}
	for _, s := range got {
		byLabel[s.Label] = s
	}
	implicit, ok := byLabel[""]
	if !ok {
		t.Fatalf("streams = %+v, want the implicit '' stream", got)
	}
	if implicit.ChannelCount != 1 || implicit.ID != ch.StreamID.String() {
		t.Errorf("implicit stream = %+v, want the fixture's (count 1)", implicit)
	}
	labeled, ok := byLabel["fc1.gps1"]
	if !ok || labeled.ChannelCount != 1 {
		t.Errorf("labeled stream = %+v, want fc1.gps1 with count 1", labeled)
	}
	// The schema promises Stream.run is non-null (S-1): every stream
	// carries its run, stamped once for the whole list.
	for _, s := range got {
		if s.Run == nil || s.Run.ID != runID.String() || s.Run.Name != "run" {
			t.Errorf("stream %q run = %+v, want the fixture run", s.Label, s.Run)
		}
	}

	// An unknown run is a loud "run not found" (the runChannels convention);
	// a malformed id fails UUID validation.
	if _, err := r.Query().RunStreams(testContext(), uuid.New().String()); err == nil ||
		err.Error() != "run not found" {
		t.Errorf("unknown run err = %v, want 'run not found'", err)
	}
	if _, err := r.Query().RunStreams(testContext(), "nope"); err == nil ||
		!strings.Contains(err.Error(), "must be a UUID") {
		t.Errorf("bad id err = %v, want UUID validation", err)
	}
}

func TestRunChannelsStreamFilter(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	runID, _ := tsChannelFixture(r)

	gps := store.Stream{
		ID: uuid.New(), RunID: runID, Label: "fc1.gps1", ChannelCount: 1,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	}
	r.StreamStore.(*fakeStreamStore).byRun[runID] = append(
		r.StreamStore.(*fakeStreamStore).byRun[runID], gps)
	cs := r.ChannelStore.(*fakeChannelStore)
	cs.byRun[runID] = append(cs.byRun[runID], store.TsChannel{
		ID: uuid.New(), RunID: runID, StreamID: gps.ID,
		Name: "altitude", QualifiedName: "fc1.gps1.altitude",
		SourceColumn: "altitude", IcebergColumn: "fc1_gps1_altitude",
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	})

	// The filter is the tree's per-stream lazy load (design D6): only the
	// stream's channels, each carrying its qualified identity.
	got, err := r.Query().RunChannels(testContext(), runID.String(), strPtr(gps.ID.String()))
	if err != nil {
		t.Fatalf("RunChannels(streamId): %v", err)
	}
	if len(got) != 1 || got[0].QualifiedName != "fc1.gps1.altitude" {
		t.Fatalf("filtered channels = %+v, want only fc1.gps1.altitude", got)
	}
	if got[0].Stream == nil || got[0].Stream.Label != "fc1.gps1" {
		t.Errorf("channel.stream = %+v, want fc1.gps1", got[0].Stream)
	}

	// An unknown (or another run's) stream id yields an empty list — the
	// filter is a query, while the run itself stays a loud reference.
	none, err := r.Query().RunChannels(testContext(), runID.String(), strPtr(uuid.New().String()))
	if err != nil || len(none) != 0 {
		t.Errorf("unknown streamId = (%v, %v), want (empty, nil)", none, err)
	}
	if _, err := r.Query().RunChannels(testContext(), runID.String(), strPtr(gps.ID.String())); err != nil {
		t.Errorf("run-not-found precedence broken: %v", err)
	}
	if _, err := r.Query().RunChannels(testContext(), uuid.New().String(), strPtr(gps.ID.String())); err == nil ||
		err.Error() != "run not found" {
		t.Errorf("unknown run err = %v, want 'run not found'", err)
	}
	if _, err := r.Query().RunChannels(testContext(), runID.String(), strPtr("nope")); err == nil ||
		!strings.Contains(err.Error(), "must be a UUID") {
		t.Errorf("bad streamId err = %v, want UUID validation", err)
	}

	// A channel whose stream is missing is data corruption (the FK makes it
	// impossible in a healthy DB): fail loud, never a nil non-null `stream`
	// — the S-1 discipline extended to the stream stamp.
	r.StreamStore.(*fakeStreamStore).byRun = nil
	if _, err := r.Query().RunChannels(testContext(), runID.String(), nil); err == nil ||
		err.Error() != "internal server error" {
		t.Errorf("missing stream: err = %v, want internal error", err)
	}
}

func TestIngestJobsMapsEveryStatus(t *testing.T) {
	channels := &fakeChannelStore{}

	count := 3
	errMsg := "trino exploded"
	chunkID := uuid.New()
	sessionID := uuid.New()
	deduped := int64(2)
	ingest := &fakeIngestStore{}
	r := newTsTestResolver(channels, ingest, &fakeSeriesReader{})
	runID, _ := tsChannelFixture(r)
	ingest.jobs = []store.IngestJob{
		{ID: uuid.New(), RunID: runID, Filename: "a.parquet", SizeBytes: 100, Status: store.IngestStatusReceived,
			CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()},
		{ID: uuid.New(), RunID: runID, Filename: "b.parquet", SizeBytes: 200, Status: store.IngestStatusIngesting,
			TimeColumn: strPtr("ts"), ChunkID: &chunkID, SessionID: &sessionID,
			CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()},
		{ID: uuid.New(), RunID: runID, Filename: "c.parquet", SizeBytes: 300, Status: store.IngestStatusFailed,
			Error: &errMsg, ChannelCount: &count,
			CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()},
		{ID: uuid.New(), RunID: runID, Filename: "d.parquet", SizeBytes: 400, Status: store.IngestStatusComplete,
			DeduplicatedRows: &deduped,
			CreatedAt:        time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()},
	}

	got, err := r.Query().IngestJobs(testContext(), runID.String())
	if err != nil {
		t.Fatalf("IngestJobs: %v", err)
	}
	if len(got) != 4 {
		t.Fatalf("jobs = %d, want 4", len(got))
	}
	want := []model.IngestJobStatus{
		model.IngestJobStatusReceived, model.IngestJobStatusIngesting,
		model.IngestJobStatusFailed, model.IngestJobStatusComplete,
	}
	for i, job := range got {
		if job.Status != want[i] {
			t.Errorf("job[%d].status = %v, want %v", i, job.Status, want[i])
		}
		// The schema promises IngestJob.run is non-null (S-1).
		if job.Run == nil {
			t.Fatalf("job[%d].run is nil; non-null field must be populated", i)
		}
		if job.Run.ID != runID.String() || job.Run.Name != "run" {
			t.Errorf("job[%d].run = %+v, want the fixture run", i, job.Run)
		}
	}
	if got[1].TimeColumn == nil || *got[1].TimeColumn != "ts" ||
		got[1].ChunkID == nil || *got[1].ChunkID != chunkID.String() ||
		got[1].SessionID == nil || *got[1].SessionID != sessionID.String() {
		t.Errorf("ingesting job fields lost: %+v", got[1])
	}
	if got[2].Error == nil || *got[2].Error != errMsg ||
		got[2].ChannelCount == nil || *got[2].ChannelCount != 3 {
		t.Errorf("failed job fields lost: %+v", got[2])
	}
	if got[3].DeduplicatedRows == nil || *got[3].DeduplicatedRows != 2 {
		t.Errorf("complete job deduplicatedRows = %v, want 2", got[3].DeduplicatedRows)
	}
	if got[0].DeduplicatedRows != nil {
		t.Errorf("received job deduplicatedRows = %v, want nil (no dedup path)", *got[0].DeduplicatedRows)
	}

	unknown, err := r.Query().IngestJobs(testContext(), uuid.New().String())
	if err == nil || err.Error() != "run not found" {
		t.Errorf("unknown run = (%v, %v), want 'run not found'", unknown, err)
	}
}

func TestIngestJobUnknownIsNull(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	job, err := r.Query().IngestJob(testContext(), uuid.New().String())
	if err != nil || job != nil {
		t.Errorf("IngestJob(unknown) = (%v, %v), want (nil, nil)", job, err)
	}
}

func TestIngestJobPopulatesRun(t *testing.T) {
	// A standalone job id (e.g. from a log line) must be able to name its
	// run: the schema promises IngestJob.run is non-null (S-1).
	channels := &fakeChannelStore{}
	ingest := &fakeIngestStore{}
	r := newTsTestResolver(channels, ingest, &fakeSeriesReader{})
	runID, _ := tsChannelFixture(r)
	job := store.IngestJob{
		ID: uuid.New(), RunID: runID, Filename: "a.parquet", SizeBytes: 100,
		Status:    store.IngestStatusComplete,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	}
	ingest.jobs = []store.IngestJob{job}

	got, err := r.Query().IngestJob(testContext(), job.ID.String())
	if err != nil {
		t.Fatalf("IngestJob: %v", err)
	}
	if got == nil {
		t.Fatal("IngestJob = nil, want the job")
	}
	if got.Run == nil || got.Run.ID != runID.String() || got.Run.Name != "run" {
		t.Errorf("job.run = %+v, want the fixture run", got.Run)
	}
}

func TestIngestJobMissingRunIsInternalError(t *testing.T) {
	// Jobs cascade-delete with their run, so a job whose run is gone is
	// data corruption — the resolver must fail loud, never return a job
	// with a nil non-null `run`.
	channels := &fakeChannelStore{}
	ingest := &fakeIngestStore{}
	r := newTsTestResolver(channels, ingest, &fakeSeriesReader{})
	ingest.jobs = []store.IngestJob{{
		ID: uuid.New(), RunID: uuid.New(), Filename: "orphan.parquet", SizeBytes: 1,
		Status:    store.IngestStatusComplete,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	}}

	got, err := r.Query().IngestJob(testContext(), ingest.jobs[0].ID.String())
	if err == nil || err.Error() != "internal server error" {
		t.Errorf("IngestJob(orphan) = (%v, %v), want internal error", got, err)
	}
	if got != nil {
		t.Errorf("IngestJob(orphan) = %+v, want nil", got)
	}
}

func TestOrphanedChildRunFailsLoud(t *testing.T) {
	// A child row whose run is gone is data corruption — the FK cascade
	// makes it impossible in a healthy DB (think: property set, then the
	// run deleted concurrently). The query stamping paths must fail loud
	// as an internal error rather than return a nil non-null `run`; the
	// property mutations read the run up front (their RBAC scope), so an
	// orphan surfaces there as the loud "run not found". (The ingestJob
	// orphan path: TestIngestJobMissingRunIsInternalError.)
	orphan := uuid.New()

	t.Run("series", func(t *testing.T) {
		channels := &fakeChannelStore{}
		reader := &fakeSeriesReader{}
		r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
		ch := store.TsChannel{
			ID: uuid.New(), RunID: orphan, Name: "thrust", SourceColumn: "thrust [lbf]",
			IcebergColumn: "thrust", CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
		}
		channels.byRun = map[uuid.UUID][]store.TsChannel{orphan: {ch}}
		reader.rows = [][]any{{ch.ID.String(), float64(time.Unix(0, 0).Unix()), 0.5, 1.0, 1.5}}
		from := time.Unix(0, 0).UTC()
		_, err := r.Query().Series(testContext(), model.SeriesInput{
			ChannelIds: []string{ch.ID.String()},
			From:       from.Format(time.RFC3339),
			To:         from.Add(time.Second).Format(time.RFC3339),
		})
		if err == nil || err.Error() != "internal server error" {
			t.Errorf("err = %v, want internal error", err)
		}
	})

	t.Run("runProperties", func(t *testing.T) {
		props := &fakeProps{}
		r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props) // orphan run NOT seeded
		if _, err := props.SetProperty(testContext(), orphan, "k", "v"); err != nil {
			t.Fatal(err)
		}
		_, err := r.Query().RunProperties(testContext(), orphan.String())
		if err == nil || err.Error() != "internal server error" {
			t.Errorf("err = %v, want internal error", err)
		}
	})

	t.Run("setRunProperty", func(t *testing.T) {
		props := &fakeProps{}
		r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
		_, err := r.Mutation().SetRunProperty(testContext(), model.NewRunProperty{
			RunID: orphan.String(), Name: "k", Value: "v",
		})
		// The RBAC pre-check reads the run before the write, so an orphan
		// surfaces as the loud user-facing "run not found" — the fake's
		// permissiveness never reaches the stamping path.
		if err == nil || err.Error() != "run not found" {
			t.Errorf("err = %v, want 'run not found'", err)
		}
	})

	t.Run("updateRunProperty", func(t *testing.T) {
		props := &fakeProps{}
		r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
		pr, err := props.SetProperty(testContext(), orphan, "k", "v")
		if err != nil {
			t.Fatal(err)
		}
		_, err = r.Mutation().UpdateRunProperty(testContext(), model.UpdateRunProperty{
			ID: pr.ID.String(), Value: "v2",
		})
		if err == nil || err.Error() != "run not found" {
			t.Errorf("err = %v, want 'run not found'", err)
		}
	})
}

func TestSeriesResolverHappyPath(t *testing.T) {
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	runID, ch := tsChannelFixture(r)

	// The channel's bucket-0 sample lands at the epoch anchor.
	reader.rows = [][]any{{ch.ID.String(), float64(time.Unix(0, 0).Unix()), 40.0, 42.0, 44.0}}

	from := time.Unix(0, 0).UTC()
	to := from.Add(10 * time.Second)
	got, err := r.Query().Series(testContext(), model.SeriesInput{
		ChannelIds: []string{ch.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         to.Format(time.RFC3339),
	})
	if err != nil {
		t.Fatalf("Series: %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("series = %d, want 1", len(got))
	}
	if got[0].Channel.ID != ch.ID.String() || got[0].Channel.Name != "thrust" {
		t.Errorf("series channel = %+v", got[0].Channel)
	}
	// The schema promises RunChannel.run is non-null (S-1): the series
	// path stamps it too.
	if got[0].Channel.Run == nil || got[0].Channel.Run.ID != runID.String() {
		t.Errorf("series channel.run = %+v, want the fixture run", got[0].Channel.Run)
	}
	// Design D6: the series path stamps the channel's stream too (the
	// schema promises it non-null), with its qualified identity.
	if got[0].Channel.Stream == nil || got[0].Channel.Stream.Label != "" {
		t.Errorf("series channel.stream = %+v, want the fixture's implicit stream", got[0].Channel.Stream)
	}
	if got[0].Channel.QualifiedName != "thrust" {
		t.Errorf("series channel.qualifiedName = %q, want the bare name", got[0].Channel.QualifiedName)
	}
	// 10s span, default buckets (1200) -> 8334 us width; the grid is 1200
	// dense points (ceil(10000000/8334)).
	if len(got[0].Timestamps) != 1200 || len(got[0].Values) != 1200 ||
		len(got[0].ValuesMin) != 1200 || len(got[0].ValuesMax) != 1200 {
		t.Fatalf("grid = %d/%d/%d/%d, want 1200/1200/1200/1200",
			len(got[0].Timestamps), len(got[0].Values), len(got[0].ValuesMin), len(got[0].ValuesMax))
	}
	if got[0].Values[0] == nil || *got[0].Values[0] != 42.0 {
		t.Errorf("value[0] = %v, want 42", got[0].Values[0])
	}
	if got[0].ValuesMin[0] == nil || *got[0].ValuesMin[0] != 40.0 {
		t.Errorf("valueMin[0] = %v, want 40", got[0].ValuesMin[0])
	}
	if got[0].ValuesMax[0] == nil || *got[0].ValuesMax[0] != 44.0 {
		t.Errorf("valueMax[0] = %v, want 44", got[0].ValuesMax[0])
	}
	if got[0].Values[1] != nil || got[0].ValuesMin[1] != nil || got[0].ValuesMax[1] != nil {
		t.Errorf("bucket 1 = %v/%v/%v, want nil gaps in all arrays",
			got[0].Values[1], got[0].ValuesMin[1], got[0].ValuesMax[1])
	}
}

func TestSeriesStampsRunOncePerDistinctRun(t *testing.T) {
	// The series path fetches each DISTINCT run once (the per-run cache),
	// not once per channel — and every channel carries its own run.
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	runs := r.RunStore.(*fakeRuns)

	runA, runB := uuid.New(), uuid.New()
	seedRun(r, runA, "run-a")
	seedRun(r, runB, "run-b")
	// Each run carries a stream: the series path stamps RunChannel.stream
	// (design D6), and a channel's stream must be in its run's list.
	ss := r.StreamStore.(*fakeStreamStore)
	streamA := store.Stream{ID: uuid.New(), RunID: runA, Label: "", ChannelCount: 2,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()}
	streamB := store.Stream{ID: uuid.New(), RunID: runB, Label: "", ChannelCount: 1,
		CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()}
	ss.byRun = map[uuid.UUID][]store.Stream{runA: {streamA}, runB: {streamB}}
	mk := func(runID, streamID uuid.UUID, name string) store.TsChannel {
		return store.TsChannel{
			ID: uuid.New(), RunID: runID, StreamID: streamID,
			Name: name, QualifiedName: name, SourceColumn: name,
			IcebergColumn: name, CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
		}
	}
	chA, chA2, chB := mk(runA, streamA.ID, "thrust"), mk(runA, streamA.ID, "ego"), mk(runB, streamB.ID, "pressure")
	channels.byRun = map[uuid.UUID][]store.TsChannel{runA: {chA, chA2}, runB: {chB}}
	channels.runNames = map[uuid.UUID]string{runA: "run-a", runB: "run-b"}
	epoch := float64(time.Unix(0, 0).Unix())
	reader.rows = [][]any{
		{chA.ID.String(), epoch, 0.5, 1.0, 1.5},
		{chA2.ID.String(), epoch, 1.5, 2.0, 2.5},
		{chB.ID.String(), epoch, 2.5, 3.0, 3.5},
	}
	from := time.Unix(0, 0).UTC()
	got, err := r.Query().Series(testContext(), model.SeriesInput{
		ChannelIds: []string{chA.ID.String(), chA2.ID.String(), chB.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         from.Add(10 * time.Second).Format(time.RFC3339),
	})
	if err != nil {
		t.Fatalf("Series: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("series = %d, want 3", len(got))
	}
	wantRun := map[string]uuid.UUID{
		chA.ID.String(): runA, chA2.ID.String(): runA, chB.ID.String(): runB,
	}
	for _, s := range got {
		want := wantRun[s.Channel.ID]
		if s.Channel.Run == nil || s.Channel.Run.ID != want.String() {
			t.Errorf("channel %q run = %+v, want %v", s.Channel.ID, s.Channel.Run, want)
		}
	}
	// One fetch per DISTINCT run — not per channel (the cache claim), for
	// both the run and the stream stamp maps.
	if runs.getCalls != 2 {
		t.Errorf("GetRun calls = %d, want 2 (one per distinct run)", runs.getCalls)
	}
	if ss.listCalls != 2 {
		t.Errorf("ListStreams calls = %d, want 2 (one per distinct run)", ss.listCalls)
	}
}

func TestSeriesMissingStreamFailsLoud(t *testing.T) {
	// A channel whose stream is missing is data corruption (the FK makes it
	// impossible in a healthy DB): the series path must fail loud rather than
	// serialize `stream: null` against `Stream!` (review CR-3-2 — the
	// runChannels twin is pinned by TestRunChannelsStreamFilter).
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	_, ch := tsChannelFixture(r)
	// Strip the stream: the channel now references a stream its run doesn't list.
	r.StreamStore.(*fakeStreamStore).byRun = nil

	epoch := float64(time.Unix(0, 0).Unix())
	reader.rows = [][]any{{ch.ID.String(), epoch, 0.5, 1.0, 1.5}}
	from := time.Unix(0, 0).UTC()
	_, err := r.Query().Series(testContext(), model.SeriesInput{
		ChannelIds: []string{ch.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         from.Add(10 * time.Second).Format(time.RFC3339),
	})
	if err == nil || err.Error() != "internal server error" {
		t.Errorf("series with a missing stream: err = %v, want internal error", err)
	}
}

func TestSeriesResolverPassesThroughInvalid(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	from := time.Unix(0, 0).UTC()

	_, err := r.Query().Series(testContext(), model.SeriesInput{
		ChannelIds: []string{uuid.New().String()},
		From:       from.Format(time.RFC3339),
		To:         from.Add(time.Hour).Format(time.RFC3339),
	})
	if err == nil || !strings.Contains(err.Error(), "channel not found") {
		t.Errorf("err = %v, want channel-not-found pass-through", err)
	}

	badRange := model.SeriesInput{
		ChannelIds: []string{uuid.New().String()},
		From:       "not-a-time",
		To:         from.Format(time.RFC3339),
	}
	if _, err := r.Query().Series(testContext(), badRange); err == nil ||
		!strings.Contains(err.Error(), "RFC3339") {
		t.Errorf("err = %v, want RFC3339 validation", err)
	}
}

func TestSeriesResolverClampsBuckets(t *testing.T) {
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	_, ch := tsChannelFixture(r)
	from := time.Unix(0, 0).UTC()
	to := from.Add(time.Hour)

	// Out-of-range bucket counts clamp to the documented 1..10000 bound
	// (clamp-not-reset) — the generated SQL carries the clamped width. The
	// 1h span is 3600000000 us: 1 bucket -> 3600000000 us wide; MaxBuckets
	// (10000) -> 360000 us (360 ms) wide.
	tests := []struct {
		name    string
		buckets int32
		want    string
	}{
		{"below range clamps to 1", -5, "* 1000000 / 3600000000) * 3600000000 / 1000000.0"},
		{"above range clamps to MaxBuckets", 50000, "* 1000000 / 360000) * 360000 / 1000000.0"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			buckets := tt.buckets
			_, err := r.Query().Series(testContext(), model.SeriesInput{
				ChannelIds: []string{ch.ID.String()},
				From:       from.Format(time.RFC3339),
				To:         to.Format(time.RFC3339),
				Buckets:    &buckets,
			})
			if err != nil {
				t.Fatalf("Series: %v", err)
			}
			if !strings.Contains(reader.sql, tt.want) {
				t.Errorf("buckets=%d: SQL does not carry the clamped width %q:\n%s",
					tt.buckets, tt.want, reader.sql)
			}
		})
	}
}

func TestSeriesResolverUnconfigured(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{}) // Plot nil
	_, err := r.Query().Series(testContext(), model.SeriesInput{})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Errorf("err = %v, want not-configured error", err)
	}
}

// ---- plot snapshot resolver tests ----

func TestCreatePlotSnapshotHappyPath(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)
	snaps := r.SnapshotStore.(*fakeSnapshotStore)

	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.Add(time.Hour)
	got, err := r.Mutation().CreatePlotSnapshot(testContext(), model.PlotSnapshotInput{
		ChannelIds: []string{ch.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         to.Format(time.RFC3339),
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}
	// Buckets default to the series constant when not supplied (D10).
	if snaps.lastCreate.Buckets != series.DefaultBuckets {
		t.Errorf("stored buckets = %d, want default %d", snaps.lastCreate.Buckets, series.DefaultBuckets)
	}
	if !snaps.lastCreate.RangeFrom.Equal(from) || !snaps.lastCreate.RangeTo.Equal(to) {
		t.Errorf("stored range = [%v, %v], want [%v, %v]",
			snaps.lastCreate.RangeFrom, snaps.lastCreate.RangeTo, from, to)
	}
	// The frozen rows carry the resolved run name (joined at resolve time).
	if len(snaps.lastCreate.Channels) != 1 {
		t.Fatalf("frozen channels = %+v, want 1", snaps.lastCreate.Channels)
	}
	if snaps.lastCreate.Channels[0].ID != ch.ID || snaps.lastCreate.Channels[0].RunName != "run" {
		t.Errorf("frozen channel = %+v, want the fixture with its run name", snaps.lastCreate.Channels[0])
	}

	// The returned model carries the same definition.
	if got.Code == "" {
		t.Error("snapshot has no code")
	}
	if got.Buckets != series.DefaultBuckets {
		t.Errorf("model buckets = %d, want %d", got.Buckets, series.DefaultBuckets)
	}
	if len(got.Channels) != 1 || got.Channels[0].ID != ch.ID.String() || got.Channels[0].RunName != "run" {
		t.Errorf("model channels = %+v", got.Channels)
	}
	parsedFrom, err := time.Parse(time.RFC3339, got.From)
	if err != nil || !parsedFrom.Equal(from) {
		t.Errorf("from = %q, want %v", got.From, from)
	}
	parsedTo, err := time.Parse(time.RFC3339, got.To)
	if err != nil || !parsedTo.Equal(to) {
		t.Errorf("to = %q, want %v", got.To, to)
	}
	if _, err := time.Parse(time.RFC3339, got.CreatedAt); err != nil {
		t.Errorf("createdAt %q not RFC3339: %v", got.CreatedAt, err)
	}
}

func TestCreatePlotSnapshotBucketsClamp(t *testing.T) {
	tests := []struct {
		name    string
		buckets *int32
		want    int
	}{
		{"default when nil", nil, series.DefaultBuckets},
		{"clamp below minimum", int32Ptr(0), 1},
		{"clamp above maximum", int32Ptr(50000), series.MaxBuckets},
		{"pass-through", int32Ptr(500), 500},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
			_, ch := tsChannelFixture(r)
			snaps := r.SnapshotStore.(*fakeSnapshotStore)
			from := time.Unix(0, 0).UTC()

			_, err := r.Mutation().CreatePlotSnapshot(testContext(), model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()},
				From:       from.Format(time.RFC3339),
				To:         from.Add(time.Hour).Format(time.RFC3339),
				Buckets:    tt.buckets,
			})
			if err != nil {
				t.Fatalf("CreatePlotSnapshot: %v", err)
			}
			if snaps.lastCreate.Buckets != tt.want {
				t.Errorf("stored buckets = %d, want %d", snaps.lastCreate.Buckets, tt.want)
			}
		})
	}
}

// TestCreatePlotSnapshotZoomWindow covers the zoom refinement (design D7,
// 2026-12-06): from/to stay the QUERIED range while the visible window
// rides along as zoomFrom/zoomTo — and an unzoomed capture stores no window
// at all (both fields nil, absent on the wire).
func TestCreatePlotSnapshotZoomWindow(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)
	snaps := r.SnapshotStore.(*fakeSnapshotStore)
	from := time.Unix(0, 0).UTC()
	to := from.Add(time.Hour)
	quarter := from.Add(15 * time.Minute)
	half := from.Add(30 * time.Minute)

	// Zoomed capture: the queried range survives as from/to; the visible
	// window rides alongside.
	got, err := r.Mutation().CreatePlotSnapshot(testContext(), model.PlotSnapshotInput{
		ChannelIds: []string{ch.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         to.Format(time.RFC3339),
		ZoomFrom:   strPtr(quarter.Format(time.RFC3339)),
		ZoomTo:     strPtr(half.Format(time.RFC3339)),
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}
	if snaps.lastCreate.ZoomFrom == nil || !snaps.lastCreate.ZoomFrom.Equal(quarter) {
		t.Errorf("stored zoomFrom = %v, want %v", snaps.lastCreate.ZoomFrom, quarter)
	}
	if snaps.lastCreate.ZoomTo == nil || !snaps.lastCreate.ZoomTo.Equal(half) {
		t.Errorf("stored zoomTo = %v, want %v", snaps.lastCreate.ZoomTo, half)
	}
	if !snaps.lastCreate.RangeFrom.Equal(from) || !snaps.lastCreate.RangeTo.Equal(to) {
		t.Errorf("stored range = [%v, %v], want the QUERIED range [%v, %v]",
			snaps.lastCreate.RangeFrom, snaps.lastCreate.RangeTo, from, to)
	}
	// The model echoes the replay boundaries at millisecond precision
	// (snapshotTimeLayout) — compare instants, not renderings (the
	// HappyPath idiom).
	if got.ZoomFrom == nil {
		t.Errorf("model zoomFrom = nil, want %v", quarter)
	} else if parsed, err := time.Parse(time.RFC3339, *got.ZoomFrom); err != nil || !parsed.Equal(quarter) {
		t.Errorf("model zoomFrom = %q, want %v", *got.ZoomFrom, quarter)
	}
	if got.ZoomTo == nil {
		t.Errorf("model zoomTo = nil, want %v", half)
	} else if parsed, err := time.Parse(time.RFC3339, *got.ZoomTo); err != nil || !parsed.Equal(half) {
		t.Errorf("model zoomTo = %q, want %v", *got.ZoomTo, half)
	}
	parsedFrom, err := time.Parse(time.RFC3339, got.From)
	if err != nil || !parsedFrom.Equal(from) {
		t.Errorf("model from = %q, want %v", got.From, from)
	}
	parsedTo, err := time.Parse(time.RFC3339, got.To)
	if err != nil || !parsedTo.Equal(to) {
		t.Errorf("model to = %q, want %v", got.To, to)
	}

	// Unzoomed capture: both fields absent (nil — the wire's null).
	plain, err := r.Mutation().CreatePlotSnapshot(testContext(), model.PlotSnapshotInput{
		ChannelIds: []string{ch.ID.String()},
		From:       from.Format(time.RFC3339),
		To:         to.Format(time.RFC3339),
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot (unzoomed): %v", err)
	}
	if snaps.lastCreate.ZoomFrom != nil || snaps.lastCreate.ZoomTo != nil {
		t.Errorf("unzoomed capture stored a zoom window: (%v, %v)",
			snaps.lastCreate.ZoomFrom, snaps.lastCreate.ZoomTo)
	}
	if plain.ZoomFrom != nil || plain.ZoomTo != nil {
		t.Errorf("unzoomed model carries zoom fields: (%v, %v)", plain.ZoomFrom, plain.ZoomTo)
	}
}

func TestCreatePlotSnapshotValidation(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)
	snaps := r.SnapshotStore.(*fakeSnapshotStore)
	from := time.Unix(0, 0).UTC()
	fromStr := from.Format(time.RFC3339)
	toStr := from.Add(time.Hour).Format(time.RFC3339)

	overCap := make([]string, series.MaxChannels+1)
	for i := range overCap {
		overCap[i] = uuid.New().String()
	}

	tests := []struct {
		name    string
		input   model.PlotSnapshotInput
		wantErr string
	}{
		{
			name:    "empty ids",
			input:   model.PlotSnapshotInput{From: fromStr, To: toStr},
			wantErr: "must not be empty",
		},
		{
			name:    "over the channel cap",
			input:   model.PlotSnapshotInput{ChannelIds: overCap, From: fromStr, To: toStr},
			wantErr: "at most 20",
		},
		{
			name:    "from after to",
			input:   model.PlotSnapshotInput{ChannelIds: []string{ch.ID.String()}, From: toStr, To: fromStr},
			wantErr: "from must be before to",
		},
		{
			name:    "from equals to",
			input:   model.PlotSnapshotInput{ChannelIds: []string{ch.ID.String()}, From: fromStr, To: fromStr},
			wantErr: "from must be before to",
		},
		{
			name:    "invalid from",
			input:   model.PlotSnapshotInput{ChannelIds: []string{ch.ID.String()}, From: "not-a-time", To: toStr},
			wantErr: "RFC3339",
		},
		{
			name:    "invalid channel id",
			input:   model.PlotSnapshotInput{ChannelIds: []string{"banana"}, From: fromStr, To: toStr},
			wantErr: "must be a UUID",
		},
		{
			name: "zoomFrom without zoomTo",
			input: model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()}, From: fromStr, To: toStr,
				ZoomFrom: strPtr("2026-01-01T00:10:00Z"),
			},
			wantErr: "set together",
		},
		{
			name: "zoomTo without zoomFrom",
			input: model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()}, From: fromStr, To: toStr,
				ZoomTo: strPtr("2026-01-01T00:10:00Z"),
			},
			wantErr: "set together",
		},
		{
			name: "zoom order reversed",
			input: model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()}, From: fromStr, To: toStr,
				ZoomFrom: strPtr("2026-01-01T00:40:00Z"), ZoomTo: strPtr("2026-01-01T00:20:00Z"),
			},
			wantErr: "zoomFrom must be before zoomTo",
		},
		{
			name: "zoom window outside the queried range",
			input: model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()}, From: fromStr, To: toStr,
				ZoomFrom: strPtr("2025-12-31T23:50:00Z"), ZoomTo: strPtr("2026-01-01T00:20:00Z"),
			},
			wantErr: "within the queried range",
		},
		{
			name: "invalid zoom timestamp",
			input: model.PlotSnapshotInput{
				ChannelIds: []string{ch.ID.String()}, From: fromStr, To: toStr,
				ZoomFrom: strPtr("not-a-time"), ZoomTo: strPtr("2026-01-01T00:20:00Z"),
			},
			wantErr: "RFC3339",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := r.Mutation().CreatePlotSnapshot(testContext(), tt.input)
			if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
				t.Errorf("err = %v, want an error containing %q", err, tt.wantErr)
			}
		})
	}
	// Nothing is stored on any validation failure.
	if len(snaps.snapshots) != 0 {
		t.Errorf("validation failures stored %d snapshots, want 0", len(snaps.snapshots))
	}
}

func TestCreatePlotSnapshotNamesUnknownChannels(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	_, ch := tsChannelFixture(r)
	snaps := r.SnapshotStore.(*fakeSnapshotStore)
	missingA, missingB := uuid.New(), uuid.New()
	from := time.Unix(0, 0).UTC()

	_, err := r.Mutation().CreatePlotSnapshot(testContext(), model.PlotSnapshotInput{
		ChannelIds: []string{ch.ID.String(), missingA.String(), missingB.String()},
		From:       from.Format(time.RFC3339),
		To:         from.Add(time.Hour).Format(time.RFC3339),
	})
	if err == nil || !strings.Contains(err.Error(), "channel not found") {
		t.Fatalf("err = %v, want channel-not-found error", err)
	}
	// Every missing id is named (the series query's rejection style), and
	// the known channel is not.
	for _, id := range []uuid.UUID{missingA, missingB} {
		if !strings.Contains(err.Error(), id.String()) {
			t.Errorf("error %q does not name missing id %v", err, id)
		}
	}
	if strings.Contains(err.Error(), ch.ID.String()) {
		t.Errorf("error %q names the known channel %v", err, ch.ID)
	}
	if len(snaps.snapshots) != 0 {
		t.Error("snapshot stored despite unknown channels")
	}
}

func TestPlotSnapshotUnknownIsNull(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	got, err := r.Query().PlotSnapshot(testContext(), "nosuchcode")
	if err != nil || got != nil {
		t.Errorf("PlotSnapshot(unknown) = (%v, %v), want (nil, nil)", got, err)
	}
}

func TestRunChannelStatsResolverError(t *testing.T) {
	// A failing query engine surfaces as the generic internal error on the
	// stats fields (the detail is logged, not leaked to the client).
	reader := &fakeSeriesReader{err: errors.New("trino down")}
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, reader)
	runID, ch := tsChannelFixture(r)

	// A time range so Ensure gets past the keyability guard to the reader.
	tsMin := time.Unix(1750000000, 0).UTC()
	tsMax := tsMin.Add(time.Second)
	cs := r.ChannelStore.(*fakeChannelStore)
	stored := cs.byRun[runID][0]
	stored.TsMin = &tsMin
	stored.TsMax = &tsMax
	cs.byRun[runID][0] = stored

	obj := &model.RunChannel{ID: ch.ID.String()}
	rc := r.RunChannel()
	if _, err := rc.SampleRateHz(testContext(), obj); err == nil || err.Error() != "internal server error" {
		t.Errorf("SampleRateHz err = %v, want the generic internal error", err)
	}
	if _, err := rc.DeltaMeanNs(testContext(), obj); err == nil {
		t.Error("DeltaMeanNs err = nil, want the failing reader's error")
	}
	if _, err := rc.DeltaStddevNs(testContext(), obj); err == nil {
		t.Error("DeltaStddevNs err = nil, want the failing reader's error")
	}
	if _, err := rc.QuantizationStep(testContext(), obj); err == nil {
		t.Error("QuantizationStep err = nil, want the failing reader's error")
	}
}

// ---- RBAC enforcement (auth design: "Roles") ----

// fakeRoles is the RoleStore seam's test double for the enforcement pins:
// ResolveRole and IsInstanceAdmin return canned answers (and record the
// resolution target); the rest are inert — the enforcement paths never
// reach them.
type fakeRoles struct {
	role    store.Role
	isAdmin bool
	err     error

	calls       int
	gotSystemID *uuid.UUID
	gotGroupID  *uuid.UUID
}

func (f *fakeRoles) ResolveRole(_ context.Context, _ string, systemID, groupID *uuid.UUID) (store.Role, error) {
	f.calls++
	f.gotSystemID, f.gotGroupID = systemID, groupID
	return f.role, f.err
}

func (f *fakeRoles) IsInstanceAdmin(_ context.Context, _ string) (bool, error) {
	return f.isAdmin, nil
}

func (f *fakeRoles) SetRole(context.Context, string, store.RoleScopeType, *uuid.UUID, store.Role) error {
	return nil
}

func (f *fakeRoles) ClearRole(context.Context, string, store.RoleScopeType, *uuid.UUID) error {
	return nil
}

func (f *fakeRoles) ListSubjectRoles(context.Context, string) ([]store.RoleRow, error) {
	return nil, nil
}

func (f *fakeRoles) ListAuthUsers(context.Context) ([]store.AuthUser, error) {
	return []store.AuthUser{{Subject: "alice", Email: "alice@example.com", Name: "Alice"}}, nil
}

func (f *fakeRoles) RoleStates(context.Context, string) ([]store.RoleState, error) {
	return nil, nil
}

func subjectCtx(subject string) context.Context {
	return auth.WithSubject(context.Background(), subject)
}

func rolePtr(r model.Role) *model.Role { return &r }

func TestCreateRunEnforcesEditorRole(t *testing.T) {
	sysID := uuid.New()
	grpID := uuid.New()
	systems := &fakeSystems{systems: []store.System{{ID: sysID, Name: "pad", GroupID: &grpID}}}
	runs := &fakeRuns{}
	roles := &fakeRoles{role: store.RoleViewer}
	r := &Resolver{SystemStore: systems, RunStore: runs, RoleStore: roles}

	_, err := r.Mutation().CreateRun(subjectCtx("alice"), model.NewRun{
		Name:     "static fire #1",
		SystemID: strPtr(sysID.String()),
	})
	if err == nil || !strings.Contains(err.Error(), `creating a run requires the editor role on system "pad"`) {
		t.Fatalf("err = %v, want the editor-role reason naming the system", err)
	}
	// The resolution targets the run's system and its group — the walk's
	// starting point.
	if roles.gotSystemID == nil || *roles.gotSystemID != sysID {
		t.Errorf("resolution system = %v, want %v", roles.gotSystemID, sysID)
	}
	if roles.gotGroupID == nil || *roles.gotGroupID != grpID {
		t.Errorf("resolution group = %v, want %v", roles.gotGroupID, grpID)
	}

	roles.role = store.RoleEditor
	if _, err := r.Mutation().CreateRun(subjectCtx("alice"), model.NewRun{
		Name:     "static fire #2",
		SystemID: strPtr(sysID.String()),
	}); err != nil {
		t.Fatalf("CreateRun as editor: %v", err)
	}
}

func TestDeleteRunEnforcesAdminRole(t *testing.T) {
	runs := &fakeRuns{}
	run, err := runs.CreateRun(testContext(), "hot fire #7", nil)
	if err != nil {
		t.Fatal(err)
	}
	roles := &fakeRoles{role: store.RoleEditor}
	r := &Resolver{RunStore: runs, RoleStore: roles}

	_, err = r.Mutation().DeleteRun(subjectCtx("alice"), run.ID.String())
	if err == nil || !strings.Contains(err.Error(), "deleting a run requires the admin role instance-wide") {
		t.Fatalf("err = %v, want the admin-role reason", err)
	}
	roles.role = store.RoleAdmin
	if ok, err := r.Mutation().DeleteRun(subjectCtx("alice"), run.ID.String()); err != nil || !ok {
		t.Fatalf("DeleteRun as admin = (%v, %v), want (true, nil)", ok, err)
	}
}

func TestTagManagementIsAuthorOrAdmin(t *testing.T) {
	// The REQ-ann.manage amendment (auth design: "Roles"): the author may
	// always manage their own tag; admins manage tags on the tag's run's
	// system; nobody else.
	runs := &fakeRuns{}
	run, err := runs.CreateRun(testContext(), "tag run", nil)
	if err != nil {
		t.Fatal(err)
	}
	ann := &fakeAnnotationStore{}
	roles := &fakeRoles{role: store.RoleEditor}
	r := &Resolver{
		RunStore:        runs,
		ChannelStore:    &fakeChannelStore{byRun: map[uuid.UUID][]store.TsChannel{}},
		AnnotationStore: ann,
		RoleStore:       roles,
	}
	alice := subjectCtx("alice")

	created, err := r.Mutation().CreateAnnotation(alice, model.AnnotationInput{
		RunID: run.ID.String(),
		Start: "2026-01-01T00:00:00Z",
		Name:  "boot",
	})
	if err != nil {
		t.Fatalf("CreateAnnotation as editor: %v", err)
	}

	// A viewer who is not the author is refused — the reason names both
	// paths (author, or admin on the run's system).
	roles.role = store.RoleViewer
	_, err = r.Mutation().UpdateAnnotation(subjectCtx("bob"), created.ID, strPtr("nope"), nil)
	if err == nil || !strings.Contains(err.Error(), "managing this tag requires being its author or the admin role instance-wide") {
		t.Fatalf("UpdateAnnotation as non-author viewer = %v, want the author-or-admin reason", err)
	}
	_, err = r.Mutation().DeleteAnnotation(subjectCtx("bob"), created.ID)
	if err == nil || !strings.Contains(err.Error(), "author or the admin role") {
		t.Fatalf("DeleteAnnotation as non-author viewer = %v, want the author-or-admin reason", err)
	}

	// The author manages their own tag — role-independent.
	if _, err := r.Mutation().UpdateAnnotation(alice, created.ID, strPtr("renamed"), nil); err != nil {
		t.Fatalf("UpdateAnnotation as author: %v", err)
	}

	// An admin on the run's system manages anyone's tag.
	roles.role = store.RoleAdmin
	if _, err := r.Mutation().DeleteAnnotation(subjectCtx("carol"), created.ID); err != nil {
		t.Fatalf("DeleteAnnotation as admin: %v", err)
	}
}

func TestWriteTargetsBootstrapExemption(t *testing.T) {
	// The bootstrap subject skips resolution entirely — a RoleStore that
	// would error is never consulted (granting it a role row instead
	// would collide with the first-admin seeding).
	roles := &fakeRoles{err: errors.New("must not be consulted")}
	r := &Resolver{SystemStore: &fakeSystems{}, RunStore: &fakeRuns{}, RoleStore: roles}
	if _, err := r.Mutation().CreateRun(subjectCtx(auth.BootstrapSubject), model.NewRun{Name: "x"}); err != nil {
		t.Fatalf("CreateRun as bootstrap: %v", err)
	}
	if roles.calls != 0 {
		t.Errorf("ResolveRole consulted %d times for the exempt subject", roles.calls)
	}
}

func TestRoleManagementRequiresInstanceAdmin(t *testing.T) {
	sysID := uuid.New()
	systems := &fakeSystems{systems: []store.System{{ID: sysID, Name: "pad"}}}
	roles := &fakeRoles{}
	r := &Resolver{
		SystemStore: systems,
		GroupStore:  &fakeGroups{},
		RunStore:    &fakeRuns{},
		RoleStore:   roles,
	}
	alice := subjectCtx("alice")

	_, err := r.Mutation().SetRole(alice, "alice", model.RoleScopeSystem, strPtr(sysID.String()), rolePtr(model.RoleEditor))
	if err == nil || !strings.Contains(err.Error(), "managing roles requires the instance admin role") {
		t.Fatalf("SetRole err = %v, want the instance-admin reason", err)
	}
	_, err = r.Query().Users(alice)
	if err == nil || !strings.Contains(err.Error(), "listing users requires the instance admin role") {
		t.Fatalf("Users err = %v, want the instance-admin reason", err)
	}
	_, err = r.Query().Roles(alice, "alice")
	if err == nil || !strings.Contains(err.Error(), "reading roles requires the instance admin role") {
		t.Fatalf("Roles err = %v, want the instance-admin reason", err)
	}

	roles.isAdmin = true
	// The scope must exist (the loud-reference convention).
	_, err = r.Mutation().SetRole(alice, "alice", model.RoleScopeSystem, strPtr(uuid.New().String()), rolePtr(model.RoleEditor))
	if err == nil || !strings.Contains(err.Error(), "system not found") {
		t.Fatalf("SetRole(unknown system) err = %v, want 'system not found'", err)
	}
	_, err = r.Mutation().SetRole(alice, "nobody", model.RoleScopeSystem, strPtr(sysID.String()), rolePtr(model.RoleEditor))
	if err == nil || !strings.Contains(err.Error(), "user not found") {
		t.Fatalf("SetRole(unknown user) err = %v, want 'user not found'", err)
	}
	if ok, err := r.Mutation().SetRole(alice, "alice", model.RoleScopeSystem, strPtr(sysID.String()), rolePtr(model.RoleEditor)); err != nil || !ok {
		t.Fatalf("SetRole = (%v, %v), want (true, nil)", ok, err)
	}
	// Clearing is idempotent — a null role removes the row.
	if ok, err := r.Mutation().SetRole(alice, "alice", model.RoleScopeSystem, strPtr(sysID.String()), nil); err != nil || !ok {
		t.Fatalf("SetRole(clear) = (%v, %v), want (true, nil)", ok, err)
	}
	if _, err := r.Query().Roles(alice, "nobody"); err == nil || !strings.Contains(err.Error(), "user not found") {
		t.Fatalf("Roles(unknown) err = %v, want 'user not found'", err)
	}
	users, err := r.Query().Users(alice)
	if err != nil || len(users) != 1 || users[0].Subject != "alice" {
		t.Fatalf("Users = %v, %v, want the one signed-in user", users, err)
	}
}

func TestMeReportsThePosture(t *testing.T) {
	roles := &fakeRoles{isAdmin: true}
	r := &Resolver{RoleStore: roles}
	me, err := r.Query().Me(subjectCtx("alice"))
	if err != nil || !me.IsAdmin {
		t.Fatalf("Me = (%v, %v), want isAdmin true", me, err)
	}
	roles.isAdmin = false
	me, err = r.Query().Me(subjectCtx("alice"))
	if err != nil || me.IsAdmin {
		t.Fatalf("Me = (%v, %v), want isAdmin false", me, err)
	}
	// The bootstrap subject holds the instance admin's posture (exempt by
	// construction).
	me, err = r.Query().Me(subjectCtx(auth.BootstrapSubject))
	if err != nil || !me.IsAdmin {
		t.Fatalf("Me(bootstrap) = (%v, %v), want isAdmin true", me, err)
	}
}

// ---- Per-user state (auth design: "Per-user state") ----

// fakeAuthState is the state-bundle seam's test double: one canned
// bundle, and PutAuthState records what was written.
type fakeAuthState struct {
	state store.AuthState
	err   error

	got      store.AuthState
	gotCalls int
}

func (f *fakeAuthState) GetAuthState(context.Context, string) (store.AuthState, error) {
	return f.state, f.err
}

func (f *fakeAuthState) PutAuthState(_ context.Context, _ string, st store.AuthState) error {
	f.gotCalls++
	f.got = st
	f.state = st
	return f.err
}

func TestStateReadsTheEmptyBundle(t *testing.T) {
	r := &Resolver{AuthStateStore: &fakeAuthState{}}
	st, err := r.Query().State(subjectCtx("alice"))
	if err != nil {
		t.Fatalf("State: %v", err)
	}
	if len(st.Favorites) != 0 || len(st.Views) != 0 || len(st.HiddenPresets) != 0 {
		t.Errorf("State = %+v, want the empty bundle", st)
	}
	// The schema's lists are non-null: never-written reads as empty, not
	// null.
	if st.Favorites == nil || st.Views == nil || st.HiddenPresets == nil {
		t.Error("State lists = nil, want empty (non-null contract)")
	}
}

func TestPutStateReplacesTheBundle(t *testing.T) {
	seed := &fakeAuthState{state: store.AuthState{
		Favorites:     []string{"old"},
		Views:         []store.AuthStateView{{Name: "old view", Params: "q=old"}},
		HiddenPresets: []string{"old preset"},
	}}
	r := &Resolver{AuthStateStore: seed}
	st, err := r.Mutation().PutState(subjectCtx("alice"), model.StateInput{
		Favorites:     []string{"s1", "s2"},
		Views:         []*model.SavedViewInput{{Name: "my view", Params: "q=HITL"}},
		HiddenPresets: []string{"Vehicle V42"},
	})
	if err != nil {
		t.Fatalf("PutState: %v", err)
	}
	if len(st.Favorites) != 2 || len(st.Views) != 1 || len(st.HiddenPresets) != 1 {
		t.Fatalf("PutState answer = %+v, want the written bundle", st)
	}
	if st.Views[0].Name != "my view" || st.Views[0].Params != "q=HITL" {
		t.Errorf("view = %+v, want the written view", st.Views[0])
	}
	// The whole bundle replaced — the old rows are gone, not merged.
	if seed.gotCalls != 1 {
		t.Fatalf("PutAuthState called %d times, want 1", seed.gotCalls)
	}
	if len(seed.got.Favorites) != 2 || len(seed.got.Views) != 1 || len(seed.got.HiddenPresets) != 1 {
		t.Errorf("stored bundle = %+v, want the replacement only", seed.got)
	}
	// The read reflects what was written.
	after, err := r.Query().State(subjectCtx("alice"))
	if err != nil {
		t.Fatalf("State after put: %v", err)
	}
	if !reflect.DeepEqual(after.Favorites, st.Favorites) {
		t.Errorf("State favorites = %v, want %v", after.Favorites, st.Favorites)
	}
}
