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
}

func newFakeJobs(jobs ...store.IngestJob) *fakeJobs {
	f := &fakeJobs{jobs: map[uuid.UUID]store.IngestJob{}}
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
	if up.Error != nil {
		j.Error = up.Error
	}
	if up.ChannelCount != nil {
		j.ChannelCount = up.ChannelCount
	}
	if up.TimeColumn != nil {
		j.TimeColumn = up.TimeColumn
	}
	f.jobs[id] = j
	f.updates = append(f.updates, up)
	return j, nil
}

func (f *fakeJobs) UpsertTsChannel(_ context.Context, in store.TsChannelUpsert) (store.TsChannel, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.channels = append(f.channels, in)
	return store.TsChannel{ID: uuid.New(), RunID: in.RunID, Name: in.Name}, nil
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
	tables   map[string]map[string]string
	failAt   int // fail this 1-based Exec number; 0 = never
	panicAt  int // panic on this 1-based Exec number; 0 = never
	execs    int
}

func (f *fakeSQL) Exec(_ context.Context, query string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.execs++
	if f.panicAt > 0 && f.execs == f.panicAt {
		panic("fakeSQL exploded")
	}
	if f.failAt > 0 && f.execs == f.failAt {
		return errors.New("trino exploded")
	}
	f.executed = append(f.executed, query)
	return nil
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

	runTable := "iceberg.telemetry.run_" + hex(runID)
	stagingTable := "staging.ingest.job_" + hex(jobID)
	wantSQL := []string{
		"CREATE SCHEMA IF NOT EXISTS iceberg.telemetry",
		"CREATE SCHEMA IF NOT EXISTS staging.ingest",
		"CREATE TABLE " + runTable + " (ts timestamp(3), thrust double, ego double, pressure bigint)",
		`CREATE TABLE ` + stagingTable + ` ("timestamp" timestamp(3), "thrust [lbf]" double, "ego" double, "pressure" bigint) WITH (external_location = 's3a://test-staging/uploads/` + jobID.String() + `/')`,
		`INSERT INTO ` + runTable + ` (ts, thrust, ego, pressure) SELECT "timestamp", "thrust [lbf]", "ego", "pressure" FROM ` + stagingTable,
		"DROP TABLE IF EXISTS " + stagingTable,
	}
	joined := sql.joined()
	for _, want := range wantSQL {
		if !strings.Contains(joined, want) {
			t.Errorf("executed SQL missing:\n  %q\ngot:\n%s", want, joined)
		}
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

func TestRunJobSchemaMismatch(t *testing.T) {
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
	cases := []struct {
		name     string
		existing map[string]string
		want     string
	}{
		{"missing column", withOverrides(map[string]string{"pressure": ""}), `missing column "pressure"`},
		{"type mismatch", withOverrides(map[string]string{"pressure": "integer"}), `column "pressure" is integer`},
		{"extra column", withOverrides(map[string]string{"spam": "double"}), `column "spam"`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			runID, jobID := uuid.New(), uuid.New()
			job := store.IngestJob{ID: jobID, RunID: runID, Status: store.IngestStatusReceived}
			jobs := newFakeJobs(job)
			files := &fakeFiles{schema: wideSchema()}
			sql := &fakeSQL{tables: map[string]map[string]string{
				"iceberg.telemetry.run_" + hex(runID): tc.existing,
			}}
			svc := NewService(jobs, files, sql, testTrinoCfg, 1)

			err := svc.runJob(context.Background(), job)
			if err == nil || !strings.Contains(err.Error(), "schema mismatch") ||
				!strings.Contains(err.Error(), tc.want) {
				t.Errorf("err = %v, want schema mismatch mentioning %s", err, tc.want)
			}
		})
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
	svc.Enqueue(j1.ID)
	svc.Enqueue(j2.ID)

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

func TestQuoteIdent(t *testing.T) {
	if got, want := quoteIdent(`thrust [lbf]`), `"thrust [lbf]"`; got != want {
		t.Errorf("quoteIdent = %q, want %q", got, want)
	}
	if got, want := quoteIdent(`we"ird`), `"we""ird"`; got != want {
		t.Errorf("quoteIdent embedded quote = %q, want %q", got, want)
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
