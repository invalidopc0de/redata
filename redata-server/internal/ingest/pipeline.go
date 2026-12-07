package ingest

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/store"
	"github.com/invalidopc0de/redata-server/internal/trino"
)

// JobStore is the metadata-store slice the pipeline needs.
// *store.Postgres satisfies it; tests use a fake.
type JobStore interface {
	GetIngestJob(ctx context.Context, id uuid.UUID) (store.IngestJob, error)
	UpdateIngestJobStatus(ctx context.Context, id uuid.UUID, up store.IngestJobUpdate) (store.IngestJob, error)
	UpsertTsChannel(ctx context.Context, in store.TsChannelUpsert) (store.TsChannel, error)
}

// FileStore is the object-store slice the pipeline needs.
type FileStore interface {
	DiscoverFile(ctx context.Context, bucket, key, timeColumnOverride string) (FileSchema, error)
	StagingBucket() string
}

// SQLBackend is the query-engine slice the pipeline needs.
type SQLBackend interface {
	Exec(ctx context.Context, query string) error
	TableColumns(ctx context.Context, catalog, schema, table string) (columns map[string]string, present bool, err error)
}

// TrinoConfig names the catalogs/namespaces the pipeline writes through.
type TrinoConfig struct {
	Catalog        string // Iceberg catalog, e.g. "iceberg"
	Namespace      string // Iceberg namespace, e.g. "telemetry"
	StagingCatalog string // hive staging catalog, e.g. "staging"
}

// maxErrorRunes bounds the error text stored on a failed job.
const maxErrorRunes = 4000

// Service runs ingest jobs through the pipeline with a bounded worker pool.
// Jobs are persisted before enqueueing, so the in-memory queue is only a
// wake-up list; a shutdown or crash leaves jobs for MarkInterruptedJobs to
// fail at the next startup (design D8 — resume is not safe without
// idempotent re-ingest).
type Service struct {
	jobs    JobStore
	files   FileStore
	sql     SQLBackend
	cfg     TrinoConfig
	workers int

	queue chan uuid.UUID
	wg    sync.WaitGroup
}

// NewService builds the pipeline; workers bounds concurrent loads.
func NewService(jobs JobStore, files FileStore, sql SQLBackend, cfg TrinoConfig, workers int) *Service {
	if workers < 1 {
		workers = 1
	}
	return &Service{
		jobs:    jobs,
		files:   files,
		sql:     sql,
		cfg:     cfg,
		workers: workers,
		queue:   make(chan uuid.UUID, 1024),
	}
}

// Start launches the worker pool. Workers drain until ctx is canceled;
// jobs interrupted mid-flight are failed at the next startup.
func (s *Service) Start(ctx context.Context) {
	for range s.workers {
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case id := <-s.queue:
					s.processJob(ctx, id)
				}
			}
		}()
	}
}

// Enqueue wakes a worker for a persisted job. It blocks only under an
// extreme backlog (the queue holds wake-up ids, not data).
func (s *Service) Enqueue(id uuid.UUID) { s.queue <- id }

// Wait blocks until every worker has exited.
func (s *Service) Wait() { s.wg.Wait() }

// processJob runs one job end to end. Status writes use a non-cancellable
// context so a shutdown mid-job still records the outcome.
func (s *Service) processJob(parent context.Context, jobID uuid.UUID) {
	defer func() {
		if r := recover(); r != nil {
			s.markFailed(context.WithoutCancel(parent), jobID, fmt.Errorf("ingest panic: %v", r))
		}
	}()

	job, err := s.jobs.GetIngestJob(parent, jobID)
	if err != nil {
		s.markFailed(context.WithoutCancel(parent), jobID, fmt.Errorf("loading job: %w", err))
		return
	}
	if job.Status != store.IngestStatusReceived {
		return // already processed or interrupted — idempotent pickup
	}
	if _, err := s.jobs.UpdateIngestJobStatus(parent, jobID, store.IngestJobUpdate{
		Status: store.IngestStatusIngesting,
	}); err != nil {
		return
	}
	if err := s.runJob(parent, job); err != nil {
		s.markFailed(context.WithoutCancel(parent), jobID, err)
	}
}

func (s *Service) markFailed(ctx context.Context, jobID uuid.UUID, err error) {
	msg := err.Error()
	if runes := []rune(msg); len(runes) > maxErrorRunes {
		msg = string(runes[:maxErrorRunes]) + "…"
	}
	_, _ = s.jobs.UpdateIngestJobStatus(ctx, jobID, store.IngestJobUpdate{
		Status: store.IngestStatusFailed,
		Error:  &msg,
	})
}

