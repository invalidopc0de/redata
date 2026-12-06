// Package series implements the plot-query path (design D5): given channel
// ids and a time range, it builds one bucketed AVG query per plot over the
// runs' Iceberg tables, runs it through Trino, and assembles a dense grid —
// the full bucket axis per channel with nulls where a bucket holds no
// samples — that clients (dygraphs) render gaps natively.
//
// Literal safety: every value interpolated into SQL is a validated UUID, a
// run-table name derived from one, a sanitized Iceberg identifier, or a
// number/timestamp formatted from a parsed time.Time — no client string ever
// reaches the SQL raw.
//
// Time semantics: the runs' Iceberg "ts" column is a naive timestamp whose
// wall clock is UTC (the pipeline stores parquet timestamps as-is). Bucketing
// pins that wall clock to UTC with with_timezone(ts, 'UTC') before
// to_unixtime(), so the epoch arithmetic is independent of the Trino session
// time zone and matches the Go-side grid anchor (parsed from an RFC3339 UTC
// instant).
package series

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// Clamp rules (design D5): buckets default 1200 and clamp to 1..10000; a
// query carries at most MaxChannels channels — each is one UNION ALL branch,
// so the bound keeps the generated SQL (and its plan) bounded. Exceeding the
// channel bound is a request error, not a silent truncation: dropping
// plotted channels would confuse the UI.
const (
	DefaultBuckets = 1200
	MaxBuckets     = 10000
	MaxChannels    = 20
)

// ClampBuckets applies the package's bucket rules (design D5): values below
// 1 clamp to 1, values above MaxBuckets clamp to MaxBuckets — clamped rather
// than reset to the default, so a client asking for 50000 buckets wants "as
// much resolution as possible", not the default. Shared with plot-snapshot
// capture (design D10) so the open-time re-query is identical to what was
// captured — one source of truth (review round 1, CR-1-3).
func ClampBuckets(buckets int) int {
	if buckets < 1 {
		buckets = 1
	}
	if buckets > MaxBuckets {
		buckets = MaxBuckets
	}
	return buckets
}

// tsLayout is Trino's TIMESTAMP literal format; values come from parsed
// time.Time, so only digits, dashes, colons, dots and spaces can appear.
const tsLayout = "2006-01-02 15:04:05.000000"

// Reader is the query-engine slice this package needs: run one query and
// return its rows (each row's columns as driver-decoded Go values).
type Reader interface {
	QueryRows(ctx context.Context, query string) ([][]any, error)
}

// Config names the Iceberg catalog/namespace plot tables live in.
type Config struct {
	Catalog   string // e.g. "iceberg"
	Namespace string // e.g. "telemetry"
}

// InvalidError marks request-caused failures (bad ids, range, clamps). The
// resolver passes those through to the client; anything else is a server-side
// failure and is logged, not leaked.
type InvalidError struct {
	Msg string
}

func (e *InvalidError) Error() string { return e.Msg }

func invalidf(format string, args ...any) error {
	return &InvalidError{Msg: fmt.Sprintf(format, args...)}
}

// Result is one channel's downsampled series: Timestamps is the complete
// bucket axis (Unix epoch seconds, ascending); Values has the same length
// with nil where the bucket holds no samples.
type Result struct {
	Channel    store.TsChannel
	Timestamps []float64
	Values     []*float64
}

// Service runs plot queries. It depends on the channel store (to resolve
// plot ids into run/table/column metadata) and a Trino reader.
type Service struct {
	channels store.TsChannelStore
	reader   Reader
	cfg      Config
}

// NewService builds the plot-query service.
func NewService(channels store.TsChannelStore, reader Reader, cfg Config) *Service {
	return &Service{channels: channels, reader: reader, cfg: cfg}
}

// Query resolves channelIDs (duplicates dropped, order preserved), validates
// and clamps the range/buckets, runs one bucketed query, and returns one
// dense grid per channel in the input order.
func (s *Service) Query(ctx context.Context, channelIDs []uuid.UUID, from, to time.Time, buckets int) ([]Result, error) {
	if len(channelIDs) == 0 {
		return nil, invalidf("channelIds must not be empty")
	}
	if len(channelIDs) > MaxChannels {
		return nil, invalidf("too many channels: at most %d per series query", MaxChannels)
	}
	if !from.Before(to) {
		return nil, invalidf("from must be before to")
	}
	// Clamp to the documented range (design D5 / schema: "clamped
	// server-side to 1..10000") rather than resetting to the default.
	buckets = ClampBuckets(buckets)

	refs, err := s.resolve(ctx, channelIDs)
	if err != nil {
		return nil, err
	}

	rows, err := s.reader.QueryRows(ctx, BuildSQL(s.cfg, refs, from, to, buckets))
	if err != nil {
		return nil, err
	}
	return Assemble(refs, rows, from, to, buckets)
}

// resolve loads each channel's metadata, rejecting unknown ids up front so a
// typo surfaces as a clear error instead of a silently missing series.
func (s *Service) resolve(ctx context.Context, channelIDs []uuid.UUID) ([]ChannelRef, error) {
	refs := make([]ChannelRef, 0, len(channelIDs))
	seen := make(map[uuid.UUID]bool, len(channelIDs))
	for _, id := range channelIDs {
		if seen[id] {
			continue
		}
		ch, err := s.channels.GetTsChannel(ctx, id)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, invalidf("channel not found: %s", id)
			}
			return nil, err
		}
		seen[id] = true
		refs = append(refs, ChannelRef{Channel: ch})
	}
	return refs, nil
}

// ChannelRef is one plotted channel with its resolved metadata.
type ChannelRef struct {
	Channel store.TsChannel
}

