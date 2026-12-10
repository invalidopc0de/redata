package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// tsChannelColumns is the shared projection for channel reads; the order
// matches scanTsChannel.
const tsChannelColumns = `channel_id, run_id, stream_id, name, qualified_name, unit,
	source_column, iceberg_column, value_type, metadata, row_count, ts_min, ts_max,
	sample_rate_hz, delta_mean_ns, delta_stddev_ns, quantization_step,
	stats_row_count, stats_ts_max, stats_computed_at,
	created_at, updated_at`

// ingestJobColumns is the shared projection for ingest job reads; the order
// matches scanIngestJob.
const ingestJobColumns = `ingest_id, run_id, filename, size_bytes, status, error,
	channel_count, time_column, deduplicated_rows, chunk_id, session_id, created_at, updated_at`

func scanTsChannel(scan func(dest ...any) error) (TsChannel, error) {
	var ch TsChannel
	if err := scan(&ch.ID, &ch.RunID, &ch.StreamID, &ch.Name, &ch.QualifiedName,
		&ch.Unit, &ch.SourceColumn, &ch.IcebergColumn, &ch.ValueType,
		&ch.Metadata, &ch.RowCount, &ch.TsMin, &ch.TsMax, &ch.SampleRateHz,
		&ch.DeltaMeanNs, &ch.DeltaStddevNs, &ch.QuantizationStep,
		&ch.StatsRowCount, &ch.StatsTsMax, &ch.StatsComputedAt, &ch.CreatedAt,
		&ch.UpdatedAt); err != nil {
		return TsChannel{}, mapErr(err)
	}
	return ch, nil
}

