package ingest

import (
	"context"
	"fmt"
	"hash/fnv"
	"log"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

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
	// ResolveStream gets or creates the run's stream for a file's stream
	// label (design D2): the pipeline binds every ingested file to its stream,
	// creating the stream on the file's first ingest of that label.
	ResolveStream(ctx context.Context, runID uuid.UUID, label string) (store.Stream, error)
	// ListTsChannels returns the run's channels currently in the catalog. The
	// pre-load collision check (design D3) reads them to reject a file whose
	// qualified name or Iceberg column would collide with a channel already
	// landed under a different stream/identity — before any row commits.
	ListTsChannels(ctx context.Context, runID uuid.UUID) ([]store.TsChannel, error)
}

// FileStore is the object-store slice the pipeline needs.
type FileStore interface {
	DiscoverFile(ctx context.Context, bucket, key, timeColumnOverride string) (FileSchema, error)
	StagingBucket() string
}

// SQLBackend is the query-engine slice the pipeline needs.
type SQLBackend interface {
	Exec(ctx context.Context, query string) error
	// ExecCount runs a DML statement and returns the number of rows it
	// wrote (Trino's updateCount). The MERGE dedup load uses it for the
	// dedup count (design D15).
	ExecCount(ctx context.Context, query string) (int64, error)
	// QueryRows runs a SELECT and returns every row, each column decoded
	// by the driver into its natural Go type (same contract as the series
	// reader). The intra-chunk pre-checks (design D13) use it.
	QueryRows(ctx context.Context, query string) ([][]any, error)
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

// queueCapacity bounds each worker's wake-up queue (the queues hold wake-up
// ids, not data).
const queueCapacity = 1024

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

	// queues routes jobs to workers: a run's jobs always go to the same
	// worker queue (design D14), which serializes that run's ingests —
	// concurrent MERGEs on one run commit-conflict (spike finding) — while
	// the pool still processes up to workers jobs concurrently across runs.
	// Within a run's queue, jobs process in enqueue order.
	queues []chan uuid.UUID
	wg     sync.WaitGroup
}

// NewService builds the pipeline; workers bounds concurrent loads.
func NewService(jobs JobStore, files FileStore, sql SQLBackend, cfg TrinoConfig, workers int) *Service {
	if workers < 1 {
		workers = 1
	}
	s := &Service{
		jobs:    jobs,
		files:   files,
		sql:     sql,
		cfg:     cfg,
		workers: workers,
		queues:  make([]chan uuid.UUID, workers),
	}
	for i := range s.queues {
		s.queues[i] = make(chan uuid.UUID, queueCapacity)
	}
	return s
}

// workerIndex maps a run to its worker (design D14). FNV-1a over the run
// UUID: stable for the process lifetime, which is all the in-memory routing
// needs — the queues hold wake-up ids, not data; a restart fails the
// interrupted jobs and the client re-uploads (design D8).
func workerIndex(runID uuid.UUID, workers int) int {
	h := fnv.New32a()
	_, _ = h.Write(runID[:])
	return int(h.Sum32()) % workers
}

// Start launches the worker pool: worker i drains queues[i]. Workers exit
// when ctx is canceled; jobs interrupted mid-flight are failed at the next
// startup.
func (s *Service) Start(ctx context.Context) {
	for _, q := range s.queues {
		s.wg.Add(1)
		go func(q chan uuid.UUID) {
			defer s.wg.Done()
			for {
				select {
				case <-ctx.Done():
					return
				case id := <-q:
					s.processJob(ctx, id)
				}
			}
		}(q)
	}
}

