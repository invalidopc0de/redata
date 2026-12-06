package graph

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/series"
	"github.com/invalidopc0de/redata-server/internal/store"
)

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

type fakeRuns struct {
	// props, when set, emulates the real store's invariants: runs come back
	// fully loaded with their properties, and deleting a run cascades.
	props               *fakeProps
	runs                []store.Run
	err                 error
	gotLimit, gotOffset int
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

func (f *fakeRuns) ListRuns(_ context.Context, limit, offset int) ([]store.Run, error) {
	f.gotLimit, f.gotOffset = limit, offset
	if f.err != nil {
		return nil, f.err
	}
	if offset > len(f.runs) {
		offset = len(f.runs)
	}
	end := offset + limit
	if end > len(f.runs) {
		end = len(f.runs)
	}
	runs := make([]store.Run, 0, end-offset)
	for _, run := range f.runs[offset:end] {
		runs = append(runs, f.withProps(run))
	}
	return runs, nil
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
	_, err := r.Mutation().CreateSystem(context.Background(), model.NewSystem{Name: "   "})
	if err == nil || !strings.Contains(err.Error(), "must not be empty") {
		t.Fatalf("err = %v, want empty-name error", err)
	}
}

func TestCreateSystemDuplicate(t *testing.T) {
	fake := &fakeSystems{err: store.ErrAlreadyExists}
	r := newTestResolver(fake, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().CreateSystem(context.Background(), model.NewSystem{Name: "dup"})
	if err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("err = %v, want already-exists error", err)
	}
}

func TestCreateRunHappyPath(t *testing.T) {
	sysID := uuid.New()
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})

	run, err := r.Mutation().CreateRun(context.Background(), model.NewRun{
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
	_, err := r.Mutation().CreateRun(context.Background(), model.NewRun{
		Name:     "orphan",
		SystemID: strPtr(uuid.New().String()),
	})
	if err == nil || err.Error() != "system not found" {
		t.Fatalf("err = %v, want 'system not found'", err)
	}
}

func TestCreateRunInvalidSystemID(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().CreateRun(context.Background(), model.NewRun{
		Name:     "bad",
		SystemID: strPtr("not-a-uuid"),
	})
	if err == nil || !strings.Contains(err.Error(), "must be a UUID") {
		t.Fatalf("err = %v, want UUID validation error", err)
	}
}

func TestRunQueryMissingIsNull(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	run, err := r.Query().Run(context.Background(), uuid.New().String())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if run != nil {
		t.Errorf("run = %+v, want nil for unknown id", run)
	}
}

func TestRunQueryInvalidID(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Query().Run(context.Background(), "nope")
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
			if _, err := r.Query().Runs(context.Background(), tt.limit, tt.offset); err != nil {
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
	runs, err := r.Query().Runs(context.Background(), nil, nil)
	if err != nil {
		t.Fatalf("Runs: %v", err)
	}
	if runs == nil {
		t.Fatal("runs is nil; non-null list must serialize as []")
	}
}

func TestUpdateRunNotFound(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	_, err := r.Mutation().UpdateRun(context.Background(), model.UpdateRun{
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

	created, err := runs.CreateRun(context.Background(), "gone soon", nil)
	if err != nil {
		t.Fatal(err)
	}
	ok, err := r.Mutation().DeleteRun(context.Background(), created.ID.String())
	if err != nil || !ok {
		t.Fatalf("DeleteRun = (%v, %v), want (true, nil)", ok, err)
	}
	_, err = r.Mutation().DeleteRun(context.Background(), created.ID.String())
	if err == nil || err.Error() != "run not found" {
		t.Fatalf("second DeleteRun err = %v, want 'run not found'", err)
	}
}

func TestSetRunProperty(t *testing.T) {
	props := &fakeProps{}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	runID := uuid.New()

	property, err := r.Mutation().SetRunProperty(context.Background(), model.NewRunProperty{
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
}

func TestSetRunPropertyUnknownRun(t *testing.T) {
	props := &fakeProps{err: store.ErrNotFound}
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, props)
	_, err := r.Mutation().SetRunProperty(context.Background(), model.NewRunProperty{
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
	_, err := r.Mutation().UpdateRunProperty(context.Background(), model.UpdateRunProperty{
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

	pr, err := props.SetProperty(context.Background(), runID, "k", "v")
	if err != nil {
		t.Fatal(err)
	}
	ok, err := r.Mutation().DeleteRunProperty(context.Background(), pr.ID.String())
	if err != nil || !ok {
		t.Fatalf("DeleteRunProperty = (%v, %v), want (true, nil)", ok, err)
	}
	_, err = r.Mutation().DeleteRunProperty(context.Background(), pr.ID.String())
	if err == nil || err.Error() != "property not found" {
		t.Fatalf("second delete err = %v, want 'property not found'", err)
	}
}

func TestRunPropertiesEmptyForUnknownRun(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	props, err := r.Query().RunProperties(context.Background(), uuid.New().String())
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
	_, err := r.Query().Systems(context.Background())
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

func (f *fakeChannelStore) ListTsChannels(_ context.Context, runID uuid.UUID) ([]store.TsChannel, error) {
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

// fakeSeriesReader feeds the real series.Service canned rows.
type fakeSeriesReader struct {
	rows [][]any
	sql  string
}

func (f *fakeSeriesReader) QueryRows(_ context.Context, query string) ([][]any, error) {
	f.sql = query
	return f.rows, nil
}

func newTsTestResolver(channels *fakeChannelStore, ingest *fakeIngestStore, reader *fakeSeriesReader) *Resolver {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	r.ChannelStore = channels
	r.IngestStore = ingest
	r.Plot = series.NewService(channels, reader, series.Config{Catalog: "iceberg", Namespace: "telemetry"})
	return r
}

// tsChannelFixture registers a run and a channel under it, and returns both
// ids plus the channel. The run is seeded into the resolver's run store so
// the run-existence check in RunChannels/IngestJobs passes.
func tsChannelFixture(r *Resolver) (uuid.UUID, store.TsChannel) {
	runID := uuid.New()
	r.RunStore.(*fakeRuns).runs = append(r.RunStore.(*fakeRuns).runs, store.Run{
		ID: runID, Name: "run", CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC(),
	})
	unit := "lbf"
	ch := store.TsChannel{
		ID:            uuid.New(),
		RunID:         runID,
		Name:          "thrust",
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

	got, err := r.Query().RunChannels(context.Background(), runID.String())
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

	unknown, err := r.Query().RunChannels(context.Background(), uuid.New().String())
	if err == nil || err.Error() != "run not found" {
		t.Errorf("unknown run = (%v, %v), want 'run not found'", unknown, err)
	}
	if _, err := r.Query().RunChannels(context.Background(), "nope"); err == nil ||
		!strings.Contains(err.Error(), "must be a UUID") {
		t.Errorf("bad id err = %v, want UUID validation", err)
	}
}

func TestIngestJobsMapsEveryStatus(t *testing.T) {
	channels := &fakeChannelStore{}

	count := 3
	errMsg := "trino exploded"
	chunkID := uuid.New()
	sessionID := uuid.New()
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
			CreatedAt: time.Unix(0, 0).UTC(), UpdatedAt: time.Unix(0, 0).UTC()},
	}

	got, err := r.Query().IngestJobs(context.Background(), runID.String())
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

	unknown, err := r.Query().IngestJobs(context.Background(), uuid.New().String())
	if err == nil || err.Error() != "run not found" {
		t.Errorf("unknown run = (%v, %v), want 'run not found'", unknown, err)
	}
}

func TestIngestJobUnknownIsNull(t *testing.T) {
	r := newTsTestResolver(&fakeChannelStore{}, &fakeIngestStore{}, &fakeSeriesReader{})
	job, err := r.Query().IngestJob(context.Background(), uuid.New().String())
	if err != nil || job != nil {
		t.Errorf("IngestJob(unknown) = (%v, %v), want (nil, nil)", job, err)
	}
}

func TestSeriesResolverHappyPath(t *testing.T) {
	channels := &fakeChannelStore{}
	reader := &fakeSeriesReader{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, reader)
	_, ch := tsChannelFixture(r)

	// The channel's bucket-0 sample lands at the epoch anchor.
	reader.rows = [][]any{{ch.ID.String(), float64(time.Unix(0, 0).Unix()), 42.0}}

	from := time.Unix(0, 0).UTC()
	to := from.Add(10 * time.Second)
	got, err := r.Query().Series(context.Background(), model.SeriesInput{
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
	// 10s span, default buckets -> width 1; the grid is 10 dense points.
	if len(got[0].Timestamps) != 10 || len(got[0].Values) != 10 {
		t.Fatalf("grid = %d/%d, want 10/10", len(got[0].Timestamps), len(got[0].Values))
	}
	if got[0].Values[0] == nil || *got[0].Values[0] != 42.0 {
		t.Errorf("value[0] = %v, want 42", got[0].Values[0])
	}
	if got[0].Values[1] != nil {
		t.Errorf("value[1] = %v, want nil gap", got[0].Values[1])
	}
}

func TestSeriesResolverPassesThroughInvalid(t *testing.T) {
	channels := &fakeChannelStore{}
	r := newTsTestResolver(channels, &fakeIngestStore{}, &fakeSeriesReader{})
	from := time.Unix(0, 0).UTC()

	_, err := r.Query().Series(context.Background(), model.SeriesInput{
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
	if _, err := r.Query().Series(context.Background(), badRange); err == nil ||
		!strings.Contains(err.Error(), "RFC3339") {
		t.Errorf("err = %v, want RFC3339 validation", err)
	}
}

func TestSeriesResolverUnconfigured(t *testing.T) {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{}) // Plot nil
	_, err := r.Query().Series(context.Background(), model.SeriesInput{})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Errorf("err = %v, want not-configured error", err)
	}
}