// nullableString maps the empty "no type" input onto SQL NULL: the column
// stores NULL for "not recorded" (legacy channels, callers without a
// type), and an empty string would be a third, distinct state nobody
// reads. The pipeline always passes the discovered type.
func nullableString(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func scanIngestJob(scan func(dest ...any) error) (IngestJob, error) {
	var (
		job    IngestJob
		status string
	)
	if err := scan(&job.ID, &job.RunID, &job.Filename, &job.SizeBytes, &status,
		&job.Error, &job.ChannelCount, &job.TimeColumn, &job.DeduplicatedRows,
		&job.ChunkID, &job.SessionID, &job.CreatedAt, &job.UpdatedAt); err != nil {
		return IngestJob{}, mapErr(err)
	}
	job.Status = IngestJobStatus(status)
	return job, nil
}

// UpsertTsChannel inserts or updates (on run_id + qualified_name) a channel's
// metadata from an ingested file's footer statistics. Stats accumulate across
// uploads — row_count sums, the ts range unions (Postgres LEAST/GREATEST skip
// NULLs, so a first-side NULL simply takes the new value) — so a run's channels
// table describes ALL of the run's landed data: multi-chunk store-and-forward
// runs show cumulative totals, not the last chunk's. Metadata (unit,
// source/iceberg column, the metadata object) is last-writer-wins; a nil
// metadata input stores as the column's '{}' default. ErrNotFound if the
// run does not exist (foreign key).
//
// The conflict target is the qualified name, so two streams may each carry an
// "altitude" channel (distinct qualified names). The DO UPDATE is guarded on
// the stream matching: a re-upload of the same channel updates it, but a
// qualified name that already exists in the run under a DIFFERENT stream is a
// collision — the guard rejects the update (no rows come back) and the call
// fails loud rather than silently merging one stream's data into another's
// channel.
//
// The stats columns (design D9) are deliberately untouched: a re-upload
// changes row_count/ts_max, which is exactly the stats cache key — the
// persisted estimates stay until the next stats read notices the key
// mismatch and recomputes.
func (p *Postgres) UpsertTsChannel(ctx context.Context, in TsChannelUpsert) (TsChannel, error) {
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_ts_channels
		 (run_id, stream_id, name, qualified_name, unit, source_column, iceberg_column, value_type, metadata, row_count, ts_min, ts_max)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::jsonb, '{}'::jsonb), $10, $11, $12)
		 ON CONFLICT (run_id, qualified_name) DO UPDATE SET
		  unit = EXCLUDED.unit,
		  source_column = EXCLUDED.source_column,
		  iceberg_column = EXCLUDED.iceberg_column,
		  value_type = EXCLUDED.value_type,
		  metadata = EXCLUDED.metadata,
		  row_count = COALESCE(redata_ts_channels.row_count, 0) + COALESCE(EXCLUDED.row_count, 0),
		  ts_min = LEAST(redata_ts_channels.ts_min, EXCLUDED.ts_min),
		  ts_max = GREATEST(redata_ts_channels.ts_max, EXCLUDED.ts_max),
		  updated_at = now()
		 WHERE redata_ts_channels.stream_id = EXCLUDED.stream_id
		 RETURNING `+tsChannelColumns,
		in.RunID, in.StreamID, in.Name, in.QualifiedName, in.Unit, in.SourceColumn,
		in.IcebergColumn, nullableString(in.ValueType), in.Metadata, in.RowCount,
		in.TsMin, in.TsMax)
	var ch TsChannel
	if err := row.Scan(&ch.ID, &ch.RunID, &ch.StreamID, &ch.Name, &ch.QualifiedName,
		&ch.Unit, &ch.SourceColumn, &ch.IcebergColumn, &ch.ValueType,
		&ch.Metadata, &ch.RowCount, &ch.TsMin, &ch.TsMax, &ch.SampleRateHz,
		&ch.DeltaMeanNs, &ch.DeltaStddevNs, &ch.QuantizationStep,
		&ch.StatsRowCount, &ch.StatsTsMax, &ch.StatsComputedAt, &ch.CreatedAt,
		&ch.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return TsChannel{}, fmt.Errorf("qualified name %q already exists in this run under a different stream: the fully qualified channel name must be unique per run", in.QualifiedName)
		}
		return TsChannel{}, mapErr(err)
	}
	return ch, nil
}

// ListTsChannels returns a run's channels ordered by name. An unknown run
// yields an empty list, not an error (same convention as ListProperties).
func (p *Postgres) ListTsChannels(ctx context.Context, runID uuid.UUID) ([]TsChannel, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+tsChannelColumns+`
		 FROM redata_ts_channels
		 WHERE run_id = $1
		 ORDER BY name`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var channels []TsChannel
	for rows.Next() {
		ch, err := scanTsChannel(rows.Scan)
		if err != nil {
			return nil, err
		}
		channels = append(channels, ch)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return channels, nil
}

// ListTsChannelsByStream returns one stream's channels ordered by name — the
// tree's lazy-load when a stream node expands. An unknown run or stream yields
// an empty list, not an error (same convention as ListTsChannels).
func (p *Postgres) ListTsChannelsByStream(ctx context.Context, runID uuid.UUID, streamID uuid.UUID) ([]TsChannel, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+tsChannelColumns+`
		 FROM redata_ts_channels
		 WHERE run_id = $1 AND stream_id = $2
		 ORDER BY name`, runID, streamID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var channels []TsChannel
	for rows.Next() {
		ch, err := scanTsChannel(rows.Scan)
		if err != nil {
			return nil, err
		}
		channels = append(channels, ch)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return channels, nil
}

// GetTsChannel returns one channel by id. ErrNotFound if missing.
func (p *Postgres) GetTsChannel(ctx context.Context, id uuid.UUID) (TsChannel, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+tsChannelColumns+` FROM redata_ts_channels WHERE channel_id = $1`, id)
	return scanTsChannel(row.Scan)
}

// UpdateTsChannelStats persists a channel's computed stats and cache key
// (design D9), stamping stats_computed_at. The estimates are applied
// verbatim — a nil clears (the computation decided the value is unsupported,
// e.g. a single-sample channel), which is what keeps "null means not
// computed or unsupported" honest across recomputations. ErrNotFound if
// missing.
func (p *Postgres) UpdateTsChannelStats(ctx context.Context, id uuid.UUID, st TsChannelStats) (TsChannel, error) {
	row := p.pool.QueryRow(ctx,
		`UPDATE redata_ts_channels
		 SET sample_rate_hz = $2,
		     delta_mean_ns = $3,
		     delta_stddev_ns = $4,
		     quantization_step = $5,
		     stats_row_count = $6,
		     stats_ts_max = $7,
		     stats_computed_at = now(),
		     updated_at = now()
		 WHERE channel_id = $1
		 RETURNING `+tsChannelColumns,
		id, st.SampleRateHz, st.DeltaMeanNs, st.DeltaStddevNs, st.QuantizationStep,
		st.RowCount, st.TsMax)
	return scanTsChannel(row.Scan)
}

// scanTsChannelWithRun scans one row of the GetTsChannelsByIDs projection:
// the channel columns plus the run's name.
func scanTsChannelWithRun(scan func(dest ...any) error) (TsChannelWithRun, error) {
	var chw TsChannelWithRun
	if err := scan(&chw.ID, &chw.RunID, &chw.Name, &chw.Unit, &chw.SourceColumn,
		&chw.IcebergColumn, &chw.RowCount, &chw.TsMin, &chw.TsMax,
		&chw.CreatedAt, &chw.UpdatedAt, &chw.RunName); err != nil {
		return TsChannelWithRun{}, mapErr(err)
	}
	return chw, nil
}

// GetTsChannelsByIDs resolves channel ids to catalog rows with their run
// names (plot capture freezes these). One query joins the channel catalog
// with the runs; found channels come back in the input ids' order, and ids
// matching no channel are reported in missing (input order, deduplicated)
// so the caller can name every missing id in one error.
func (p *Postgres) GetTsChannelsByIDs(ctx context.Context, ids []uuid.UUID) ([]TsChannelWithRun, []uuid.UUID, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT c.channel_id, c.run_id, c.name, c.unit, c.source_column,
		        c.iceberg_column, c.row_count, c.ts_min, c.ts_max, c.created_at, c.updated_at, r.name
		 FROM redata_ts_channels c
		 JOIN redata_runs r ON r.run_id = c.run_id
		 WHERE c.channel_id = ANY($1)
		 ORDER BY array_position($1, c.channel_id)`, ids)
	if err != nil {
		return nil, nil, mapErr(err)
	}
	defer rows.Close()

	channels := make([]TsChannelWithRun, 0, len(ids))
	found := make(map[uuid.UUID]bool, len(ids))
	for rows.Next() {
		chw, err := scanTsChannelWithRun(rows.Scan)
		if err != nil {
			return nil, nil, err
		}
		found[chw.ID] = true
		channels = append(channels, chw)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, mapErr(err)
	}

	var missing []uuid.UUID
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if !found[id] && !seen[id] {
			seen[id] = true
			missing = append(missing, id)
		}
	}
	return channels, missing, nil
}

