package ingest

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/store"
)

// ---- fakes (the pipeline's three seams) ----

// fakeJobs is a mutex-guarded in-memory JobStore (workers run concurrently).
type fakeJobs struct {
	mu       sync.Mutex
	jobs     map[uuid.UUID]store.IngestJob
	updates  []store.IngestJobUpdate
	channels []store.TsChannelUpsert
	// catalog is the run's channel metadata as UpsertTsChannel has recorded
	// it (keyed by run+qualified name); ListTsChannels serves it to the
	// pipeline's pre-load collision check.
	catalog []store.TsChannel
	// streams keys a resolved stream by "runID/label" (design D2's
	// resolve-or-create); the value's ID is what UpsertTsChannel receives.
	streams map[string]store.Stream
}

func newFakeJobs(jobs ...store.IngestJob) *fakeJobs {
	f := &fakeJobs{jobs: map[uuid.UUID]store.IngestJob{}, streams: map[string]store.Stream{}}
	for _, j := range jobs {
		f.jobs[j.ID] = j
	}
	return f
}

func (f *fakeJobs) GetIngestJob(_ context.Context, id uuid.UUID) (store.IngestJob, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	j, ok := f.jobs[id]
	if !ok {
		return store.IngestJob{}, store.ErrNotFound
	}
	return j, nil
}

func (f *fakeJobs) UpdateIngestJobStatus(_ context.Context, id uuid.UUID, up store.IngestJobUpdate) (store.IngestJob, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	j := f.jobs[id]
	j.Status = up.Status
	// Applied verbatim, like the real store (timeseries.go: error = $3 —
	// a nil error clears any previous one).
	j.Error = up.Error
	if up.ChannelCount != nil {
		j.ChannelCount = up.ChannelCount
	}
	if up.TimeColumn != nil {
		j.TimeColumn = up.TimeColumn
	}
	if up.DeduplicatedRows != nil {
		j.DeduplicatedRows = up.DeduplicatedRows
	}
	f.jobs[id] = j
	f.updates = append(f.updates, up)
	return j, nil
}

func (f *fakeJobs) UpsertTsChannel(_ context.Context, in store.TsChannelUpsert) (store.TsChannel, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.channels = append(f.channels, in)
	ch := store.TsChannel{
		ID:            uuid.New(),
		RunID:         in.RunID,
		StreamID:      in.StreamID,
		Name:          in.Name,
		QualifiedName: in.QualifiedName,
		Unit:          in.Unit,
		SourceColumn:  in.SourceColumn,
		IcebergColumn: in.IcebergColumn,
		RowCount:      in.RowCount,
		TsMin:         in.TsMin,
		TsMax:         in.TsMax,
	}
	// Maintain the catalog for ListTsChannels (upsert on run+qualified name,
	// keeping the existing id like the real store).
	for i, c := range f.catalog {
		if c.RunID == in.RunID && c.QualifiedName == in.QualifiedName {
			ch.ID = c.ID
			f.catalog[i] = ch
			return ch, nil
		}
	}
	f.catalog = append(f.catalog, ch)
	return ch, nil
}

func (f *fakeJobs) ListTsChannels(_ context.Context, runID uuid.UUID) ([]store.TsChannel, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []store.TsChannel
	for _, c := range f.catalog {
		if c.RunID == runID {
			out = append(out, c)
		}
	}
	return out, nil
}

func (f *fakeJobs) ResolveStream(_ context.Context, runID uuid.UUID, label string) (store.Stream, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := runID.String() + "/" + label
	if s, ok := f.streams[key]; ok {
		return s, nil
	}
	s := store.Stream{ID: uuid.New(), RunID: runID, Label: label}
	f.streams[key] = s
	return s, nil
}

func (f *fakeJobs) status(id uuid.UUID) store.IngestJobStatus {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.jobs[id].Status
}

func (f *fakeJobs) lastError(id uuid.UUID) *string {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := len(f.updates) - 1; i >= 0; i-- {
		if f.updates[i].Status == store.IngestStatusFailed {
			return f.updates[i].Error
		}
	}
	return nil
}

type fakeFiles struct {
	schema FileSchema
	err    error
	keys   []string
}

func (f *fakeFiles) DiscoverFile(_ context.Context, bucket, key, override string) (FileSchema, error) {
	f.keys = append(f.keys, bucket+"/"+key+"|"+override)
	return f.schema, f.err
}

func (f *fakeFiles) StagingBucket() string { return "test-staging" }

type fakeSQL struct {
	mu       sync.Mutex
	executed []string
	queried  []string
	tables   map[string]map[string]string
	failAt   int // fail this 1-based Exec number; 0 = never
	panicAt  int // panic on this 1-based Exec number; 0 = never
	execs    int
	// query, when set, answers QueryRows (tests steer the pre-checks by
	// inspecting the query text); nil answers no rows.
	count int64 // what ExecCount reports as rows written
	query func(query string) ([][]any, error)
	// gate, when non-nil, holds load statements (INSERT/MERGE) until a
	// token is available — tests use it to keep jobs mid-load and observe
	// scheduling (design D14).
	gate chan struct{}
}

// isLoadStatement reports whether a statement moves data — the statements
// the fake's gate holds.
func isLoadStatement(query string) bool {
	return strings.HasPrefix(query, "INSERT INTO") || strings.HasPrefix(query, "MERGE INTO")
}

func (f *fakeSQL) Exec(_ context.Context, query string) error {
	f.mu.Lock()
	f.execs++
	if f.panicAt > 0 && f.execs == f.panicAt {
		f.mu.Unlock()
		panic("fakeSQL exploded")
	}
	if f.failAt > 0 && f.execs == f.failAt {
		f.mu.Unlock()
		return errors.New("trino exploded")
	}
	f.executed = append(f.executed, query)
	gate := f.gate
	f.mu.Unlock()
	// Hold the load mid-statement (never under the lock: tests read the
	// fake while jobs are gated).
	if gate != nil && isLoadStatement(query) {
		<-gate
	}
	return nil
}

func (f *fakeSQL) ExecCount(_ context.Context, query string) (int64, error) {
	f.mu.Lock()
	f.execs++
	if f.panicAt > 0 && f.execs == f.panicAt {
		f.mu.Unlock()
		panic("fakeSQL exploded")
	}
	if f.failAt > 0 && f.execs == f.failAt {
		f.mu.Unlock()
		return 0, errors.New("trino exploded")
	}
	f.executed = append(f.executed, query)
	gate := f.gate
	f.mu.Unlock()
	if gate != nil && isLoadStatement(query) {
		<-gate
	}
	return f.count, nil
}

func (f *fakeSQL) QueryRows(_ context.Context, query string) ([][]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.queried = append(f.queried, query)
	if f.query == nil {
		// Realistic empty answers: count(*) always yields one row
		// (zero violations); the duplicate-groups query yields no rows.
		if strings.Contains(query, "GROUP BY") {
			return nil, nil
		}
		return [][]any{{int64(0)}}, nil
	}
	return f.query(query)
}

