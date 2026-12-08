package store

import (
	"context"

	"github.com/google/uuid"
)

// streamColumns is the shared projection for stream reads without the
// channel count; the order matches scanStream.
const streamColumns = `stream_id, run_id, label, created_at, updated_at`

func scanStream(scan func(dest ...any) error) (Stream, error) {
	var s Stream
	if err := scan(&s.ID, &s.RunID, &s.Label, &s.CreatedAt, &s.UpdatedAt); err != nil {
		return Stream{}, mapErr(err)
	}
	return s, nil
}

// ResolveStream gets or creates the run's stream with the given label, keyed
// on the (run_id, label) unique pair. A repeat resolve returns the existing
// row untouched (created_at/updated_at preserved) — resolving is a lookup,
// not a mutation. ErrNotFound if the run does not exist (foreign key).
func (p *Postgres) ResolveStream(ctx context.Context, runID uuid.UUID, label string) (Stream, error) {
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_streams (run_id, label)
		 VALUES ($1, $2)
		 ON CONFLICT (run_id, label) DO UPDATE SET label = EXCLUDED.label
		 RETURNING `+streamColumns,
		runID, label)
	return scanStream(row.Scan)
}

// ListStreams returns a run's streams ordered by label — the implicit ” stream
// sorts first — each with the count of its channels (a grouped LEFT JOIN, so
// one query feeds the tree's stream level and the GraphQL channelCount).
// Streams with no channels are not listed (design D5's error path): a failed
// ingest can leave a stream row behind — ResolveStream runs before the file's
// channels register — and the tree must not grow empty stream nodes. An
// unknown run yields an empty list, not an error.
func (p *Postgres) ListStreams(ctx context.Context, runID uuid.UUID) ([]Stream, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT s.stream_id, s.run_id, s.label, s.created_at, s.updated_at,
		        count(c.channel_id)::int AS channel_count
		 FROM redata_streams s
		 LEFT JOIN redata_ts_channels c ON c.stream_id = s.stream_id
		 WHERE s.run_id = $1
		 GROUP BY s.stream_id, s.run_id, s.label, s.created_at, s.updated_at
		 HAVING count(c.channel_id) > 0
		 ORDER BY s.label`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var streams []Stream
	for rows.Next() {
		var s Stream
		if err := rows.Scan(&s.ID, &s.RunID, &s.Label, &s.CreatedAt, &s.UpdatedAt, &s.ChannelCount); err != nil {
			return nil, mapErr(err)
		}
		streams = append(streams, s)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return streams, nil
}