// Enqueue wakes the worker that owns the job's run (design D14: a run's
// jobs always go to the same worker, so that run's ingests serialize while
// cross-run parallelism stays at the pool size). It blocks only under an
// extreme backlog on that worker's queue.
func (s *Service) Enqueue(runID, jobID uuid.UUID) {
	s.queues[workerIndex(runID, s.workers)] <- jobID
}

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

	// 3. Ensure the Iceberg namespace.
	table := RunTableName(job.RunID)
	if err := s.sql.Exec(ctx, fmt.Sprintf("CREATE SCHEMA IF NOT EXISTS %s.%s", s.cfg.Catalog, s.cfg.Namespace)); err != nil {
		return fmt.Errorf("creating iceberg namespace: %w", err)
	}

	// 4. Stage the uploaded file as a hive external table. Staging comes
	//    before the run table is created or evolved because the run table's
	//    columns are the channels' QUALIFIED names, and a file's stream label
	//    — the prefix of every qualified name — lives in the staged rows, not
	//    the footer (design D2/D3). Column names are the exact parquet names,
	//    quoted (they may contain case, spaces, or brackets); the time column
	//    is declared timestamp(6), uniform for every file precision:
	//    microsecond files read intact and millisecond files widen losslessly
	//    (timestamp-precision design D2; both verified on the hive
	//    connector). The declaration must MATCH the staging catalog's
	//    hive.timestamp-precision (deploy/trino/catalog/staging.properties)
	//    — the connector rejects a declaration coarser or finer than the
	//    configured precision — so the config property and this DDL are a
	//    lockstep pair and ship together. Dropped on every exit path after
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

	// 5. Resolve the file's stream. The label is the file's stream_id value
	//    (design D2): a plain file (no stream_id column) lands in the run's
	//    implicit '' stream; rows carrying two distinct non-null labels break
	//    the one-chunk-one-stream contract and fail loud.
	label, err := s.resolveStreamLabel(ctx, stagingTable, schema)
	if err != nil {
		return err
	}
	stream, err := s.jobs.ResolveStream(ctx, job.RunID, label)
	if err != nil {
		return fmt.Errorf("resolving stream %q: %w", label, err)
	}

	// 6. Qualify the channels: each becomes <stream label>.<name> and the run
	//    table's column is the sanitized qualified name (design D3).
	if err := qualifyChannels(label, schema); err != nil {
		return err
	}

	// 6b. Pre-load catalog collision check (design D3): the qualified-name
	//     guarantees must hold at ingest, before any row commits. The per-file
	//     guards in qualifyChannels catch intra-file collisions; this catches
	//     the cross-file ones that would otherwise land rows in a shared Iceberg
	//     column (or a mis-attributed channel) before the catalog upsert's
	//     stream guard could reject them.
	if err := s.precheckCatalogCollisions(ctx, job.RunID, stream.ID, schema); err != nil {
		return err
	}

	// 7. Create or evolve the run table. An existing table grows additively
	//    (design D4): the channels this file adds are ALTERed in, shared
	//    channels keep compatible types (drift fails loud), and the columns
	//    other streams have already added are left alone.
	existing, present, err := s.sql.TableColumns(ctx, s.cfg.Catalog, s.cfg.Namespace, table)
	if err != nil {
		return fmt.Errorf("inspecting run table: %w", err)
	}
	if present {
		if err := evolveRunTable(ctx, s.sql, s.cfg, table, existing, schema); err != nil {
			return err
		}
	} else if err := s.sql.Exec(ctx, createRunTableSQL(s.cfg, table, schema)); err != nil {
		return fmt.Errorf("creating run table: %w", err)
	}

	// 8. Load. Iceberg commits atomically; a failed load leaves nothing
	//    visible (snapshot isolation). A msg_id-carrying file takes the
	//    MERGE dedup path (design D12) behind the intra-chunk pre-checks
	//    (D13); a file without msg_id takes the plain-INSERT path,
	//    unchanged.
	// DeduplicatedRows persists on the job at completion (design D15); nil
	// for the plain path (no dedup ran).
	var dedupedRows *int64
	if schema.HasMsgID {
		if err := s.precheckChunk(ctx, stagingTable); err != nil {
			return err
		}
		// Staged rows come from the Parquet footer; inserted rows from
		// Trino's MERGE updateCount (the driver surfaces it through
		// database/sql's RowsAffected).
		inserted, err := s.sql.ExecCount(ctx, mergeSQL(s.cfg, table, stagingTable, schema))
		if err != nil {
			return fmt.Errorf("loading data: %w", err)
		}
		deduped := schema.RowCount - inserted
		if deduped < 0 {
			deduped = 0
		}
		dedupedRows = &deduped
		log.Printf("redata-server: ingest job %s: MERGE inserted %d of %d staged rows (deduplicated %d)",
			job.ID, inserted, schema.RowCount, deduped)
	} else if err := s.sql.Exec(ctx, insertSQL(s.cfg, table, stagingTable, schema)); err != nil {
		return fmt.Errorf("loading data: %w", err)
	}

	// 9. Register channels (upsert on (run_id, qualified_name); stats
	//    accumulate across chunks — row_count sums, the ts range unions).
	//    After the load, not before: a job that fails before its data lands
	//    must leave no channel stats behind, and a revived retry must not
	//    double-count.
	rowCount := schema.RowCount
	for _, ch := range schema.Channels {
		var unit *string
		if ch.Unit != "" {
			unit = &ch.Unit
		}
		if _, err := s.jobs.UpsertTsChannel(ctx, store.TsChannelUpsert{
			RunID:         job.RunID,
			StreamID:      stream.ID,
			Name:          ch.Name,
			QualifiedName: ch.QualifiedName,
			Unit:          unit,
			SourceColumn:  ch.SourceColumn,
			IcebergColumn: ch.IcebergColumn,
			// The DDL's type, recorded instead of discarded
			// (channel-types Option 2): the catalog holds the fact
			// Iceberg already carries.
			ValueType: ch.SQLType,
			// The declared metadata object (the ingest contract's
			// file-level declaration, distributed by column at
			// discovery): recorded on the channel; nil stores as
			// the column's '{}' default.
			Metadata: ch.Metadata,
			RowCount: &rowCount,
			TsMin:    schema.TsMin,
			TsMax:    schema.TsMax,
		}); err != nil {
			return fmt.Errorf("registering channel %q: %w", ch.QualifiedName, err)
		}
	}

	// 10. Complete.
	count := len(schema.Channels)
	if _, err := s.jobs.UpdateIngestJobStatus(ctx, job.ID, store.IngestJobUpdate{
		Status:           store.IngestStatusComplete,
		ChannelCount:     &count,
		DeduplicatedRows: dedupedRows,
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

// evolveRunTable grows a pre-existing run table to hold every channel the file
// provides — additive channel evolution (design D4), generalizing the D16
// reserved-column adoption. A run's one flat Iceberg table is where disjoint
// streams converge: each stream contributes its own (qualified) columns, and
// the table widens as they arrive.
//
//   - Columns the table lacks — the reserved dedup columns and/or the file's
//     new channels — are added one ALTER TABLE ADD COLUMN at a time (the D16
//     mechanism, spike-verified on Trino 484 + Iceberg v2).
//   - Columns the table already has must keep compatible types: type drift
//     fails loud with a schema-mismatch error (evolution is additive, never a
//     retype). Timestamps compare by precision, as before.
//   - Extra table columns — channels other streams have already added — are
//     allowed: this file simply does not provide them and its rows carry null
//     there. This is the relaxation that lets disjoint streams share a run
//     (the old checkSchemaMatch demanded an identical channel set per upload).
//
// The caller's existing map is never mutated in place.
func evolveRunTable(ctx context.Context, sql SQLBackend, cfg TrinoConfig, table string, existing map[string]string, schema FileSchema) error {
	type column struct{ name, sqlType string }
	required := make([]column, 0, len(schema.Channels)+3)
	// The time column's type is fixed at creation. Iceberg's timestamp
	// storage is microsecond-native and the catalog reports timestamp(6)
	// even for tables declared timestamp(3), so the single required type
	// matches every run table, legacy included.
	required = append(required, column{"ts", "timestamp(6)"})
	if schema.HasMsgID {
		required = append(required, column{ReservedMsgIDColumn, ReservedColumnSQLType})
	}
	if schema.HasStreamID {
		required = append(required, column{ReservedStreamIDColumn, ReservedColumnSQLType})
	}
	for _, ch := range schema.Channels {
		required = append(required, column{ch.IcebergColumn, ch.SQLType})
	}

	cols := make(map[string]string, len(existing)+len(required))
	for k, v := range existing {
		cols[k] = v
	}
	for _, r := range required {
		got, ok := cols[r.name]
		if !ok {
			if err := sql.Exec(ctx, fmt.Sprintf("ALTER TABLE %s.%s.%s ADD COLUMN %s %s",
				cfg.Catalog, cfg.Namespace, table, r.name, r.sqlType)); err != nil {
				return fmt.Errorf("adding column %q to run table %s: %w", r.name, table, err)
			}
			cols[r.name] = r.sqlType
			continue
		}
		if !typesCompatible(trino.NormalizeType(r.sqlType), trino.NormalizeType(got)) {
			return fmt.Errorf("schema mismatch: column %q is %s in run table %s but this file provides %s", r.name, got, table, r.sqlType)
		}
	}
	return nil
}

// resolveStreamLabel reads the file's stream label from the staged rows
// (design D2). The label is the file's stream_id value — the same string
// stamped on the rows for dedup, so hierarchy and dedup stay one concept. A
// file without the reserved stream_id column is plain: its channels belong to
// the run's implicit ” stream. A file whose rows carry two distinct non-null
// stream_id values violates the one-chunk-one-stream contract (a chunk is one
// stream's aligned group) and fails loud rather than guessing.
func (s *Service) resolveStreamLabel(ctx context.Context, stagingTable string, schema FileSchema) (string, error) {
	if !schema.HasStreamID {
		return "", nil
	}
	q := fmt.Sprintf("SELECT %s FROM %s.ingest.%s WHERE %s IS NOT NULL GROUP BY %s LIMIT 2",
		trino.QuoteIdent(ReservedStreamIDColumn), s.cfg.StagingCatalog, stagingTable,
		trino.QuoteIdent(ReservedStreamIDColumn), trino.QuoteIdent(ReservedStreamIDColumn))
	rows, err := s.sql.QueryRows(ctx, q)
	if err != nil {
		return "", fmt.Errorf("reading the file's stream label: %w", err)
	}
	switch len(rows) {
	case 0:
		// The column is present but every value is null: treat as plain.
		return "", nil
	case 1:
		label, ok := rows[0][0].(string)
		if !ok {
			return "", fmt.Errorf("reading the file's stream label: unexpected %s type %T", ReservedStreamIDColumn, rows[0][0])
		}
		if n := utf8.RuneCountInString(label); n > 255 {
			return "", fmt.Errorf("stream label exceeds the 255-character limit (%d characters); shorten it", n)
		}
		return label, nil
	default:
		return "", fmt.Errorf("file carries rows from multiple streams: one upload mixed at least two distinct %s values, but a chunk is one stream's aligned group — split it into one file per stream", ReservedStreamIDColumn)
	}
}

// qualifyChannels turns each discovered channel into its qualified identity
// (design D3): QualifiedName = <stream label>.<Name> (the bare Name for the
// implicit ” stream), and IcebergColumn = SanitizeColumn(QualifiedName), so
// the flat run table holds a distinct column per qualified channel and
// same-named channels under different streams never collide. Fails loud on a
// qualified name that overflows the catalog column, sanitizes to a reserved
// identifier or to "ts" (the run table's fixed time column), collides with
// another channel's identifier, or is a dotted prefix of another (the channel
// tree would then need a node that is both a leaf channel and a group).
func qualifyChannels(label string, schema FileSchema) error {
	qualified := make([]string, len(schema.Channels))
	byIceberg := map[string]string{} // sanitized identifier -> qualified name
	for i := range schema.Channels {
		ch := &schema.Channels[i]
		q := ch.Name
		if label != "" {
			q = label + "." + ch.Name
		}
		if n := utf8.RuneCountInString(q); n > 255 {
			return fmt.Errorf("channel %q: qualified name exceeds the 255-character channel limit (%d characters); shorten the stream label or the channel name", ch.Name, n)
		}
		iceberg := SanitizeColumn(q)
		if isReservedName(iceberg) {
			return fmt.Errorf("channel %q: qualified name %q sanitizes to reserved identifier %q, which is reserved for the message-dedup columns", ch.Name, q, iceberg)
		}
		if iceberg == "ts" {
			// The run table's fixed time column. Without this check the
			// collision surfaces later and misleadingly — a confusing
			// schema-mismatch from table evolution, or a duplicate column in
			// the CREATE TABLE. Fail here, with the real reason.
			return fmt.Errorf("channel %q: qualified name %q maps to Iceberg column %q, which is the run table's fixed time column; rename the channel", ch.Name, q, iceberg)
		}
		if prev, dup := byIceberg[iceberg]; dup {
			return fmt.Errorf("channels %q and %q sanitize to the same identifier %q; rename them so channels stay distinguishable", prev, q, iceberg)
		}
		byIceberg[iceberg] = q
		qualified[i] = q
		ch.QualifiedName = q
		ch.IcebergColumn = iceberg
	}
	// Dotted-prefix check: no qualified path may prefix another.
	for i, a := range qualified {
		for j, b := range qualified {
			if i != j && strings.HasPrefix(b, a+".") {
				return fmt.Errorf("channel %q is a dotted prefix of channel %q: the channel tree would need a node that is both a leaf and a group; rename one", a, b)
			}
		}
	}
	return nil
}

// precheckCatalogCollisions verifies the file's channels against the run's
// existing catalog BEFORE any row commits (design D3). qualifyChannels'
// per-file guards catch intra-file collisions; this catches the cross-file
// ones that would otherwise land rows before the catalog upsert's stream
// guard could reject them (an Iceberg commit is not rolled back):
//
//   - a qualified name already recorded under a DIFFERENT stream — the
//     cross-stream collision (fc1+gps1.altitude vs fc1.gps1+altitude), also
//     reachable when a plain file's dotted channel name equals a labeled
//     file's qualified name;
//   - an Iceberg column already recorded under a DIFFERENT qualified name —
//     a sanitize collision (fc1.a+b vs fc1.a-b+b) that would silently mix two
//     channels' data in one physical column;
//   - either channel's qualified name a dotted prefix of the other's — the
//     channel tree would need a node that is both a leaf and a group.
//
// Per-run serialization (design D14) means no other job for this run can
// change the catalog between this check and the upsert, so the check is
// race-free. A re-upload of the same channel (same stream, same qualified
// name) is not a collision — it updates the existing row.
func (s *Service) precheckCatalogCollisions(ctx context.Context, runID uuid.UUID, streamID uuid.UUID, schema FileSchema) error {
	existing, err := s.jobs.ListTsChannels(ctx, runID)
	if err != nil {
		return fmt.Errorf("pre-checking channel collisions: %w", err)
	}
	byQualified := make(map[string]store.TsChannel, len(existing))
	byIceberg := make(map[string]store.TsChannel, len(existing))
	for _, ch := range existing {
		byQualified[ch.QualifiedName] = ch
		byIceberg[ch.IcebergColumn] = ch
	}
	for _, ch := range schema.Channels {
		if ex, ok := byQualified[ch.QualifiedName]; ok && ex.StreamID != streamID {
			return fmt.Errorf("channel %q is already recorded in this run under a different stream: a fully qualified channel name belongs to one stream", ch.QualifiedName)
		}
		if ex, ok := byIceberg[ch.IcebergColumn]; ok && ex.QualifiedName != ch.QualifiedName {
			return fmt.Errorf("channel %q maps to Iceberg column %q, which this run already uses for channel %q: rename so each channel keeps its own column", ch.QualifiedName, ch.IcebergColumn, ex.QualifiedName)
		}
	}
	// Dotted-prefix check, both directions, against the run's existing
	// channels (the intra-file case is qualifyChannels' job).
	for _, ch := range schema.Channels {
		for _, ex := range existing {
			if strings.HasPrefix(ex.QualifiedName, ch.QualifiedName+".") {
				return fmt.Errorf("channel %q is a dotted prefix of existing channel %q in this run: the channel tree would need a node that is both a leaf and a group; rename one", ch.QualifiedName, ex.QualifiedName)
			}
			if strings.HasPrefix(ch.QualifiedName, ex.QualifiedName+".") {
				return fmt.Errorf("existing channel %q is a dotted prefix of channel %q in this run: the channel tree would need a node that is both a leaf and a group; rename one", ex.QualifiedName, ch.QualifiedName)
			}
		}
	}
	return nil
}

// createRunTableSQL builds the Iceberg DDL for a run's table: a fixed
// "ts" time column (timestamp(6) — Iceberg's timestamp storage is
// microsecond-native and the catalog reports that precision regardless of
// the declaration, so new tables declare what they actually hold), the
// reserved dedup columns when the file carries them, then one column per
// channel.
func createRunTableSQL(cfg TrinoConfig, table string, schema FileSchema) string {
	var b strings.Builder
	fmt.Fprintf(&b, "CREATE TABLE %s.%s.%s (ts timestamp(6)", cfg.Catalog, cfg.Namespace, table)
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
// staged directory. The time column's timestamp(6) declaration must match
// the staging catalog's hive.timestamp-precision (the connector rejects a
// mismatch in either direction); see the runJob staging step for the
// lockstep rationale.
func createStagingTableSQL(cfg TrinoConfig, stagingTable, bucket string, jobID uuid.UUID, schema FileSchema) string {
	var b strings.Builder
	fmt.Fprintf(&b, "CREATE TABLE %s.ingest.%s (%s timestamp(6)",
		cfg.StagingCatalog, stagingTable, trino.QuoteIdent(schema.TimeColumn))
	if schema.HasMsgID {
		fmt.Fprintf(&b, ", %s %s", trino.QuoteIdent(ReservedMsgIDColumn), ReservedColumnSQLType)
	}
	if schema.HasStreamID {
		fmt.Fprintf(&b, ", %s %s", trino.QuoteIdent(ReservedStreamIDColumn), ReservedColumnSQLType)
	}
	for _, ch := range schema.Channels {
		fmt.Fprintf(&b, ", %s %s", trino.QuoteIdent(ch.SourceColumn), ch.SQLType)
	}
	fmt.Fprintf(&b, ") WITH (external_location = 's3a://%s/%s')", bucket, UploadDir(jobID))
	return b.String()
}

// insertSQL maps the staging table's exact parquet names onto the run
// table's stable sanitized identifiers (time column: ts). Used for the
// plain-INSERT path — files without the reserved msg_id column (design
// D12: "existing behavior is unchanged for every current uploader"). The
// reserved columns never appear here: discovery's both-or-neither rule
// means a plain file carries neither, and msg_id-carrying files load via
// mergeSQL.
func insertSQL(cfg TrinoConfig, table, stagingTable string, schema FileSchema) string {
	targets := append([]string{"ts"}, channelColumns(schema)...)
	sources := append([]string{trino.QuoteIdent(schema.TimeColumn)}, channelSources(schema)...)
	return fmt.Sprintf("INSERT INTO %s.%s.%s (%s) SELECT %s FROM %s.ingest.%s",
		cfg.Catalog, cfg.Namespace, table,
		strings.Join(targets, ", "),
		strings.Join(sources, ", "),
		cfg.StagingCatalog, stagingTable)
}

// mergeSQL builds the dedup load (design D12; spike-verified on Trino 484 +
// Iceberg v2): MERGE on the (stream_id, msg_id) pair, inserting only rows
// whose pair is new — first-writer-wins, target rows are never updated. A
// NULL msg_id never matches, so those rows always insert. The Trino parser
// rejects a bare INSERT *, so the column list is explicit.
//
// The staging side keeps the exact parquet names (the staging DDL quotes
// them; the time column is the source's own name, not the run table's "ts"
// — the design's D12 sketch is schematic here, and the live check caught
// the literal reading: "Column 's.ts' cannot be resolved"). The mapping
// follows insertSQL's rule: run-table identifiers on the target side,
// quoted source names on the staging side.
func mergeSQL(cfg TrinoConfig, table, stagingTable string, schema FileSchema) string {
	targets := []string{"ts", ReservedMsgIDColumn, ReservedStreamIDColumn}
	sources := []string{
		"s." + trino.QuoteIdent(schema.TimeColumn),
		"s." + trino.QuoteIdent(ReservedMsgIDColumn),
		"s." + trino.QuoteIdent(ReservedStreamIDColumn),
	}
	for _, ch := range schema.Channels {
		targets = append(targets, ch.IcebergColumn)
		sources = append(sources, "s."+trino.QuoteIdent(ch.SourceColumn))
	}
	return fmt.Sprintf(
		"MERGE INTO %s.%s.%s t USING %s.ingest.%s s ON t.%s = s.%s AND t.%s = s.%s WHEN NOT MATCHED THEN INSERT (%s) VALUES (%s)",
		cfg.Catalog, cfg.Namespace, table,
		cfg.StagingCatalog, stagingTable,
		ReservedMsgIDColumn, trino.QuoteIdent(ReservedMsgIDColumn),
		ReservedStreamIDColumn, trino.QuoteIdent(ReservedStreamIDColumn),
		strings.Join(targets, ", "),
		strings.Join(sources, ", "))
}

// maxDuplicateKeysReported caps how many duplicate (stream_id, msg_id) keys
// a failed job's error names (design D13: "naming up to N duplicate keys");
// the count shown is bounded so a pathological chunk cannot inflate the
// job's error text past the stored bound.
const maxDuplicateKeysReported = 10

// precheckChunk runs the intra-chunk pre-checks (design D13) against the
// staging table before the MERGE load. Spike finding: MERGE evaluates
// matches against the snapshot at start — two rows sharing one new pair
// inside a single chunk would both insert. A repeated pair or a contract
// violation is a source-contract breach, so the job fails loud with the
// offending keys verbatim instead of double-ingesting silently.
func (s *Service) precheckChunk(ctx context.Context, stagingTable string) error {
	// (1) Contract violations: a row with msg_id but no stream_id has no
	// dedup key (D11: non-NULL msg_id requires non-NULL stream_id).
	contractSQL := fmt.Sprintf(
		"SELECT count(*) FROM %s.ingest.%s WHERE %s IS NOT NULL AND %s IS NULL",
		s.cfg.StagingCatalog, stagingTable,
		trino.QuoteIdent(ReservedMsgIDColumn), trino.QuoteIdent(ReservedStreamIDColumn))
	rows, err := s.sql.QueryRows(ctx, contractSQL)
	if err != nil {
		return fmt.Errorf("pre-checking the msg_id/stream_id contract: %w", err)
	}
	if len(rows) != 1 || len(rows[0]) != 1 {
		return fmt.Errorf("pre-checking the msg_id/stream_id contract: unexpected result shape %v", rows)
	}
	violations, ok := rows[0][0].(int64)
	if !ok {
		return fmt.Errorf("pre-checking the msg_id/stream_id contract: unexpected count type %T", rows[0][0])
	}
	if violations > 0 {
		return fmt.Errorf("%d row(s) carry %s without %s: the dedup key is the (%s, %s) pair — every message id needs a stream",
			violations, ReservedMsgIDColumn, ReservedStreamIDColumn,
			ReservedStreamIDColumn, ReservedMsgIDColumn)
	}

	// (2) Duplicate pairs within the chunk. NULL-msg_id rows are excluded:
	// they always insert and are never deduped (and a NULL stream_id with
	// a NULL msg_id is likewise not a dedup key).
	dupsSQL := fmt.Sprintf(
		"SELECT %s, %s, count(*) FROM %s.ingest.%s WHERE %s IS NOT NULL AND %s IS NOT NULL GROUP BY %s, %s HAVING count(*) > 1 ORDER BY %s, %s LIMIT %d",
		trino.QuoteIdent(ReservedStreamIDColumn), trino.QuoteIdent(ReservedMsgIDColumn),
		s.cfg.StagingCatalog, stagingTable,
		trino.QuoteIdent(ReservedMsgIDColumn), trino.QuoteIdent(ReservedStreamIDColumn),
		trino.QuoteIdent(ReservedStreamIDColumn), trino.QuoteIdent(ReservedMsgIDColumn),
		trino.QuoteIdent(ReservedStreamIDColumn), trino.QuoteIdent(ReservedMsgIDColumn),
		maxDuplicateKeysReported)
	rows, err = s.sql.QueryRows(ctx, dupsSQL)
	if err != nil {
		return fmt.Errorf("pre-checking for duplicate (%s, %s) pairs: %w",
			ReservedStreamIDColumn, ReservedMsgIDColumn, err)
	}
	if len(rows) == 0 {
		return nil
	}
	keys := make([]string, 0, len(rows))
	for _, r := range rows {
		if len(r) != 3 {
			return fmt.Errorf("pre-checking for duplicate pairs: unexpected result shape %v", r)
		}
		stream, streamOK := r[0].(string)
		msg, msgOK := r[1].(string)
		n, nOK := r[2].(int64)
		if !streamOK || !msgOK || !nOK {
			return fmt.Errorf("pre-checking for duplicate pairs: unexpected row types %T/%T/%T", r[0], r[1], r[2])
		}
		keys = append(keys, fmt.Sprintf("(%q, %q) x%d", stream, msg, n))
	}
	more := ""
	if len(keys) == maxDuplicateKeysReported {
		more = fmt.Sprintf("; showing the first %d, there may be more", maxDuplicateKeysReported)
	}
	return fmt.Errorf("duplicate (%s, %s) pairs within one chunk%s: %s — a repeated pair inside a single upload is a source-contract violation",
		ReservedStreamIDColumn, ReservedMsgIDColumn, more, strings.Join(keys, ", "))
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
		srcs[i] = trino.QuoteIdent(ch.SourceColumn)
	}
	return srcs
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