// CreateIngestJob inserts a job in status received. A unique violation on
// chunk_id means a concurrent or retried flush already created the job: the
// existing one is returned with created=false so the upload handler can
// answer 200 instead of 202 (design D11). ErrNotFound if the run does not
// exist.
//
// A FAILED job is the exception: the client retried the same chunk after a
// transient failure, so the row is revived in place (status received, error
// cleared) and returned with created=true — store-and-forward retries must
// be able to succeed after a failure, not deadlock against a dead row.
func (p *Postgres) CreateIngestJob(ctx context.Context, in IngestJobCreate) (IngestJob, bool, error) {
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_ts_ingests
		 (run_id, filename, size_bytes, status, time_column, chunk_id, session_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 RETURNING `+ingestJobColumns,
		in.RunID, in.Filename, in.SizeBytes, string(IngestStatusReceived),
		in.TimeColumn, in.ChunkID, in.SessionID)
	job, err := scanIngestJob(row.Scan)
	if err == nil {
		return job, true, nil
	}

	// mapErr folds the driver error into the sentinel, so this checks
	// ErrAlreadyExists rather than the pg error code.
	if in.ChunkID != nil && errors.Is(err, ErrAlreadyExists) {
		if existing, gerr := p.GetIngestJobByChunkID(ctx, *in.ChunkID); gerr == nil {
			// chunk_id is globally unique: an id belonging to another run
			// is a client error, not a dedup hit — returning the other
			// run's job would silently drop this run's data.
			if existing.RunID != in.RunID {
				return IngestJob{}, false, fmt.Errorf("chunk_id %s belongs to run %s: %w", existing.ID, existing.RunID, ErrChunkConflict)
			}
			if existing.Status == IngestStatusFailed {
				if revived, uerr := p.UpdateIngestJobStatus(ctx, existing.ID, IngestJobUpdate{
					Status: IngestStatusReceived,
				}); uerr == nil {
					return revived, true, nil
				}
			}
			return existing, false, nil
		}
	}
	return IngestJob{}, false, err
}

// GetIngestJob returns one job. ErrNotFound if missing.
func (p *Postgres) GetIngestJob(ctx context.Context, id uuid.UUID) (IngestJob, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+ingestJobColumns+` FROM redata_ts_ingests WHERE ingest_id = $1`, id)
	return scanIngestJob(row.Scan)
}

// GetIngestJobByChunkID returns the job for a chunk id. ErrNotFound if
// unknown.
func (p *Postgres) GetIngestJobByChunkID(ctx context.Context, chunkID uuid.UUID) (IngestJob, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+ingestJobColumns+` FROM redata_ts_ingests WHERE chunk_id = $1`, chunkID)
	return scanIngestJob(row.Scan)
}

// ListIngestJobs returns a run's jobs newest first (created_at DESC, then
// ingest_id DESC for a deterministic tiebreak).
func (p *Postgres) ListIngestJobs(ctx context.Context, runID uuid.UUID) ([]IngestJob, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+ingestJobColumns+`
		 FROM redata_ts_ingests
		 WHERE run_id = $1
		 ORDER BY created_at DESC, ingest_id DESC`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var jobs []IngestJob
	for rows.Next() {
		job, err := scanIngestJob(rows.Scan)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return jobs, nil
}

// UpdateIngestJobStatus moves a job to a new status. The update's Error is
// applied verbatim (nil clears any previous error — a fresh ingesting
// transition should not carry a stale one); ChannelCount and TimeColumn are
// preserved when nil. ErrNotFound if missing.
func (p *Postgres) UpdateIngestJobStatus(ctx context.Context, id uuid.UUID, up IngestJobUpdate) (IngestJob, error) {
	row := p.pool.QueryRow(ctx,
		`UPDATE redata_ts_ingests
		 SET status = $2,
		     error = $3,
		     channel_count = COALESCE($4, channel_count),
		     time_column = COALESCE($5, time_column),
		     deduplicated_rows = COALESCE($6, deduplicated_rows),
		     updated_at = now()
		 WHERE ingest_id = $1
		 RETURNING `+ingestJobColumns,
		id, string(up.Status), up.Error, up.ChannelCount, up.TimeColumn, up.DeduplicatedRows)
	return scanIngestJob(row.Scan)
}

// DeleteIngestJob removes a job row. The upload handler uses it to roll
// back a job when staging its file fails: nothing else references the job,
// and the client's chunk retry starts clean. ErrNotFound if missing.
func (p *Postgres) DeleteIngestJob(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx, `DELETE FROM redata_ts_ingests WHERE ingest_id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkInterruptedJobs fails every job left in received/ingesting. A restart
// cannot safely resume them: the pipeline does not checkpoint mid-load, so
// the operator re-uploads. For msg_id-carrying files the re-upload is
// data-safe — MERGE dedup (design D12) drops the rows that already
// committed; for plain files (no msg_id) a re-upload after a partially
// committed load would duplicate data (v1 has no dedup beyond chunk_id).
func (p *Postgres) MarkInterruptedJobs(ctx context.Context) (int, error) {
	tag, err := p.pool.Exec(ctx,
		`UPDATE redata_ts_ingests
		 SET status = $1,
		     error = 'interrupted by server restart; re-upload',
		     updated_at = now()
		 WHERE status IN ($2, $3)`,
		string(IngestStatusFailed), string(IngestStatusReceived), string(IngestStatusIngesting))
	if err != nil {
		return 0, mapErr(err)
	}
	return int(tag.RowsAffected()), nil
}