// loadCount reports how many load statements the fake has issued.
func (f *fakeSQL) loadCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, q := range f.executed {
		if isLoadStatement(q) {
			n++
		}
	}
	return n
}

func (f *fakeSQL) TableColumns(_ context.Context, catalog, schema, table string) (map[string]string, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	cols, ok := f.tables[catalog+"."+schema+"."+table]
	return cols, ok, nil
}

func (f *fakeSQL) joined() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.executed, "\n")
}

func (f *fakeSQL) queriedJoined() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.queried, "\n")
}

// ---- helpers ----

var testTrinoCfg = TrinoConfig{Catalog: "iceberg", Namespace: "telemetry", StagingCatalog: "staging"}

func wideSchema() FileSchema {
	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tsMax := tsMin.Add(2 * time.Second)
	return FileSchema{
		TimeColumn: "timestamp",
		RowCount:   3,
		TsMin:      &tsMin,
		TsMax:      &tsMax,
		Channels: []ChannelSpec{
			{SourceColumn: "thrust [lbf]", Name: "thrust", Unit: "lbf", IcebergColumn: "thrust", SQLType: "double"},
			{SourceColumn: "ego", Name: "ego", IcebergColumn: "ego", SQLType: "double"},
			{SourceColumn: "pressure", Name: "pressure", IcebergColumn: "pressure", SQLType: "bigint"},
		},
	}
}

func hex(id uuid.UUID) string { return strings.ReplaceAll(id.String(), "-", "") }

// reservedSchema is wideSchema with the reserved dedup columns discovered
// (design D11): the load path carries msg_id/stream_id through.
func reservedSchema() FileSchema {
	s := wideSchema()
	s.HasMsgID = true
	s.HasStreamID = true
	return s
}

// ---- tests ----

func TestRunJobHappyPath(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob: %v", err)
	}

	if len(files.keys) != 1 || files.keys[0] != "test-staging/uploads/"+jobID.String()+"/data.parquet|" {
		t.Errorf("DiscoverFile called with %v", files.keys)
	}

	if len(jobs.channels) != 3 {
		t.Fatalf("channels upserted = %d, want 3", len(jobs.channels))
	}
	if jobs.channels[0].Name != "thrust" || jobs.channels[0].Unit == nil || *jobs.channels[0].Unit != "lbf" {
		t.Errorf("thrust upsert = %+v", jobs.channels[0])
	}
	if jobs.channels[0].RowCount == nil || *jobs.channels[0].RowCount != 3 {
		t.Errorf("row_count = %v, want 3", jobs.channels[0].RowCount)
	}
	if jobs.channels[1].Unit != nil {
		t.Errorf("ego unit = %v, want nil", *jobs.channels[1].Unit)
	}
	// The DDL's type is recorded at registration, not discarded
	// (channel-types Option 2): the catalog holds the fact Iceberg
	// already carries.
	if jobs.channels[0].ValueType != "double" || jobs.channels[2].ValueType != "bigint" {
		t.Errorf("value types = [%s %s], want [double bigint]",
			jobs.channels[0].ValueType, jobs.channels[2].ValueType)
	}

	runTable := "iceberg.telemetry.run_" + hex(runID)
	stagingTable := "staging.ingest.job_" + hex(jobID)
	wantSQL := []string{
		"CREATE SCHEMA IF NOT EXISTS iceberg.telemetry",
		"CREATE SCHEMA IF NOT EXISTS staging.ingest",
		"CREATE TABLE " + runTable + " (ts timestamp(6), thrust double, ego double, pressure bigint)",
		`CREATE TABLE ` + stagingTable + ` ("timestamp" timestamp(6), "thrust [lbf]" double, "ego" double, "pressure" bigint) WITH (external_location = 's3a://test-staging/uploads/` + jobID.String() + `/')`,
		`INSERT INTO ` + runTable + ` (ts, thrust, ego, pressure) SELECT "timestamp", "thrust [lbf]", "ego", "pressure" FROM ` + stagingTable,
		"DROP TABLE IF EXISTS " + stagingTable,
	}
	joined := sql.joined()
	for _, want := range wantSQL {
		if !strings.Contains(joined, want) {
			t.Errorf("executed SQL missing:\n  %q\ngot:\n%s", want, joined)
		}
	}

	if n := len(sql.queried); n != 0 {
		t.Errorf("plain path ran %d pre-check queries:\n%s", n, sql.queriedJoined())
	}

	// The resolved time column was recorded on the job.
	found := false
	jobs.mu.Lock()
	for _, up := range jobs.updates {
		if up.TimeColumn != nil && *up.TimeColumn == "timestamp" {
			found = true
		}
	}
	jobs.mu.Unlock()
	if !found {
		t.Error("resolved time column not recorded on the job")
	}

	// The plain path never dedups: no count on the job (D15).
	jobs.mu.Lock()
	done := jobs.jobs[jobID]
	jobs.mu.Unlock()
	if done.DeduplicatedRows != nil {
		t.Errorf("plain-path job DeduplicatedRows = %v, want nil", *done.DeduplicatedRows)
	}
}

func TestRunJobExistingTableWithWidenedTimestampPasses(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()}
	sql := &fakeSQL{tables: map[string]map[string]string{
		"iceberg.telemetry.run_" + hex(runID): {
			"ts":     "timestamp(6)", // Iceberg widened our declared timestamp(3)
			"thrust": "double", "ego": "double", "pressure": "bigint",
		},
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob with widened ts: %v", err)
	}
	if strings.Contains(sql.joined(), "CREATE TABLE iceberg.telemetry.run_") {
		t.Error("re-created an existing run table")
	}
	if !strings.Contains(sql.joined(), "INSERT INTO iceberg.telemetry.run_") {
		t.Error("expected INSERT into the existing table")
	}
}

// TestRunJobWithReservedColumns covers the DDL plumbing for msg_id-carrying
// files (design D11/D16): new run tables include the reserved varchar
// columns, staging declares them verbatim, and the load maps them through
// the MERGE dedup path (design D12; statement shape asserted in
// TestRunJobMergeDedupPath).
func TestRunJobWithReservedColumns(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob with reserved columns: %v", err)
	}

	runTable := "iceberg.telemetry.run_" + hex(runID)
	stagingTable := "staging.ingest.job_" + hex(jobID)
	wantSQL := []string{
		"CREATE TABLE " + runTable + " (ts timestamp(6), msg_id varchar, stream_id varchar, thrust double, ego double, pressure bigint)",
		`CREATE TABLE ` + stagingTable + ` ("timestamp" timestamp(6), "msg_id" varchar, "stream_id" varchar, "thrust [lbf]" double, "ego" double, "pressure" bigint) WITH (external_location = 's3a://test-staging/uploads/` + jobID.String() + `/')`,
		// The load is the MERGE dedup path (design D12); the exact
		// statement shape is asserted in TestRunJobMergeDedupPath.
		`MERGE INTO ` + runTable + ` t USING ` + stagingTable + ` s ON t.msg_id = s."msg_id" AND t.stream_id = s."stream_id"`,
	}
	joined := sql.joined()
	for _, want := range wantSQL {
		if !strings.Contains(joined, want) {
			t.Errorf("executed SQL missing:\n  %q\ngot:\n%s", want, joined)
		}
	}

	// Reserved columns are not channels: exactly the three value channels
	// are registered.
	if len(jobs.channels) != 3 {
		t.Errorf("channels upserted = %d, want 3 (reserved columns excluded)", len(jobs.channels))
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
}

