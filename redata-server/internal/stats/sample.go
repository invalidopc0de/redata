package stats

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/store"
	"github.com/invalidopc0de/redata-server/internal/trino"
)

// BuildSQL assembles the sampling query: one UNION ALL branch per window,
// each reading the channel's run table slice for that window's share of
// the run's span, ordered by timestamp, bounded at perWindow rows. The
// branch tag lets the caller group rows back per window (deltas never cross
// a window boundary); timestamps render as varchar because that is the one
// form that shows the column's full stored precision on every declared
// type (a raw timestamp column renders ms-truncated over the REST
// protocol), and values cast to double so the driver decodes them as
// float64 whatever the column's numeric type. A channel occupying a single
// instant (zero span) gets one window covering it.
func BuildSQL(cfg Config, ch store.TsChannel, windows, perWindow int) string {
	table := fmt.Sprintf("%s.%s.%s", cfg.Catalog, cfg.Namespace, ingest.RunTableName(ch.RunID))
	column := quoteIdent(ch.IcebergColumn)

	tsMin, tsMax := *ch.TsMin, *ch.TsMax
	if !tsMax.After(tsMin) {
		return windowBranch(0, table, column, tsMin, tsMax, true, perWindow)
	}

	// Window edges in integer epoch microseconds: start_i = tsMin +
	// span*i/k, so the windows tile the span exactly and the last one
	// closes inclusively at tsMax.
	tsMinUs, spanUs := tsMin.UnixMicro(), tsMax.Sub(tsMin).Microseconds()
	branches := make([]string, 0, windows)
	for i := range windows {
		start := time.UnixMicro(tsMinUs + spanUs*int64(i)/int64(windows))
		end := time.UnixMicro(tsMinUs + spanUs*int64(i+1)/int64(windows))
		last := i == windows-1
		branches = append(branches, windowBranch(i, table, column, start, end, last, perWindow))
	}
	return strings.Join(branches, " UNION ALL ")
}

// windowBranch renders one sampling branch: the window index, the timestamp
// as varchar, the value as double. The predicate is [from, to) — or
// [from, to] when inclusive, the last window's (and the zero-span) closing
// bound, so the run's final sample is never missed.
func windowBranch(win int, table, column string, from, to time.Time, inclusive bool, perWindow int) string {
	closer := "<"
	if inclusive {
		closer = "<="
	}
	return fmt.Sprintf(
		"SELECT %d AS win, cast(ts AS varchar(30)) AS ts, cast(%s AS double) AS val "+
			"FROM (SELECT ts, %s FROM %s WHERE ts >= TIMESTAMP '%s' AND ts %s TIMESTAMP '%s' "+
			"ORDER BY ts LIMIT %d) w%d",
		win, column, column, table,
		trino.TimestampLiteral(from), closer, trino.TimestampLiteral(to), perWindow, win)
}

// parseRows decodes the query rows into the per-window timestamp series
// (epoch microseconds, unordered — the caller sorts) and the pooled value
// sample. Each row is (win int64, ts string, val float64|nil): the driver
// decodes Trino's integer as int64, varchar as string, and double as
// float64. A null value still counts as a sample for the delta
// statistics (the timestamp exists even when the measurement does not)
// and is skipped for the value sample.
func parseRows(rows [][]any) (windows [][]int64, values []float64, err error) {
	byWin := map[int64][]int64{}
	for _, row := range rows {
		if len(row) != 3 {
			return nil, nil, fmt.Errorf("stats row has %d columns, want 3", len(row))
		}
		win, ok := row[0].(int64)
		if !ok {
			return nil, nil, fmt.Errorf("stats row window index = %T, want int64", row[0])
		}
		ts, ok := row[1].(string)
		if !ok {
			return nil, nil, fmt.Errorf("stats row timestamp = %T, want string", row[1])
		}
		stampUs, err := parseTrinoTimestamp(ts)
		if err != nil {
			return nil, nil, err
		}
		byWin[win] = append(byWin[win], stampUs)
		switch val := row[2].(type) {
		case float64:
			values = append(values, val)
		case nil:
		default:
			return nil, nil, fmt.Errorf("stats row value = %T, want float64 or null", row[2])
		}
	}
	// Window indices arrive in arbitrary order (UNION ALL does not
	// promise branch order); collect them sorted so the output is
	// deterministic.
	windows = make([][]int64, 0, len(byWin))
	for _, win := range sortedKeys(byWin) {
		windows = append(windows, byWin[win])
	}
	return windows, values, nil
}

func sortedKeys(m map[int64][]int64) []int64 {
	keys := make([]int64, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

// parseTrinoTimestamp parses a timestamp as the query's varchar cast
// renders it — "2006-01-02 15:04:05" with zero to nine fractional digits,
// the digit count following the column's declared precision — into exact
// epoch microseconds. time.Parse accepts the fractional field even though
// the layout omits it (stdlib parse-time behavior, pinned by the tests);
// sub-microsecond digits truncate, which keeps the ordering the deltas
// rely on. The wall clock is UTC: the pipeline stores UTC and the series
// path pins UTC the same way.
func parseTrinoTimestamp(s string) (int64, error) {
	t, err := time.Parse("2006-01-02 15:04:05", s)
	if err != nil {
		return 0, fmt.Errorf("parsing sampled timestamp %q: %w", s, err)
	}
	return t.UnixMicro(), nil
}

// deltaStats reduces the pooled inter-sample deltas (integer microseconds)
// to the mean and the sample standard deviation (ddof=1, the estimator the
// consumer's mean+3σ gap rule expects). Either is nil when no deltas were
// sampled; the deviation is additionally nil for a single delta, where
// ddof=1 is undefined.
func deltaStats(diffs []int64) (meanUs, stddevUs *float64) {
	if len(diffs) == 0 {
		return nil, nil
	}
	var sum int64
	for _, d := range diffs {
		sum += d
	}
	m := float64(sum) / float64(len(diffs))
	meanUs = &m
	if len(diffs) < 2 {
		return meanUs, nil
	}
	var sq float64
	for _, d := range diffs {
		dev := float64(d) - m
		sq += dev * dev
	}
	s := math.Sqrt(sq / float64(len(diffs)-1))
	stddevUs = &s
	return meanUs, stddevUs
}

// quoteIdent quotes a Trino identifier (double quotes, embedded quotes
// doubled). Iceberg columns are sanitized identifiers; quoting is the
// belt-and-braces form.
func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}
