// Package stats computes the per-channel sampled statistics (timestamp-
// precision design D7-D9): a robust sample rate and the inter-sample delta
// distribution a plot's gap rule consumes, plus the quantization step of a
// uniformly-quantized channel. The estimate comes from multi-window
// sampling — k evenly-spaced time windows across the run's span, each read
// as a bounded top-N slice, ordered within the window — so the cost is
// bounded at 100M-row scale and the deltas are true consecutive-sample
// deltas (no thinning bias). Timestamps travel as varchar and are parsed
// here: integer epoch-microsecond arithmetic, exact at the storage floor
// regardless of the column's declared precision.
//
// Computation is lazy (design D9): the first read of a channel's stats
// after a data change pays the sampled query; the result persists in the
// channel's catalog row keyed on (row_count, ts_max), which self-invalidates
// whenever an ingest lands new data. Concurrent readers of one channel
// coalesce on a singleflight. Nulls are honest: a single-sample channel has
// no deltas, a continuous or noisy channel has no quantization step, and
// wrong-but-null beats wrong-and-confident.
package stats

import (
	"context"
	"slices"

	"github.com/google/uuid"
	"golang.org/x/sync/singleflight"

	"github.com/invalidopc0de/redata-server/internal/store"
)

// Sampling bounds (design D7: k windows × n rows). The window count and
// size are tunables; together they bound both the first-read latency and
// the sample's fidelity — 8 × 10000 = 80k samples is sub-second-to-few-
// seconds against a run table and enough pooled deltas for a stable mean.
const (
	DefaultWindows    = 8
	DefaultWindowRows = 10000
)

// Stats is a channel's computed statistics: the four estimates as they sit
// in the catalog row. A nil member means "not computed or unsupported" —
// never a guess.
type Stats struct {
	SampleRateHz     *float64
	DeltaMeanNs      *float64
	DeltaStddevNs    *float64
	QuantizationStep *float64
}

// Reader is the query-engine slice this package needs: run one query and
// return its rows (each row's columns as driver-decoded Go values). The
// same seam the series package uses; *trino.Client satisfies it.
type Reader interface {
	QueryRows(ctx context.Context, query string) ([][]any, error)
}

// Config names the Iceberg catalog/namespace the run tables live in and
// tunes the sampling bounds; a non-positive bound falls back to the
// default.
type Config struct {
	Catalog    string // e.g. "iceberg"
	Namespace  string // e.g. "telemetry"
	Windows    int    // sampled time windows across the run's span (D7 k)
	WindowRows int    // max rows read per window (D7 n)
}

func (c Config) windows() int {
	if c.Windows <= 0 {
		return DefaultWindows
	}
	return c.Windows
}

func (c Config) windowRows() int {
	if c.WindowRows <= 0 {
		return DefaultWindowRows
	}
	return c.WindowRows
}

// Service computes and caches channel stats. The zero value is not
// usable; construct with NewService.
type Service struct {
	channels store.TsChannelStore
	reader   Reader
	cfg      Config
	flights  singleflight.Group
}

func NewService(channels store.TsChannelStore, reader Reader, cfg Config) *Service {
	return &Service{channels: channels, reader: reader, cfg: cfg}
}

// Ensure returns the channel's stats, computing and persisting them when
// the cached key (the row count and max timestamp at compute time) is
// missing or no longer matches the channel. Concurrent callers for one
// channel share a single computation. A channel without a usable time
// range (no ts_max/ts_min, or no row count — neither occurs for a channel
// that came through ingest) reports nulls without querying or persisting:
// there is nothing to sample and nothing to key a cache entry on.
func (s *Service) Ensure(ctx context.Context, channelID uuid.UUID) (Stats, error) {
	ch, err := s.channels.GetTsChannel(ctx, channelID)
	if err != nil {
		return Stats{}, err
	}
	if st, ok := cachedStats(ch); ok {
		return st, nil
	}
	if ch.RowCount == nil || ch.TsMin == nil || ch.TsMax == nil {
		return Stats{}, nil
	}

	v, err, _ := s.flights.Do(channelID.String(), func() (any, error) {
		// The flight outlives any single caller: the shared computation
		// must not die when the first reader's request is cancelled
		// (client disconnect) — that would fail every coalesced waiter
		// with one disconnecting reader. WithoutCancel keeps the context's
		// values and drops its cancellation; the Trino client's own HTTP
		// timeout bounds how long the flight can hang.
		flightCtx := context.WithoutCancel(ctx)
		// Re-read inside the flight: a concurrent reader may have
		// persisted fresh stats between this call's first read and the
		// flight's start — recomputing would burn a sampled query for
		// nothing.
		fresh, err := s.channels.GetTsChannel(flightCtx, channelID)
		if err != nil {
			return nil, err
		}
		if st, ok := cachedStats(fresh); ok {
			return st, nil
		}
		return s.compute(flightCtx, fresh)
	})
	if err != nil {
		return Stats{}, err
	}
	return v.(Stats), nil
}