// UploadKey is the staging key of a job's uploaded file.
func UploadKey(jobID uuid.UUID) string {
	return fmt.Sprintf("uploads/%s/data.parquet", jobID)
}

// UploadDir is the staging directory prefix of a job's upload (the hive
// external location).
func UploadDir(jobID uuid.UUID) string {
	return fmt.Sprintf("uploads/%s/", jobID)
}

// RunTableName is the Iceberg table name for a run (design D4): one table
// per run, named from the run UUID so it is a safe unquoted identifier.
func RunTableName(runID uuid.UUID) string {
	return "run_" + strings.ReplaceAll(runID.String(), "-", "")
}

// runJob is the pipeline proper: discover → record the time column →
// register channels → ensure the run table → stage → load → drop staging →
// complete. Any error propagates to processJob, which fails the job.
func (s *Service) runJob(ctx context.Context, job store.IngestJob) error {
	// 1. Discover the file schema (footer only — no page data leaves S3).
	schema, err := s.files.DiscoverFile(ctx, s.files.StagingBucket(), UploadKey(job.ID), derefString(job.TimeColumn))
	if err != nil {
		return fmt.Errorf("discovering file schema: %w", err)
	}

	// 2. Record the resolved time column.
	if _, err := s.jobs.UpdateIngestJobStatus(ctx, job.ID, store.IngestJobUpdate{
		Status:     store.IngestStatusIngesting,
		TimeColumn: &schema.TimeColumn,
	}); err != nil {
		return err
	}

	// 3. Ensure the Iceberg namespace and the run's table. An existing
	//    table is checked against the file's schema — v1 fixes a run's
	//    schema at its first upload (design: session schema rule), with the
	//    reserved dedup columns adopted additively (design D16).
	table := RunTableName(job.RunID)
	if err := s.sql.Exec(ctx, fmt.Sprintf("CREATE SCHEMA IF NOT EXISTS %s.%s", s.cfg.Catalog, s.cfg.Namespace)); err != nil {
		return fmt.Errorf("creating iceberg namespace: %w", err)
	}
	existing, present, err := s.sql.TableColumns(ctx, s.cfg.Catalog, s.cfg.Namespace, table)
	if err != nil {
		return fmt.Errorf("inspecting run table: %w", err)
	}
	if present {
		existing, err = adoptReservedColumns(ctx, s.sql, s.cfg, table, existing, schema)
		if err != nil {
			return err
		}
		if err := checkSchemaMatch(table, existing, schema); err != nil {
			return err
		}
	} else if err := s.sql.Exec(ctx, createRunTableSQL(s.cfg, table, schema)); err != nil {
		return fmt.Errorf("creating run table: %w", err)
	}

	// 4. Stage the uploaded file as a hive external table. Column names are
	//    the exact parquet names, quoted (they may contain case, spaces, or
	//    brackets); the time column is declared timestamp(3) per the
	//    spike's precision rule (REQ-data.ms-precision). Dropped on every exit path after
	//    successful creation — the staged S3 bytes are kept for diagnosis.
	if err := s.sql.Exec(ctx, fmt.Sprintf("CREATE SCHEMA IF NOT EXISTS %s.ingest", s.cfg.StagingCatalog)); err != nil {
		return fmt.Errorf("creating staging namespace: %w", err)
	}
	stagingTable := "job_" + strings.ReplaceAll(job.ID.String(), "-", "")
	if err := s.sql.Exec(ctx, createStagingTableSQL(s.cfg, stagingTable, s.files.StagingBucket(), job.ID, schema)); err != nil {
		return fmt.Errorf("creating staging table: %w", err)
	}
	defer func() {
		_ = s.sql.Exec(context.WithoutCancel(ctx),
			fmt.Sprintf("DROP TABLE IF EXISTS %s.ingest.%s", s.cfg.StagingCatalog, stagingTable))
	}()

	// 5. Load. Iceberg commits atomically; a failed INSERT leaves nothing
	//    visible (snapshot isolation).
	if err := s.sql.Exec(ctx, insertSQL(s.cfg, table, stagingTable, schema)); err != nil {
		return fmt.Errorf("loading data: %w", err)
	}

	// 6. Register channels (upsert on (run_id, name); stats accumulate
	//    across chunks — row_count sums, the ts range unions). After the
	//    load, not before: a job that fails before its data lands must
	//    leave no channel stats behind, and a revived retry must not
	//    double-count.
	rowCount := schema.RowCount
	for _, ch := range schema.Channels {
		var unit *string
		if ch.Unit != "" {
			unit = &ch.Unit
		}
		if _, err := s.jobs.UpsertTsChannel(ctx, store.TsChannelUpsert{
			RunID:         job.RunID,
			Name:          ch.Name,
			Unit:          unit,
			SourceColumn:  ch.SourceColumn,
			IcebergColumn: ch.IcebergColumn,
			RowCount:      &rowCount,
			TsMin:         schema.TsMin,
			TsMax:         schema.TsMax,
		}); err != nil {
			return fmt.Errorf("registering channel %q: %w", ch.Name, err)
		}
	}

	// 7. Complete.
	count := len(schema.Channels)
	if _, err := s.jobs.UpdateIngestJobStatus(ctx, job.ID, store.IngestJobUpdate{
		Status:       store.IngestStatusComplete,
		ChannelCount: &count,
	}); err != nil {
		return err
	}
	return nil
}