// TestRunJobAdoptsReservedColumns covers D16: a pre-existing run table
// without the reserved columns adopts them via ALTER TABLE ADD COLUMN on the
// first msg_id-carrying ingest (spike-verified on Trino 484).
func TestRunJobAdoptsReservedColumns(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{tables: map[string]map[string]string{
		"iceberg.telemetry.run_" + hex(runID): {
			"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
		},
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob adopting reserved columns: %v", err)
	}

	runTable := "iceberg.telemetry.run_" + hex(runID)
	joined := sql.joined()
	for _, want := range []string{
		"ALTER TABLE " + runTable + " ADD COLUMN msg_id varchar",
		"ALTER TABLE " + runTable + " ADD COLUMN stream_id varchar",
		"MERGE INTO " + runTable + " t USING",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("executed SQL missing:\n  %q\ngot:\n%s", want, joined)
		}
	}
	if strings.Contains(joined, "CREATE TABLE "+runTable+" (") {
		t.Error("re-created an existing run table instead of adopting columns")
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
	// Adoption never mutates the caller's table view in place (the fake's
	// static map is the caller's view).
	sql.mu.Lock()
	after := sql.tables["iceberg.telemetry.run_"+hex(runID)]
	_, gotMsg := after["msg_id"]
	sql.mu.Unlock()
	if gotMsg {
		t.Error("adoption mutated the caller's table map in place")
	}
}

// TestRunJobPartialAdoption: the table carries msg_id but not stream_id —
// only the missing column is adopted; the existing one is left untouched.
func TestRunJobPartialAdoption(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{tables: map[string]map[string]string{
		"iceberg.telemetry.run_" + hex(runID): {
			"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
			"msg_id": "varchar", // already adopted by an earlier ingest
		},
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob with partial adoption: %v", err)
	}

	joined := sql.joined()
	if strings.Contains(joined, "ADD COLUMN msg_id") {
		t.Errorf("re-adopted msg_id the table already has:\n%s", joined)
	}
	if !strings.Contains(joined, "ALTER TABLE iceberg.telemetry.run_"+hex(runID)+" ADD COLUMN stream_id varchar") {
		t.Errorf("missing adoption of stream_id:\n%s", joined)
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
}

// TestRunJobAdoptionFailure pins the wrapped error when an ALTER fails during
// additive evolution; the retry-adopts-only-the-remainder property is the
// same per-column check TestRunJobPartialAdoption pins.
func TestRunJobAdoptionFailure(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	// Exec order: 1 = CREATE SCHEMA iceberg.telemetry, 2 = CREATE SCHEMA
	// staging.ingest, 3 = CREATE TABLE staging, 4 = the first ALTER (msg_id)
	// — fail there. (Staging precedes evolution now: the run table's columns
	// are the channels' qualified names, which need the file's stream label.)
	sql := &fakeSQL{
		tables: map[string]map[string]string{
			"iceberg.telemetry.run_" + hex(runID): {
				"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
			},
		},
		failAt: 4,
	}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	err := svc.runJob(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), `adding column "msg_id"`) {
		t.Fatalf("err = %v, want the wrapped evolution failure", err)
	}
	if strings.Contains(sql.joined(), "MERGE INTO") {
		t.Errorf("MERGE ran despite the evolution failure:\n%s", sql.joined())
	}
}

// TestRunJobReservedColumnTypeMismatch: a run table carrying msg_id as a
// non-varchar column is a loud schema mismatch — adoption only fills in
// missing columns, it never retypes existing ones.
func TestRunJobReservedColumnTypeMismatch(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{tables: map[string]map[string]string{
		"iceberg.telemetry.run_" + hex(runID): {
			"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
			"msg_id": "integer", "stream_id": "varchar",
		},
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	err := svc.runJob(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), "schema mismatch") ||
		!strings.Contains(err.Error(), `"msg_id"`) || !strings.Contains(err.Error(), "integer") {
		t.Fatalf("err = %v, want a loud type-mismatch rejection", err)
	}
	if strings.Contains(sql.joined(), "ALTER TABLE") {
		t.Errorf("unexpected ALTER against a mis-typed reserved column:\n%s", sql.joined())
	}
}

// TestRunJobReservedColumnsAbsentFromFile is the other adoption direction:
// a run table that already carries the reserved columns accepts a file
// without them — a plain INSERT, no ALTER, and the new rows' msg_id stays
// NULL (design D11: plain uploads keep ingesting into a dedup table).
func TestRunJobReservedColumnsAbsentFromFile(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()} // no reserved columns
	sql := &fakeSQL{tables: map[string]map[string]string{
		"iceberg.telemetry.run_" + hex(runID): {
			"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
			"msg_id": "varchar", "stream_id": "varchar",
		},
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob against a dedup table with a plain file: %v", err)
	}

	joined := sql.joined()
	if strings.Contains(joined, "ALTER TABLE") {
		t.Errorf("unexpected ALTER issued:\n%s", joined)
	}
	if strings.Contains(joined, "msg_id") {
		t.Errorf("plain INSERT should not mention the reserved columns:\n%s", joined)
	}
	if !strings.Contains(joined, "INSERT INTO iceberg.telemetry.run_"+hex(runID)+" (ts, thrust, ego, pressure)") {
		t.Errorf("executed SQL missing the plain INSERT:\n%s", joined)
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
}

// TestRunJobSteadyStateDedupTable is the common production path after the
// first adoption: the table already carries both reserved columns and the
// file carries them too — no ALTER, the MERGE loads straight through. This
// is what every redundant upload after the first one does.
func TestRunJobSteadyStateDedupTable(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{
		count: 2, // 3 staged rows, 1 pair already present
		tables: map[string]map[string]string{
			"iceberg.telemetry.run_" + hex(runID): {
				"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint",
				"msg_id": "varchar", "stream_id": "varchar",
			},
		},
	}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob against a steady-state dedup table: %v", err)
	}

	joined := sql.joined()
	if strings.Contains(joined, "ALTER TABLE") {
		t.Errorf("unexpected ALTER on a table that already has the reserved columns:\n%s", joined)
	}
	if !strings.Contains(joined, "MERGE INTO iceberg.telemetry.run_"+hex(runID)) {
		t.Errorf("expected the MERGE dedup load:\n%s", joined)
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
}

// TestRunJobMergeDedupPath covers the D12 load path: a msg_id-carrying
// file loads with a MERGE on the (stream_id, msg_id) pair — behind the
// pre-checks — and never with the plain INSERT. The spike-verified shape:
// explicit column list (a bare INSERT * is rejected by the Trino parser).
func TestRunJobMergeDedupPath(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{count: 2} // 3 staged rows, 1 pair already present
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	if err := svc.runJob(context.Background(), job); err != nil {
		t.Fatalf("runJob with MERGE dedup: %v", err)
	}

	runTable := "iceberg.telemetry.run_" + hex(runID)
	stagingTable := "staging.ingest.job_" + hex(jobID)
	wantSQL := []string{
		`MERGE INTO ` + runTable + ` t USING ` + stagingTable + ` s ` +
			`ON t.msg_id = s."msg_id" AND t.stream_id = s."stream_id" ` +
			`WHEN NOT MATCHED THEN INSERT (ts, msg_id, stream_id, thrust, ego, pressure) ` +
			`VALUES (s."timestamp", s."msg_id", s."stream_id", s."thrust [lbf]", s."ego", s."pressure")`,
	}
	joined := sql.joined()
	for _, want := range wantSQL {
		if !strings.Contains(joined, want) {
			t.Errorf("executed SQL missing:\n  %q\ngot:\n%s", want, joined)
		}
	}
	if strings.Contains(joined, "INSERT INTO "+runTable) {
		t.Errorf("msg_id file took the plain-INSERT path:\n%s", joined)
	}
	// Both pre-checks ran against the staging table before the MERGE.
	queried := sql.queriedJoined()
	for _, want := range []string{
		`SELECT count(*) FROM ` + stagingTable + ` WHERE "msg_id" IS NOT NULL AND "stream_id" IS NULL`,
		`GROUP BY "stream_id", "msg_id" HAVING count(*) > 1`,
	} {
		if !strings.Contains(queried, want) {
			t.Errorf("pre-check query missing:\n  %q\ngot:\n%s", want, queried)
		}
	}
	if jobs.status(jobID) != store.IngestStatusComplete {
		t.Errorf("job status = %q, want complete", jobs.status(jobID))
	}
	// D15: the completed job carries the dedup count (3 staged - 2
	// inserted, per the fake's ExecCount).
	jobs.mu.Lock()
	done := jobs.jobs[jobID]
	jobs.mu.Unlock()
	if done.DeduplicatedRows == nil || *done.DeduplicatedRows != 1 {
		t.Errorf("DeduplicatedRows = %v, want 1 (3 staged - 2 inserted)", done.DeduplicatedRows)
	}
}

// TestRunJobPrecheckContractViolation covers D13's second pre-check: rows
// with msg_id but no stream_id have no dedup key, so the job fails loud
// with the violation count instead of loading.
func TestRunJobPrecheckContractViolation(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{query: func(q string) ([][]any, error) {
		// The duplicate-pair check (HAVING) must not run — the contract
		// violation fails the job first. The contract check is the count(*)
		// query; the stream-label read is a GROUP BY without count(*), and
		// yields no rows here (the file resolves to the implicit stream).
		if strings.Contains(q, "HAVING") {
			t.Error("duplicate-pair check ran despite the contract violation")
		}
		if strings.Contains(q, "count(*)") {
			return [][]any{{int64(3)}}, nil // 3 contract violations
		}
		return nil, nil
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	err := svc.runJob(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), "3 row(s)") ||
		!strings.Contains(err.Error(), "msg_id") || !strings.Contains(err.Error(), "stream_id") {
		t.Fatalf("err = %v, want a loud contract-violation failure naming the counts", err)
	}
	if strings.Contains(sql.joined(), "MERGE INTO") {
		t.Errorf("MERGE ran despite the pre-check failure:\n%s", sql.joined())
	}
	if jobs.status(jobID) == store.IngestStatusComplete {
		t.Error("job completed despite the pre-check failure")
	}
}

// TestRunJobPrecheckDuplicatePairs covers D13's first pre-check: MERGE
// evaluates against the start snapshot, so two rows sharing one new pair
// inside a single chunk would both insert — the job fails loud naming the
// duplicate keys verbatim instead.
func TestRunJobPrecheckDuplicatePairs(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: reservedSchema()}
	sql := &fakeSQL{query: func(q string) ([][]any, error) {
		switch {
		case strings.Contains(q, "HAVING"):
			// The duplicate-pair check.
			return [][]any{
				{"fc1.imu_data", "7", int64(2)},
				{"fc2.gps", "1", int64(5)},
			}, nil
		case strings.Contains(q, "GROUP BY"):
			// The stream-label read: no rows → implicit stream.
			return nil, nil
		default:
			// The contract check: no violations.
			return [][]any{{int64(0)}}, nil
		}
	}}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	err := svc.runJob(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), `("fc1.imu_data", "7") x2`) ||
		!strings.Contains(err.Error(), `("fc2.gps", "1") x5`) {
		t.Fatalf("err = %v, want the duplicate keys named verbatim", err)
	}
	if strings.Contains(sql.joined(), "MERGE INTO") {
		t.Errorf("MERGE ran despite the pre-check failure:\n%s", sql.joined())
	}
}

// TestRunJobAdditiveEvolution pins design D4's relaxed schema rule: the run
// table grows to hold the file's channels (a column the table lacks is
// ALTERed in), type drift still fails loud, and columns other streams have
// already added are left alone — the relaxation that lets disjoint streams
// share one run.
func TestRunJobAdditiveEvolution(t *testing.T) {
	base := map[string]string{"ts": "timestamp(6)", "thrust": "double", "ego": "double", "pressure": "bigint"}
	// withOverrides copies base and applies the overrides; an empty value
	// deletes the key.
	withOverrides := func(overrides map[string]string) map[string]string {
		m := make(map[string]string, len(base)+len(overrides))
		for k, v := range base {
			m[k] = v
		}
		for k, v := range overrides {
			if v == "" {
				delete(m, k)
			} else {
				m[k] = v
			}
		}
		return m
	}
	newJob := func(t *testing.T) (store.IngestJob, *fakeJobs, *fakeSQL) {
		t.Helper()
		runID, jobID := uuid.New(), uuid.New()
		job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
		jobs := newFakeJobs(job)
		sql := &fakeSQL{tables: map[string]map[string]string{}}
		return job, jobs, sql
	}

	// A type drift is still a loud failure — evolution is additive, never a
	// retype.
	t.Run("type mismatch fails loud", func(t *testing.T) {
		job, jobs, sql := newJob(t)
		sql.tables["iceberg.telemetry.run_"+hex(job.RunID)] = withOverrides(map[string]string{"pressure": "integer"})
		svc := NewService(jobs, &fakeFiles{schema: wideSchema()}, sql, testTrinoCfg, 1)

		err := svc.runJob(context.Background(), job)
		if err == nil || !strings.Contains(err.Error(), "schema mismatch") ||
			!strings.Contains(err.Error(), `column "pressure" is integer`) {
			t.Errorf("err = %v, want a loud type-mismatch rejection", err)
		}
	})

	// A channel the table lacks is added — the file's schema grows the run
	// table — and the job completes.
	t.Run("missing column is added", func(t *testing.T) {
		job, jobs, sql := newJob(t)
		sql.tables["iceberg.telemetry.run_"+hex(job.RunID)] = withOverrides(map[string]string{"pressure": ""})
		svc := NewService(jobs, &fakeFiles{schema: wideSchema()}, sql, testTrinoCfg, 1)

		if err := svc.runJob(context.Background(), job); err != nil {
			t.Fatalf("runJob = %v, want success (the column is added)", err)
		}
		if !strings.Contains(sql.joined(), "ADD COLUMN pressure bigint") {
			t.Errorf("the missing column was not added:\n%s", sql.joined())
		}
		if jobs.status(job.ID) != store.IngestStatusComplete {
			t.Errorf("job status = %q, want complete", jobs.status(job.ID))
		}
	})

	// A column from another stream (in the table, not in this file) is
	// allowed — this file's rows simply carry null there.
	t.Run("extra column from another stream is allowed", func(t *testing.T) {
		job, jobs, sql := newJob(t)
		sql.tables["iceberg.telemetry.run_"+hex(job.RunID)] = withOverrides(map[string]string{"spam": "double"})
		svc := NewService(jobs, &fakeFiles{schema: wideSchema()}, sql, testTrinoCfg, 1)

		if err := svc.runJob(context.Background(), job); err != nil {
			t.Fatalf("runJob = %v, want success (other streams' columns are allowed)", err)
		}
		if jobs.status(job.ID) != store.IngestStatusComplete {
			t.Errorf("job status = %q, want complete", jobs.status(job.ID))
		}
	})
}

// TestQualifyChannels pins design D3's qualified-name derivation: the stream
// label prefixes each channel's qualified name, the Iceberg column is the
// sanitized qualified name, the implicit stream contributes no prefix, and
// the collision / prefix / reserved guards fail loud.
func TestQualifyChannels(t *testing.T) {
	t.Run("labeled stream qualifies each channel", func(t *testing.T) {
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "altitude [m]", Name: "altitude", Unit: "m", IcebergColumn: "altitude", SQLType: "double"},
		}}
		if err := qualifyChannels("fc1.gps1", schema); err != nil {
			t.Fatalf("qualifyChannels: %v", err)
		}
		ch := schema.Channels[0]
		if ch.QualifiedName != "fc1.gps1.altitude" {
			t.Errorf("QualifiedName = %q, want fc1.gps1.altitude", ch.QualifiedName)
		}
		if ch.IcebergColumn != "fc1_gps1_altitude" {
			t.Errorf("IcebergColumn = %q, want fc1_gps1_altitude", ch.IcebergColumn)
		}
	})

	t.Run("implicit stream contributes no prefix", func(t *testing.T) {
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "altitude", Name: "altitude", IcebergColumn: "altitude", SQLType: "double"},
		}}
		if err := qualifyChannels("", schema); err != nil {
			t.Fatalf("qualifyChannels: %v", err)
		}
		if schema.Channels[0].QualifiedName != "altitude" || schema.Channels[0].IcebergColumn != "altitude" {
			t.Errorf("implicit stream: %+v, want the bare name", schema.Channels[0])
		}
	})

	t.Run("dotted within-stream name nests in the qualified name", func(t *testing.T) {
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "position.altitude", Name: "position.altitude", IcebergColumn: "position_altitude", SQLType: "double"},
		}}
		if err := qualifyChannels("fc1.gps1", schema); err != nil {
			t.Fatalf("qualifyChannels: %v", err)
		}
		if schema.Channels[0].QualifiedName != "fc1.gps1.position.altitude" {
			t.Errorf("QualifiedName = %q, want fc1.gps1.position.altitude", schema.Channels[0].QualifiedName)
		}
		if schema.Channels[0].IcebergColumn != "fc1_gps1_position_altitude" {
			t.Errorf("IcebergColumn = %q, want fc1_gps1_position_altitude", schema.Channels[0].IcebergColumn)
		}
	})

	t.Run("sanitize collision fails loud", func(t *testing.T) {
		// "fc1.a.b" and "fc1.a_b" both sanitize to fc1_a_b.
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "a.b", Name: "a.b", SQLType: "double"},
			{SourceColumn: "a_b", Name: "a_b", SQLType: "double"},
		}}
		err := qualifyChannels("fc1", schema)
		if err == nil || !strings.Contains(err.Error(), "sanitize to the same identifier") {
			t.Errorf("err = %v, want a sanitize-collision rejection", err)
		}
	})

	t.Run("dotted prefix fails loud", func(t *testing.T) {
		// "altitude" is a dotted prefix of "altitude.foo": the tree would
		// need a node that is both a leaf channel and a group.
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "altitude", Name: "altitude", SQLType: "double"},
			{SourceColumn: "altitude.foo", Name: "altitude.foo", SQLType: "double"},
		}}
		err := qualifyChannels("fc1.gps1", schema)
		if err == nil || !strings.Contains(err.Error(), "dotted prefix") {
			t.Errorf("err = %v, want a dotted-prefix rejection", err)
		}
	})

	t.Run("a name sanitizing to the time column fails loud", func(t *testing.T) {
		// "ts" is the run table's fixed time column. A channel mapping onto
		// it fails here with the real reason, instead of confusingly later
		// (a schema-mismatch from table evolution, or a duplicate column in
		// the CREATE TABLE). SanitizeColumn lowercases, so "TS" collides too.
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: "TS", Name: "TS", SQLType: "double"},
		}}
		err := qualifyChannels("", schema)
		if err == nil || !strings.Contains(err.Error(), "time column") {
			t.Errorf("err = %v, want a time-column rejection", err)
		}
	})

	t.Run("an over-long qualified name fails loud", func(t *testing.T) {
		// The qualified name lands in a varchar(255) catalog column; the
		// stream label counts toward it, so the check runs on the qualified
		// name, not the bare channel name (252 + "fc1." = 256).
		schema := FileSchema{Channels: []ChannelSpec{
			{SourceColumn: strings.Repeat("n", 252), Name: strings.Repeat("n", 252), SQLType: "double"},
		}}
		err := qualifyChannels("fc1", schema)
		if err == nil || !strings.Contains(err.Error(), "255-character") {
			t.Errorf("err = %v, want a length-limit rejection", err)
		}
	})
}