// cachedStats reports whether the channel's persisted stats are keyed to
// its current data, and returns them when so.
func cachedStats(ch store.TsChannel) (Stats, bool) {
	if ch.RowCount == nil || ch.TsMax == nil {
		return Stats{}, false
	}
	if ch.StatsRowCount == nil || ch.StatsTsMax == nil {
		return Stats{}, false
	}
	if *ch.StatsRowCount != *ch.RowCount || !ch.StatsTsMax.Equal(*ch.TsMax) {
		return Stats{}, false
	}
	return Stats{
		SampleRateHz:     ch.SampleRateHz,
		DeltaMeanNs:      ch.DeltaMeanNs,
		DeltaStddevNs:    ch.DeltaStddevNs,
		QuantizationStep: ch.QuantizationStep,
	}, true
}

// compute runs the sampled query over the channel's run table and derives
// every estimate from the sample, then persists the result under the
// channel's current cache key.
func (s *Service) compute(ctx context.Context, ch store.TsChannel) (Stats, error) {
	// Fewer than two samples: no deltas exist. The nulls are the answer
	// (design D7: loud, not wrong), persisted under the key so later
	// reads do not re-query.
	if *ch.RowCount < 2 {
		return s.persist(ctx, ch, Stats{})
	}

	rows, err := s.reader.QueryRows(ctx, BuildSQL(s.cfg, ch, s.cfg.windows(), s.cfg.windowRows()))
	if err != nil {
		return Stats{}, err
	}
	windows, values, err := parseRows(rows)
	if err != nil {
		return Stats{}, err
	}

	// Deltas within each window: the window's rows ordered by timestamp,
	// consecutive differences in integer epoch microseconds. Deltas never
	// cross a window boundary — a window edge is a sampling seam, not a
	// gap in the data.
	var diffs []int64
	for _, w := range windows {
		slices.Sort(w)
		for i := 1; i < len(w); i++ {
			diffs = append(diffs, w[i]-w[i-1])
		}
	}

	meanUs, stddevUs := deltaStats(diffs)
	st := Stats{
		QuantizationStep: quantizationStep(values),
	}
	if meanUs != nil {
		meanNs := *meanUs * 1000
		st.DeltaMeanNs = &meanNs
		// The rate is the inverse of the mean interval: 10^6 microseconds
		// per second over the mean's microseconds. A mean of zero — every
		// sampled pair sharing a microsecond — has no finite rate; the
		// null says so instead of reporting an infinity.
		if *meanUs > 0 {
			rate := 1e6 / *meanUs
			st.SampleRateHz = &rate
		}
	}
	if stddevUs != nil {
		stddevNs := *stddevUs * 1000
		st.DeltaStddevNs = &stddevNs
	}
	return s.persist(ctx, ch, st)
}

// persist writes the estimates and the cache key to the catalog row and
// returns the stats for the caller.
func (s *Service) persist(ctx context.Context, ch store.TsChannel, st Stats) (Stats, error) {
	if _, err := s.channels.UpdateTsChannelStats(ctx, ch.ID, store.TsChannelStats{
		SampleRateHz:     st.SampleRateHz,
		DeltaMeanNs:      st.DeltaMeanNs,
		DeltaStddevNs:    st.DeltaStddevNs,
		QuantizationStep: st.QuantizationStep,
		RowCount:         ch.RowCount,
		TsMax:            ch.TsMax,
	}); err != nil {
		return Stats{}, err
	}
	return st, nil
}
