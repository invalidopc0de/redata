// Package series implements the plot-query path (design D5; plot-resolution
// D2/D3): given channel ids and a time range, it builds one bucketed query
// per plot over the runs' Iceberg tables, runs it through Trino, and
// assembles a dense grid — the full bucket axis per channel with nulls where
// a bucket holds no samples — that clients (dygraphs) render gaps natively.
// Buckets are microsecond-wide (the storage-precision floor: it replaced the
// whole-second floor, then the millisecond floor as ingest precision rose)
// and carry a min/avg/max envelope: avg is the centerline the wire's
// `values` has always carried, min/max bound it. The bucket axis renders
// twice: `timestamps` as epoch-seconds floats (the render unit) and
// `timestampsUs` as the same axis in exact integer epoch-microseconds.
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
// bucket axis (Unix epoch seconds, microsecond-anchored, ascending) and TimestampsUs
// the same axis as exact integer epoch-microseconds — float64 carries
// integers below 2^53 exactly (through year 2255), and Timestamps is these
// values divided by 10^6, so the two fields never disagree. Values,
// ValuesMin, and ValuesMax carry the same length — the per-bucket avg, min,
// and max — with nil where the bucket holds no samples. Empty buckets are
// null in all three arrays; non-empty buckets satisfy min <= avg <= max.
type Result struct {
	Channel      store.TsChannel
	Timestamps   []float64
	TimestampsUs []float64
	Values       []*float64
	ValuesMin    []*float64
	ValuesMax    []*float64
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

// BucketMicroseconds is one downsample bucket's width in whole
// microseconds: ceil(span_us / buckets), floored at 1 — the
// storage-precision floor (REQ-data.us-precision), which replaced the
// millisecond floor (and before it, whole seconds) as ingest precision
// rose. The MaxBuckets clamp bounds the finest bucket at span/10000.
func BucketMicroseconds(from, to time.Time, buckets int) int {
	spanUs := to.Sub(from).Microseconds()
	n := int(math.Ceil(float64(spanUs) / float64(buckets)))
	if n < 1 {
		n = 1
	}
	return n
}

// BuildSQL assembles the single query for a plot: one UNION ALL branch per
// channel over its run's Iceberg table, bucketed at microsecond granularity
// with a min/avg/max envelope per channel. The bucket term extends the
// spike-verified millisecond expression (design plot-resolution D2) by the
// same scale: epoch seconds times 10^6, floor by the integer-microsecond
// bucket width, rescale back — a microsecond-anchored epoch-seconds float,
// the wire unit unchanged. The boundary-error budget: to_unixtime's
// half-ulp at ~1.8e9 s is about 0.244 microseconds after the scaling, plus
// product rounding — worst case below the 0.5-microsecond assignment-flip
// threshold, the same error class as the ms expression proportionally
// tighter (timestamp-precision design D5; the expression is live-verified
// against known timestamps before merge). Value
// columns are cast to double: trino-go-client decodes Trino "decimal" as a
// string (and integer columns as int64), while Assemble only accepts
// float64/null — without the cast, plotting a decimal channel fails with an
// internal error. The cast also unifies the UNION ALL branch types when one
// query mixes decimal, integer, and double channels. See package docs for
// the literal-safety rules.
func BuildSQL(cfg Config, refs []ChannelRef, from, to time.Time, buckets int) string {
	bucketUs := BucketMicroseconds(from, to, buckets)
	fromLit := timestampLiteral(from)
	toLit := timestampLiteral(to)

	branches := make([]string, 0, len(refs))
	for _, ref := range refs {
		table := fmt.Sprintf("%s.%s.%s", cfg.Catalog, cfg.Namespace, ingest.RunTableName(ref.Channel.RunID))
		branches = append(branches, fmt.Sprintf(
			"SELECT %s AS channel_id, floor(to_unixtime(with_timezone(ts, 'UTC')) * 1000000 / %d) * %d / 1000000.0 AS bucket, "+
				"cast(%s AS double) AS val "+
				"FROM %s WHERE ts >= TIMESTAMP '%s' AND ts < TIMESTAMP '%s'",
			uuidLiteral(ref.Channel.ID), bucketUs, bucketUs,
			quoteIdent(ref.Channel.IcebergColumn), table, fromLit, toLit))
	}
	return "SELECT channel_id, bucket, min(val) AS val_min, avg(val) AS val_avg, max(val) AS val_max FROM (" +
		strings.Join(branches, " UNION ALL ") +
		") GROUP BY channel_id, bucket ORDER BY channel_id, bucket"
}

// Assemble densifies query rows into one Result per ref: the bucket axis is
// anchored to the first bucket boundary at or before `from`, and every row's
// bucket is placed by its offset from that anchor. Each row carries
// (channel, bucket, min, avg, max). Buckets outside the axis mean the query
// and the grid disagree — a bug, surfaced as an error rather than silently
// dropped.
func Assemble(refs []ChannelRef, rows [][]any, from, to time.Time, buckets int) ([]Result, error) {
	bucketUs := BucketMicroseconds(from, to, buckets)
	// Full-precision epoch microseconds — the data's precision ceiling and
	// the literals' rendering — and integer-microsecond bucket arithmetic throughout:
	// truncating `to` while the SQL predicate uses the full-precision literal
	// lets a row just below `to` land in a bucket the grid says cannot exist,
	// surfacing as a spurious "bucket falls outside the requested grid"
	// error. The wire renders the axis twice: these integer microseconds as
	// exact epoch-microseconds (timestampsUs) and divided by 10^6 as epoch seconds
	// (timestamps).
	anchorUs := int64(math.Floor(float64(from.UnixMicro())/float64(bucketUs))) * int64(bucketUs)
	// Buckets starting before `to`; the +1 guard covers an empty result.
	count := int(math.Ceil(float64(to.UnixMicro()-anchorUs) / float64(bucketUs)))
	if count < 1 {
		count = 1
	}

	results := make([]Result, len(refs))
	index := make(map[uuid.UUID]int, len(refs))
	for i, ref := range refs {
		index[ref.Channel.ID] = i
		res := Result{
			Channel:      ref.Channel,
			Timestamps:   make([]float64, count),
			TimestampsUs: make([]float64, count),
			Values:       make([]*float64, count),
			ValuesMin:    make([]*float64, count),
			ValuesMax:    make([]*float64, count),
		}
		for j := range res.Timestamps {
			// One float64 division of an exact integer-microsecond sum: a single
			// rounding, and the grid stays microsecond-anchored. TimestampsUs keeps
			// the integer itself — exact below 2^53, through year 2255.
			anchor := anchorUs + int64(j)*int64(bucketUs)
			res.TimestampsUs[j] = float64(anchor)
			res.Timestamps[j] = float64(anchor) / 1e6
		}
		results[i] = res
	}

	for _, row := range rows {
		if len(row) != 5 {
			return nil, fmt.Errorf("series row has %d columns, want 5", len(row))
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
		// Trino computes the three aggregates over the same non-NULL sample
		// set, so a row is all-present or all-null together — enforced
		// below, not just trusted: a mixed row would emit a wire response
		// violating the documented "null in all arrays" semantics. The
		// min <= avg <= max invariant is a property of the aggregates over
		// live data (pinned live by the smoke envelope case, not by
		// synthetic rows).
		vals := make([]*float64, 3)
		for k, col := range []any{row[2], row[3], row[4]} {
			switch v := col.(type) {
			case float64:
				vals[k] = &v
			case nil:
				// all-NULL bucket: the aggregate over no samples
			default:
				return nil, fmt.Errorf("series row value is %T, want float or null", col)
			}
		}
		allNil := vals[0] == nil && vals[1] == nil && vals[2] == nil
		allSet := vals[0] != nil && vals[1] != nil && vals[2] != nil
		if !allNil && !allSet {
			return nil, fmt.Errorf(
				"series row has mixed null/float aggregates: min/avg/max must be all-null or all-present")
		}
		grid := int(math.Round((bucket*1e6 - float64(anchorUs)) / float64(bucketUs)))
		if grid < 0 || grid >= count {
			return nil, fmt.Errorf("series bucket %v falls outside the requested grid", bucket)
		}
		res := &results[pos]
		res.ValuesMin[grid] = vals[0]
		res.Values[grid] = vals[1]
		res.ValuesMax[grid] = vals[2]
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