// TestResolveStreamLabel pins design D2's stream-label resolution: the label
// is read from the staged rows, a plain file is the implicit stream, and
// mixed labels fail loud.
func TestResolveStreamLabel(t *testing.T) {
	resolve := func(t *testing.T, hasStreamID bool, query func(string) ([][]any, error)) (string, error) {
		t.Helper()
		sql := &fakeSQL{query: query}
		svc := NewService(newFakeJobs(), &fakeFiles{}, sql, testTrinoCfg, 1)
		return svc.resolveStreamLabel(context.Background(), "jobx", FileSchema{HasStreamID: hasStreamID})
	}

	t.Run("plain file is the implicit stream", func(t *testing.T) {
		label, err := resolve(t, false, nil)
		if err != nil || label != "" {
			t.Errorf("label = %q, err = %v; want '', nil", label, err)
		}
	})

	t.Run("a single distinct label is the stream", func(t *testing.T) {
		label, err := resolve(t, true, func(string) ([][]any, error) {
			return [][]any{{"fc1.gps1"}}, nil
		})
		if err != nil || label != "fc1.gps1" {
			t.Errorf("label = %q, err = %v; want fc1.gps1, nil", label, err)
		}
	})

	t.Run("the column present but all null is the implicit stream", func(t *testing.T) {
		label, err := resolve(t, true, func(string) ([][]any, error) { return nil, nil })
		if err != nil || label != "" {
			t.Errorf("label = %q, err = %v; want '', nil", label, err)
		}
	})

	t.Run("mixed labels fail loud", func(t *testing.T) {
		_, err := resolve(t, true, func(string) ([][]any, error) {
			return [][]any{{"fc1.gps1"}, {"fc2.gps"}}, nil
		})
		if err == nil || !strings.Contains(err.Error(), "multiple streams") {
			t.Errorf("err = %v, want a mixed-label rejection", err)
		}
	})

	t.Run("null rows are ignored; the one real label decides", func(t *testing.T) {
		// A file mixing null and "fc1" stream_id values resolves to "fc1":
		// the staged read filters nulls (WHERE stream_id IS NOT NULL), so a
		// null means "no label", not "a second stream" (design D2).
		label, err := resolve(t, true, func(q string) ([][]any, error) {
			if !strings.Contains(q, "IS NOT NULL") {
				t.Errorf("staged read does not filter null labels: %s", q)
			}
			return [][]any{{"fc1"}}, nil
		})
		if err != nil || label != "fc1" {
			t.Errorf("label = %q, err = %v; want fc1, nil", label, err)
		}
	})

	t.Run("an over-long label fails loud", func(t *testing.T) {
		// The catalog column is varchar(255); an over-long label would
		// otherwise fail the stream upsert with a raw "value too long"
		// error mid-job.
		long := strings.Repeat("x", 256)
		_, err := resolve(t, true, func(string) ([][]any, error) {
			return [][]any{{long}}, nil
		})
		if err == nil || !strings.Contains(err.Error(), "255-character limit") {
			t.Errorf("err = %v, want a length-limit rejection", err)
		}
	})
}