// BucketSeconds is one downsample bucket's width in whole seconds:
// ceil(span/buckets), floored at 1.
func BucketSeconds(from, to time.Time, buckets int) int {
	n := int(math.Ceil(to.Sub(from).Seconds() / float64(buckets)))
	if n < 1 {
		n = 1
	}
	return n
}

// BuildSQL assembles the single query for a plot: one UNION ALL branch per
// channel over its run's Iceberg table, bucketed epoch-seconds AVG per
// channel. Value columns are cast to double: trino-go-client decodes Trino
// "decimal" as a string (and integer columns as int64), while Assemble only
// accepts float64/null — without the cast, plotting a decimal channel fails
// with an internal error. The cast also unifies the UNION ALL branch types
// when one query mixes decimal, integer, and double channels. See package
// docs for the literal-safety rules.
func BuildSQL(cfg Config, refs []ChannelRef, from, to time.Time, buckets int) string {
	bucketSec := BucketSeconds(from, to, buckets)
	fromLit := timestampLiteral(from)
	toLit := timestampLiteral(to)

	branches := make([]string, 0, len(refs))
	for _, ref := range refs {
		table := fmt.Sprintf("%s.%s.%s", cfg.Catalog, cfg.Namespace, ingest.RunTableName(ref.Channel.RunID))
		branches = append(branches, fmt.Sprintf(
			"SELECT %s AS channel_id, floor(to_unixtime(with_timezone(ts, 'UTC')) / %d) * %d AS bucket, cast(%s AS double) AS val "+
				"FROM %s WHERE ts >= TIMESTAMP '%s' AND ts < TIMESTAMP '%s'",
			uuidLiteral(ref.Channel.ID), bucketSec, bucketSec,
			quoteIdent(ref.Channel.IcebergColumn), table, fromLit, toLit))
	}
	return "SELECT channel_id, bucket, avg(val) AS val FROM (" +
		strings.Join(branches, " UNION ALL ") +
		") GROUP BY channel_id, bucket ORDER BY channel_id, bucket"
}

// Assemble densifies query rows into one Result per ref: the bucket axis is
// anchored to the first bucket boundary at or before `from`, and every row's
// bucket is placed by its offset from that anchor. Buckets outside the axis
// mean the query and the grid disagree — a bug, surfaced as an error rather
// than silently dropped.
func Assemble(refs []ChannelRef, rows [][]any, from, to time.Time, buckets int) ([]Result, error) {
	bucketSec := BucketSeconds(from, to, buckets)
	// Full-precision epoch seconds (ms — the data's precision ceiling and
	// the literals' rendering): truncating `to` to whole seconds here while
	// the SQL predicate uses the full-precision literal lets a row just
	// below `to` land in a bucket the grid says cannot exist, surfacing as
	// a spurious "bucket falls outside the requested grid" error.
	fromSec := float64(from.UnixMilli()) / 1000
	toSec := float64(to.UnixMilli()) / 1000
	anchor := math.Floor(fromSec/float64(bucketSec)) * float64(bucketSec)
	// Buckets starting before `to`; the +1 guard covers an empty result.
	count := int(math.Ceil((toSec - anchor) / float64(bucketSec)))
	if count < 1 {
		count = 1
	}

	results := make([]Result, len(refs))
	index := make(map[uuid.UUID]int, len(refs))
	for i, ref := range refs {
		index[ref.Channel.ID] = i
		res := Result{
			Channel:    ref.Channel,
			Timestamps: make([]float64, count),
			Values:     make([]*float64, count),
		}
		for j := range res.Timestamps {
			res.Timestamps[j] = anchor + float64(j)*float64(bucketSec)
		}
		results[i] = res
	}

	for _, row := range rows {
		if len(row) != 3 {
			return nil, fmt.Errorf("series row has %d columns, want 3", len(row))
		}
		id, ok := row[0].(string)
		if !ok {
			return nil, fmt.Errorf("series row channel_id is %T, want string", row[0])
		}
		chID, err := uuid.Parse(id)
		if err != nil {
			return nil, fmt.Errorf("series row channel_id %q is not a UUID: %w", id, err)
		}
		pos, ok := index[chID]
		if !ok {
			return nil, fmt.Errorf("series returned unexpected channel %q", id)
		}
		bucket, ok := row[1].(float64)
		if !ok {
			return nil, fmt.Errorf("series row bucket is %T, want a number", row[1])
		}
		var val *float64
		switch v := row[2].(type) {
		case float64:
			val = &v
		case nil:
			// all-NULL bucket: avg() over no samples
		default:
			return nil, fmt.Errorf("series row value is %T, want float or null", row[2])
		}
		grid := int(math.Round((bucket - anchor) / float64(bucketSec)))
		if grid < 0 || grid >= count {
			return nil, fmt.Errorf("series bucket %v falls outside the requested grid", bucket)
		}
		results[pos].Values[grid] = val
	}
	return results, nil
}

// timestampLiteral renders a parsed time as a Trino TIMESTAMP literal in UTC
// wall clock — matching how Iceberg stores the pipeline's timestamp column.
func timestampLiteral(t time.Time) string {
	return t.UTC().Format(tsLayout)
}

// uuidLiteral quotes a channel id. The value is a parsed UUID re-rendered
// through String(), so the literal can only contain hex and dashes.
func uuidLiteral(id uuid.UUID) string {
	return "'" + id.String() + "'"
}

// quoteIdent quotes a Trino identifier (double quotes, embedded quotes
// doubled). Iceberg columns are sanitized identifiers; quoting is the
// belt-and-braces form.
func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}