func derefString(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// adoptReservedColumns adds the reserved dedup columns to a pre-existing run
// table that lacks them (design D16): the first msg_id-carrying ingest adopts
// them via ALTER TABLE ADD COLUMN (spike-verified on Trino 484 + Iceberg v2).
// Columns the table already has are left untouched. The returned map is a
// copy — the caller's view is never mutated in place.
func adoptReservedColumns(ctx context.Context, sql SQLBackend, cfg TrinoConfig, table string, existing map[string]string, schema FileSchema) (map[string]string, error) {
	var missing []string
	if schema.HasMsgID {
		if _, ok := existing[ReservedMsgIDColumn]; !ok {
			missing = append(missing, ReservedMsgIDColumn)
		}
	}
	if schema.HasStreamID {
		if _, ok := existing[ReservedStreamIDColumn]; !ok {
			missing = append(missing, ReservedStreamIDColumn)
		}
	}
	if len(missing) == 0 {
		return existing, nil
	}
	cols := make(map[string]string, len(existing)+len(missing))
	for k, v := range existing {
		cols[k] = v
	}
	for _, name := range missing {
		if err := sql.Exec(ctx, fmt.Sprintf("ALTER TABLE %s.%s.%s ADD COLUMN %s %s",
			cfg.Catalog, cfg.Namespace, table, name, ReservedColumnSQLType)); err != nil {
			return nil, fmt.Errorf("adopting reserved column %q into run table %s: %w", name, table, err)
		}
		cols[name] = ReservedColumnSQLType
	}
	return cols, nil
}

// createRunTableSQL builds the Iceberg DDL for a run's table: a fixed
// "ts" time column, the reserved dedup columns when the file carries them,
// then one column per channel.
func createRunTableSQL(cfg TrinoConfig, table string, schema FileSchema) string {
	var b strings.Builder
	fmt.Fprintf(&b, "CREATE TABLE %s.%s.%s (ts timestamp(3)", cfg.Catalog, cfg.Namespace, table)
	if schema.HasMsgID {
		fmt.Fprintf(&b, ", %s %s", ReservedMsgIDColumn, ReservedColumnSQLType)
	}
	if schema.HasStreamID {
		fmt.Fprintf(&b, ", %s %s", ReservedStreamIDColumn, ReservedColumnSQLType)
	}
	for _, ch := range schema.Channels {
		fmt.Fprintf(&b, ", %s %s", ch.IcebergColumn, ch.SQLType)
	}
	b.WriteString(")")
	return b.String()
}

// createStagingTableSQL builds the hive external-table DDL over a job's
// staged directory.
func createStagingTableSQL(cfg TrinoConfig, stagingTable, bucket string, jobID uuid.UUID, schema FileSchema) string {
	var b strings.Builder
	fmt.Fprintf(&b, "CREATE TABLE %s.ingest.%s (%s timestamp(3)",
		cfg.StagingCatalog, stagingTable, quoteIdent(schema.TimeColumn))
	if schema.HasMsgID {
		fmt.Fprintf(&b, ", %s %s", quoteIdent(ReservedMsgIDColumn), ReservedColumnSQLType)
	}
	if schema.HasStreamID {
		fmt.Fprintf(&b, ", %s %s", quoteIdent(ReservedStreamIDColumn), ReservedColumnSQLType)
	}
	for _, ch := range schema.Channels {
		fmt.Fprintf(&b, ", %s %s", quoteIdent(ch.SourceColumn), ch.SQLType)
	}
	fmt.Fprintf(&b, ") WITH (external_location = 's3a://%s/%s')", bucket, UploadDir(jobID))
	return b.String()
}

// insertSQL maps the staging table's exact parquet names onto the run
// table's stable sanitized identifiers (time column: ts). The reserved dedup
// columns ride through verbatim when the file carries them; v1 loads with a
// plain INSERT — the MERGE dedup path lands with the load-path commit
// (design D12).
func insertSQL(cfg TrinoConfig, table, stagingTable string, schema FileSchema) string {
	targets := []string{"ts"}
	sources := []string{quoteIdent(schema.TimeColumn)}
	if schema.HasMsgID {
		targets = append(targets, ReservedMsgIDColumn)
		sources = append(sources, quoteIdent(ReservedMsgIDColumn))
	}
	if schema.HasStreamID {
		targets = append(targets, ReservedStreamIDColumn)
		sources = append(sources, quoteIdent(ReservedStreamIDColumn))
	}
	targets = append(targets, channelColumns(schema)...)
	sources = append(sources, channelSources(schema)...)
	return fmt.Sprintf("INSERT INTO %s.%s.%s (%s) SELECT %s FROM %s.ingest.%s",
		cfg.Catalog, cfg.Namespace, table,
		strings.Join(targets, ", "),
		strings.Join(sources, ", "),
		cfg.StagingCatalog, stagingTable)
}

func channelColumns(schema FileSchema) []string {
	cols := make([]string, len(schema.Channels))
	for i, ch := range schema.Channels {
		cols[i] = ch.IcebergColumn
	}
	return cols
}

func channelSources(schema FileSchema) []string {
	srcs := make([]string, len(schema.Channels))
	for i, ch := range schema.Channels {
		srcs[i] = quoteIdent(ch.SourceColumn)
	}
	return srcs
}

// quoteIdent quotes a Trino identifier (double quotes, embedded quotes
// doubled). Staging columns keep their exact parquet names this way.
func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// checkSchemaMatch compares an existing run table's columns against the
// file's discovered schema. v1 rule: the channel set and types must match
// exactly. Timestamps compare by precision — Iceberg/Trino widened the
// spike stack's declared timestamp(3) to timestamp(6), and an existing
// precision >= the required one is a lossless widening, not a mismatch.
// The reserved dedup columns (design D11) are exempt in one direction: a run
// table may carry msg_id/stream_id that this file does not provide (plain
// uploads keep ingesting; their rows' msg_id stays NULL). Columns the file
// does provide must exist — adoptReservedColumns has already added them when
// missing.
func checkSchemaMatch(table string, existing map[string]string, schema FileSchema) error {
	required := map[string]string{"ts": "timestamp(3)"}
	for _, ch := range schema.Channels {
		required[ch.IcebergColumn] = trino.NormalizeType(ch.SQLType)
	}
	if schema.HasMsgID {
		required[ReservedMsgIDColumn] = ReservedColumnSQLType
	}
	if schema.HasStreamID {
		required[ReservedStreamIDColumn] = ReservedColumnSQLType
	}
	for name, want := range required {
		got, ok := existing[name]
		if !ok {
			return fmt.Errorf("schema mismatch: run table %s is missing column %q; a run's schema is fixed by its first upload", table, name)
		}
		if !typesCompatible(want, got) {
			return fmt.Errorf("schema mismatch: column %q is %s in run table %s but this file provides %s", name, got, table, want)
		}
	}
	for name := range existing {
		if _, ok := required[name]; !ok {
			if isReservedName(name) {
				// Reserved dedup columns the file does not carry: fine,
				// the new rows' msg_id stays NULL.
				continue
			}
			return fmt.Errorf("schema mismatch: run table %s has column %q that this file does not provide; channels must stay consistent within a run", table, name)
		}
	}
	return nil
}

// typesCompatible compares normalized type strings. timestamp(p) types are
// compatible when the existing precision is >= the required one.
func typesCompatible(required, existing string) bool {
	if required == existing {
		return true
	}
	reqPrec, reqIsTS := timestampPrecision(required)
	exPrec, exIsTS := timestampPrecision(existing)
	return reqIsTS && exIsTS && exPrec >= reqPrec
}

// timestampPrecision parses "timestamp", "timestamp(3)", etc. A bare
// "timestamp" is treated as microsecond precision (the widest common form),
// so widening comparisons stay conservative.
func timestampPrecision(t string) (int, bool) {
	if t == "timestamp" {
		return 6, true
	}
	rest, ok := strings.CutPrefix(t, "timestamp(")
	if !ok {
		return 0, false
	}
	p, err := strconv.Atoi(strings.TrimSuffix(rest, ")"))
	if err != nil {
		return 0, false
	}
	return p, true
}