// TestPrecheckCatalogCollisions covers the pre-load catalog check (design D3,
// review CR-1-1/2/3): a file's channels are checked against the run's existing
// catalog before any row commits.
func TestPrecheckCatalogCollisions(t *testing.T) {
	ctx := context.Background()
	// newSvc builds a service over a fresh fake catalog seeded with one
	// channel: stream "fc1" owns "fc1.gps1.altitude" (Iceberg fc1_gps1_altitude).
	newSvc := func(t *testing.T) (*Service, *fakeJobs, uuid.UUID, uuid.UUID) {
		t.Helper()
		runID := uuid.New()
		jobs := newFakeJobs()
		svc := NewService(jobs, &fakeFiles{}, &fakeSQL{}, testTrinoCfg, 1)
		fc1, err := jobs.ResolveStream(ctx, runID, "fc1")
		if err != nil {
			t.Fatalf("ResolveStream(fc1): %v", err)
		}
		if _, err := jobs.UpsertTsChannel(ctx, store.TsChannelUpsert{
			RunID: runID, StreamID: fc1.ID, Name: "gps1.altitude",
			QualifiedName: "fc1.gps1.altitude", SourceColumn: "gps1.altitude",
			IcebergColumn: "fc1_gps1_altitude",
		}); err != nil {
			t.Fatalf("UpsertTsChannel: %v", err)
		}
		return svc, jobs, runID, fc1.ID
	}
	fileSchema := func(qualified, iceberg string) FileSchema {
		return FileSchema{Channels: []ChannelSpec{{
			Name: qualified, QualifiedName: qualified, IcebergColumn: iceberg, SQLType: "double",
		}}}
	}

	t.Run("cross-stream qualified-name collision is rejected", func(t *testing.T) {
		svc, jobs, runID, _ := newSvc(t)
		fc1gps1, _ := jobs.ResolveStream(ctx, runID, "fc1.gps1")
		err := svc.precheckCatalogCollisions(ctx, runID, fc1gps1.ID,
			fileSchema("fc1.gps1.altitude", "fc1_gps1_altitude"))
		if err == nil || !strings.Contains(err.Error(), "different stream") {
			t.Errorf("err = %v, want a cross-stream collision rejection", err)
		}
	})

	t.Run("a re-upload of the same channel is allowed", func(t *testing.T) {
		svc, _, runID, fc1ID := newSvc(t)
		err := svc.precheckCatalogCollisions(ctx, runID, fc1ID,
			fileSchema("fc1.gps1.altitude", "fc1_gps1_altitude"))
		if err != nil {
			t.Errorf("re-upload = %v, want nil", err)
		}
	})

	t.Run("a sanitize collision is rejected", func(t *testing.T) {
		// "fc1.gps1_altitude" sanitizes to the SAME Iceberg column as the
		// seeded "fc1.gps1.altitude" (fc1_gps1_altitude) but is a different
		// qualified name — one physical column must not serve two channels.
		svc, _, runID, fc1ID := newSvc(t)
		err := svc.precheckCatalogCollisions(ctx, runID, fc1ID,
			fileSchema("fc1.gps1_altitude", "fc1_gps1_altitude"))
		if err == nil || !strings.Contains(err.Error(), "Iceberg column") {
			t.Errorf("err = %v, want a sanitize-collision rejection", err)
		}
	})

	t.Run("a dotted prefix is rejected", func(t *testing.T) {
		// The seeded "fc1.gps1.altitude" is a dotted prefix of this channel's
		// qualified name — the tree would need a node that is both leaf and group.
		svc, _, runID, fc1ID := newSvc(t)
		err := svc.precheckCatalogCollisions(ctx, runID, fc1ID,
			fileSchema("fc1.gps1.altitude.foo", "fc1_gps1_altitude_foo"))
		if err == nil || !strings.Contains(err.Error(), "dotted prefix") {
			t.Errorf("err = %v, want a dotted-prefix rejection", err)
		}
	})

	t.Run("a dotted prefix of an existing channel is rejected (reverse)", func(t *testing.T) {
		// The reverse branch (review CR-2-1): the FILE's channel is the
		// shorter path. Uploading "fc1.gps1" when the run already carries
		// "fc1.gps1.altitude" would make the tree's gps1 node both a group
		// and a leaf.
		svc, _, runID, fc1ID := newSvc(t)
		err := svc.precheckCatalogCollisions(ctx, runID, fc1ID,
			fileSchema("fc1.gps1", "fc1_gps1"))
		if err == nil || !strings.Contains(err.Error(), "dotted prefix") {
			t.Errorf("err = %v, want a dotted-prefix rejection", err)
		}
	})
}

// TestRunJobCrossStreamCollisionFailsBeforeLoad is the pipeline-level ordering
// test (review CR-1-6b): the second file's rows must NOT commit before the
// collision is caught. Job 1 (stream fc1, channel gps1.altitude) lands; job 2
// (stream fc1.gps1, channel altitude) forms the same qualified name under a
// different stream and must fail at the pre-load check — no load runs.
func TestRunJobCrossStreamCollisionFailsBeforeLoad(t *testing.T) {
	runID := uuid.New()
	job1 := store.IngestJob{ID: uuid.New(), RunID: runID, Status: store.IngestStatusReceived}
	job2 := store.IngestJob{ID: uuid.New(), RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job1, job2)

	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	mkSchema := func(channelName string) FileSchema {
		return FileSchema{
			TimeColumn: "timestamp", RowCount: 3, TsMin: &tsMin,
			Channels: []ChannelSpec{{
				SourceColumn: channelName, Name: channelName,
				IcebergColumn: SanitizeColumn(channelName), SQLType: "double",
			}},
			HasMsgID: true, HasStreamID: true,
		}
	}
	sql := &fakeSQL{tables: map[string]map[string]string{}, query: func(q string) ([][]any, error) {
		switch {
		case strings.Contains(q, "HAVING"):
			return nil, nil // no duplicate pairs
		case strings.Contains(q, "count(*)"):
			return [][]any{{int64(0)}}, nil // no contract violations
		case strings.Contains(q, "GROUP BY"):
			// The stream-label read; the staging table name carries the job id.
			if strings.Contains(q, hex(job1.ID)) {
				return [][]any{{"fc1"}}, nil
			}
			return [][]any{{"fc1.gps1"}}, nil
		}
		return nil, nil
	}}
	svc1 := NewService(jobs, &fakeFiles{schema: mkSchema("gps1.altitude")}, sql, testTrinoCfg, 1)
	svc2 := NewService(jobs, &fakeFiles{schema: mkSchema("altitude")}, sql, testTrinoCfg, 1)

	if err := svc1.runJob(context.Background(), job1); err != nil {
		t.Fatalf("job1 runJob = %v, want success", err)
	}
	loadsAfterJob1 := sql.loadCount()

	err := svc2.runJob(context.Background(), job2)
	if err == nil || !strings.Contains(err.Error(), "different stream") {
		t.Fatalf("job2 runJob = %v, want a cross-stream collision rejection", err)
	}
	if sql.loadCount() != loadsAfterJob1 {
		t.Errorf("job2 ran a load despite the collision: load count %d -> %d",
			loadsAfterJob1, sql.loadCount())
	}
}

func TestRunJobInsertFailureStillDropsStaging(t *testing.T) {
	runID, jobID := uuid.New(), uuid.New()
	job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()}
	// Exec order: 1 iceberg schema, 2 staging schema, 3 create run table,
	// 4 create staging table, 5 INSERT (fails), 6 DROP (deferred).
	sql := &fakeSQL{failAt: 5}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	err := svc.runJob(context.Background(), job)
	if err == nil || !strings.Contains(err.Error(), "loading data") {
		t.Fatalf("err = %v, want loading-data failure", err)
	}
	stagingTable := "staging.ingest.job_" + hex(jobID)
	if !strings.Contains(sql.joined(), "DROP TABLE IF EXISTS "+stagingTable) {
		t.Errorf("staging table not dropped after failure:\n%s", sql.joined())
	}
	// R-2's ordering guarantee (round-1 fix): channel registration happens
	// after the load, so a failed load leaves no channel stats behind —
	// and a revived retry cannot double-count them.
	if len(jobs.channels) != 0 {
		t.Errorf("channels upserted = %d, want 0 after a failed load", len(jobs.channels))
	}
}

func TestProcessJobMarksFailed(t *testing.T) {
	jobID := uuid.New()
	job := store.IngestJob{ID: jobID, RunID: uuid.New(), Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{err: errors.New("boom")}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	svc.processJob(context.Background(), jobID)

	if got := jobs.status(jobID); got != store.IngestStatusFailed {
		t.Errorf("status = %q, want failed", got)
	}
	errMsg := jobs.lastError(jobID)
	if errMsg == nil || !strings.Contains(*errMsg, "discovering file schema") || !strings.Contains(*errMsg, "boom") {
		t.Errorf("error = %v, want discovery failure", errMsg)
	}
}

func TestProcessJobSkipsNonReceived(t *testing.T) {
	jobID := uuid.New()
	job := store.IngestJob{ID: jobID, RunID: uuid.New(), Status: store.IngestStatusComplete}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	svc.processJob(context.Background(), jobID)

	jobs.mu.Lock()
	updates := len(jobs.updates)
	jobs.mu.Unlock()
	if updates != 0 {
		t.Errorf("processed a non-received job (%d updates)", updates)
	}
	if len(sql.executed) != 0 {
		t.Error("ran SQL for a non-received job")
	}
}

func TestProcessJobRecoversFromPanic(t *testing.T) {
	jobID := uuid.New()
	job := store.IngestJob{ID: jobID, RunID: uuid.New(), Status: store.IngestStatusReceived}
	jobs := newFakeJobs(job)
	files := &fakeFiles{schema: wideSchema()}
	sql := &fakeSQL{panicAt: 1} // first Exec panics
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	svc.processJob(context.Background(), jobID) // must not panic outward

	if got := jobs.status(jobID); got != store.IngestStatusFailed {
		t.Errorf("status = %q, want failed", got)
	}
	errMsg := jobs.lastError(jobID)
	if errMsg == nil || !strings.Contains(*errMsg, "ingest panic") {
		t.Errorf("error = %v, want panic marker", errMsg)
	}
}

func TestMarkFailedTruncates(t *testing.T) {
	jobID := uuid.New()
	jobs := newFakeJobs()
	files := &fakeFiles{}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 1)

	long := strings.Repeat("x", maxErrorRunes+500)
	svc.markFailed(context.Background(), jobID, errors.New(long))

	errMsg := jobs.lastError(jobID)
	if errMsg == nil {
		t.Fatal("no failed update recorded")
	}
	if got := len([]rune(*errMsg)); got != maxErrorRunes+1 { // +1 for the ellipsis
		t.Errorf("stored error = %d runes, want %d", got, maxErrorRunes+1)
	}
	if !strings.HasSuffix(*errMsg, "…") {
		t.Error("truncated error missing ellipsis")
	}
}

func TestServicePoolProcessesJobs(t *testing.T) {
	runID := uuid.New()
	j1 := store.IngestJob{ID: uuid.New(), RunID: runID, Status: store.IngestStatusReceived}
	j2 := store.IngestJob{ID: uuid.New(), RunID: runID, Status: store.IngestStatusReceived}
	jobs := newFakeJobs(j1, j2)
	files := &fakeFiles{schema: wideSchema()}
	sql := &fakeSQL{}
	svc := NewService(jobs, files, sql, testTrinoCfg, 2)

	ctx, cancel := context.WithCancel(context.Background())
	svc.Start(ctx)
	svc.Enqueue(runID, j1.ID)
	svc.Enqueue(runID, j2.ID)

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if jobs.status(j1.ID) == store.IngestStatusComplete && jobs.status(j2.ID) == store.IngestStatusComplete {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	svc.Wait()

	if got := jobs.status(j1.ID); got != store.IngestStatusComplete {
		t.Errorf("job 1 status = %q, want complete", got)
	}
	if got := jobs.status(j2.ID); got != store.IngestStatusComplete {
		t.Errorf("job 2 status = %q, want complete", got)
	}
}

// TestEnqueueRoutesSameRunToOneQueue pins D14's mechanism: a run's jobs
// always land on the same worker queue — hence serialize — whatever the
// pool size. (Whether two *different* runs share a queue is hash-dependent
// and not a guarantee; only same-run routing is.)
func TestEnqueueRoutesSameRunToOneQueue(t *testing.T) {
	svc := NewService(newFakeJobs(), &fakeFiles{}, &fakeSQL{}, testTrinoCfg, 4)
	runA, runB := uuid.New(), uuid.New()
	a1, a2, b1 := uuid.New(), uuid.New(), uuid.New()

	svc.Enqueue(runA, a1)
	svc.Enqueue(runA, a2)
	svc.Enqueue(runB, b1)

	found := map[uuid.UUID]int{}
	for i, q := range svc.queues {
	drain:
		for {
			select {
			case id := <-q:
				found[id] = i
			default:
				break drain
			}
		}
	}
	if found[a1] != found[a2] {
		t.Errorf("run A's jobs landed on workers %d and %d; want the same worker (D14)", found[a1], found[a2])
	}
	if _, ok := found[b1]; !ok {
		t.Error("run B's job vanished; want it on some worker queue")
	}
}

// TestServiceSerializesSameRunJobs is D14's core guarantee: jobs of one run
// never ingest concurrently (concurrent MERGEs on a run commit-conflict —
// spike finding), no matter the pool size. The fake's gate holds each load
// mid-statement so the test can watch the scheduling; loads must issue one
// at a time, in enqueue order.
func TestServiceSerializesSameRunJobs(t *testing.T) {
	runID := uuid.New()
	jobIDs := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	jobs := newFakeJobs(
		store.IngestJob{ID: jobIDs[0], RunID: runID, Status: store.IngestStatusReceived},
		store.IngestJob{ID: jobIDs[1], RunID: runID, Status: store.IngestStatusReceived},
		store.IngestJob{ID: jobIDs[2], RunID: runID, Status: store.IngestStatusReceived},
	)
	files := &fakeFiles{schema: wideSchema()}
	gate := make(chan struct{}, 8)
	sql := &fakeSQL{gate: gate}
	// Pool wider than the run's backlog: if scheduling leaked across runs'
	// jobs, a second job would start — the count below catches it.
	svc := NewService(jobs, files, sql, testTrinoCfg, 2)

	ctx, cancel := context.WithCancel(context.Background())
	svc.Start(ctx)
	// Cancel before waiting: the workers only exit on ctx.Done(), so a
	// deferred Wait() registered before the cancel would deadlock. Close
	// the gate too: on an assertion failure a worker may be blocked in a
	// gated load (the fake ignores ctx), and Wait() would hang the suite
	// instead of reporting the violation. Closing lets every gated load
	// proceed; sends only happen in the release loop below.
	defer func() {
		cancel()
		close(gate)
		svc.Wait()
	}()

	for _, id := range jobIDs {
		svc.Enqueue(runID, id)
	}

	// Exactly one job may be in flight for the run: wait for the first
	// load to reach the gate, then give the pool time to (wrongly) start
	// another.
	waitForLoadCount(t, sql, 1)
	time.Sleep(150 * time.Millisecond)
	if n := sql.loadCount(); n != 1 {
		t.Fatalf("%d loads in flight for one run; want 1 (D14)", n)
	}

	// Release one job at a time: each completion lets exactly the next job
	// of the run proceed.
	for i, id := range jobIDs {
		gate <- struct{}{}
		waitForJobStatus(t, jobs, id, store.IngestStatusComplete)
		if i < len(jobIDs)-1 {
			waitForLoadCount(t, sql, i+2)
		}
	}

	// The loads issued in enqueue order (FIFO within the run's queue).
	sql.mu.Lock()
	var order []int
	for _, q := range sql.executed {
		if !isLoadStatement(q) {
			continue
		}
		for j, id := range jobIDs {
			if strings.Contains(q, "job_"+hex(id)) {
				order = append(order, j)
			}
		}
	}
	sql.mu.Unlock()
	if len(order) != 3 || order[0] != 0 || order[1] != 1 || order[2] != 2 {
		t.Errorf("load order = %v, want [0 1 2] (enqueue order within the run)", order)
	}
}

// waitForLoadCount polls until the fake has issued at least n load
// statements.
func waitForLoadCount(t *testing.T, sql *fakeSQL, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if sql.loadCount() >= n {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("only %d load(s) issued; want %d", sql.loadCount(), n)
}

// waitForJobStatus polls until a job reaches the wanted status.
func waitForJobStatus(t *testing.T, jobs *fakeJobs, id uuid.UUID, want store.IngestJobStatus) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if jobs.status(id) == want {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("job %s status = %q; want %q", id, jobs.status(id), want)
}

func TestNamingHelpers(t *testing.T) {
	id := uuid.MustParse("00000000-0000-0000-0000-0000000000ab")
	if got, want := RunTableName(id), "run_000000000000000000000000000000ab"; got != want {
		t.Errorf("RunTableName = %q, want %q", got, want)
	}
	if got, want := UploadKey(id), "uploads/00000000-0000-0000-0000-0000000000ab/data.parquet"; got != want {
		t.Errorf("UploadKey = %q, want %q", got, want)
	}
	if got, want := UploadDir(id), "uploads/00000000-0000-0000-0000-0000000000ab/"; got != want {
		t.Errorf("UploadDir = %q, want %q", got, want)
	}
}

func TestTypesCompatible(t *testing.T) {
	tests := []struct {
		required, existing string
		want               bool
	}{
		{"timestamp(3)", "timestamp(3)", true},
		{"timestamp(3)", "timestamp(6)", true},  // Iceberg widens
		{"timestamp(3)", "timestamp", true},     // bare timestamp = widest
		{"timestamp(6)", "timestamp(3)", false}, // narrowing is a mismatch
		{"double", "double", true},
		{"double", "bigint", false},
		{"decimal(10,2)", "decimal(10,2)", true},
		{"decimal(10,2)", "decimal(12,2)", false},
	}
	for _, tt := range tests {
		if got := typesCompatible(tt.required, tt.existing); got != tt.want {
			t.Errorf("typesCompatible(%q, %q) = %v, want %v", tt.required, tt.existing, got, tt.want)
		}
	}
}
