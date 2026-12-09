package stats

import (
	"context"
	"errors"
	"math"
	"math/rand"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/store"
)

// ---- fakes ----

type fakeChannels struct {
	byID     map[uuid.UUID]store.TsChannel
	updates  []store.TsChannelStats
	updated  []uuid.UUID
	err      error
	updErr   error
	getCount int
}

func (f *fakeChannels) GetTsChannel(_ context.Context, id uuid.UUID) (store.TsChannel, error) {
	f.getCount++
	if f.err != nil {
		return store.TsChannel{}, f.err
	}
	if ch, ok := f.byID[id]; ok {
		return ch, nil
	}
	return store.TsChannel{}, store.ErrNotFound
}

func (f *fakeChannels) UpdateTsChannelStats(_ context.Context, id uuid.UUID, st store.TsChannelStats) (store.TsChannel, error) {
	if f.updErr != nil {
		return store.TsChannel{}, f.updErr
	}
	ch, ok := f.byID[id]
	if !ok {
		return store.TsChannel{}, store.ErrNotFound
	}
	ch.SampleRateHz = st.SampleRateHz
	ch.DeltaMeanNs = st.DeltaMeanNs
	ch.DeltaStddevNs = st.DeltaStddevNs
	ch.QuantizationStep = st.QuantizationStep
	ch.StatsRowCount = st.RowCount
	ch.StatsTsMax = st.TsMax
	f.byID[id] = ch
	f.updates = append(f.updates, st)
	f.updated = append(f.updated, id)
	return ch, nil
}

func (f *fakeChannels) UpsertTsChannel(_ context.Context, _ store.TsChannelUpsert) (store.TsChannel, error) {
	panic("not used")
}

func (f *fakeChannels) ListTsChannels(_ context.Context, _ uuid.UUID) ([]store.TsChannel, error) {
	panic("not used")
}

func (f *fakeChannels) ListTsChannelsByStream(_ context.Context, _ uuid.UUID, _ uuid.UUID) ([]store.TsChannel, error) {
	panic("not used")
}

func (f *fakeChannels) GetTsChannelsByIDs(_ context.Context, _ []uuid.UUID) ([]store.TsChannelWithRun, []uuid.UUID, error) {
	panic("not used")
}

type fakeReader struct {
	mu         sync.Mutex
	rows       [][]any
	err        error
	queryCount int
	// onQuery, when set, runs (with the lock held) on every query — the
	// coalescing test uses it to hold the flight open.
	onQuery func(call int)
}

func (f *fakeReader) QueryRows(_ context.Context, _ string) ([][]any, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.queryCount++
	if f.onQuery != nil {
		f.onQuery(f.queryCount)
	}
	return f.rows, f.err
}

func (f *fakeReader) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.queryCount
}

// ---- helpers ----

var base = time.Date(2026, 6, 15, 8, 30, 15, 0, time.UTC)

func ptr[T any](v T) *T { return &v }

func f64close(a, b, tol float64) bool { return math.Abs(a-b) <= tol }

// channel builds a catalog row with the fields the sampler needs.
func channel(rowCount int64, tsMin, tsMax time.Time) store.TsChannel {
	return store.TsChannel{
		ID:            uuid.New(),
		RunID:         uuid.New(),
		Name:          "thrust",
		QualifiedName: "thrust",
		SourceColumn:  "thrust [lbf]",
		IcebergColumn: "thrust",
		RowCount:      ptr(rowCount),
		TsMin:         &tsMin,
		TsMax:         &tsMax,
	}
}

// sampleRows renders one window's rows the way the query returns them:
// (win int64, ts varchar, val float64|nil), stamps at the given
// epoch-microsecond instants.
func sampleRows(win int64, stampUs []int64, vals []float64) [][]any {
	rows := make([][]any, 0, len(stampUs))
	for i, us := range stampUs {
		var val any
		if vals != nil {
			val = vals[i]
		}
		rows = append(rows, []any{
			win,
			time.UnixMicro(us).UTC().Format("2006-01-02 15:04:05.000000"),
			val,
		})
	}
	return rows
}

func newService(ch *fakeChannels, reader Reader) *Service {
	return NewService(ch, reader, Config{Catalog: "iceberg", Namespace: "telemetry"})
}

// ---- BuildSQL ----

func TestBuildSQLWindows(t *testing.T) {
	ch := channel(80000, base, base.Add(8*time.Second))
	sql := BuildSQL(Config{Catalog: "iceberg", Namespace: "telemetry"}, ch, 8, 10000)

	// Eight branches tiling the 8s span at 1s each, joined by UNION ALL.
	if got := strings.Count(sql, "UNION ALL"); got != 7 {
		t.Errorf("UNION ALL count = %d, want 7:\n%s", got, sql)
	}
	for _, want := range []string{
		"iceberg.telemetry.run_", // table prefix (the run id follows)
		`cast("thrust" AS double) AS val`,
		"cast(ts AS varchar(30)) AS ts",
		"ORDER BY ts LIMIT 10000",
		"SELECT 0 AS win",
		"SELECT 7 AS win",
	} {
		if !strings.Contains(sql, want) {
			t.Errorf("missing %q in:\n%s", want, sql)
		}
	}
	// Window edges: the first branch opens at tsMin, each closes where
	// the next opens; only the last closes inclusively at tsMax.
	if !strings.Contains(sql, "TIMESTAMP '2026-06-15 08:30:15.000000'") {
		t.Errorf("missing the tsMin literal in:\n%s", sql)
	}
	if !strings.Contains(sql, "TIMESTAMP '2026-06-15 08:30:23.000000'") {
		t.Errorf("missing the tsMax literal in:\n%s", sql)
	}
	if got := strings.Count(sql, "ts <="); got != 1 {
		t.Errorf("inclusive closers = %d, want exactly 1 (the last window):\n%s", got, sql)
	}
	if got := strings.Count(sql, "ts <"); got != 8 {
		t.Errorf("'ts <' occurrences = %d, want 8 (7 exclusive + 1 inside '<='):\n%s", got, sql)
	}
}

func TestBuildSQLZeroSpan(t *testing.T) {
	// A channel occupying a single instant: one window covering it, closed
	// on both ends so the instant's rows are sampled.
	ch := channel(500, base, base)
	sql := BuildSQL(Config{}, ch, 8, 10000)
	if strings.Contains(sql, "UNION ALL") {
		t.Errorf("zero-span channel should produce one branch:\n%s", sql)
	}
	if !strings.Contains(sql, "ts >= TIMESTAMP '2026-06-15 08:30:15.000000' AND ts <= TIMESTAMP '2026-06-15 08:30:15.000000'") {
		t.Errorf("missing the closed instant predicate:\n%s", sql)
	}
}

func TestConfigDefaults(t *testing.T) {
	// Non-positive bounds fall back to the defaults; the service normalizes
	// before building, so BuildSQL never sees a zero window count.
	var cfg Config
	if cfg.windows() != DefaultWindows || cfg.windowRows() != DefaultWindowRows {
		t.Errorf("zero Config: windows=%d rows=%d, want %d/%d",
			cfg.windows(), cfg.windowRows(), DefaultWindows, DefaultWindowRows)
	}
	cfg = Config{Windows: -3, WindowRows: 0}
	if cfg.windows() != DefaultWindows || cfg.windowRows() != DefaultWindowRows {
		t.Errorf("negative Config: windows=%d rows=%d, want %d/%d",
			cfg.windows(), cfg.windowRows(), DefaultWindows, DefaultWindowRows)
	}
	cfg = Config{Windows: 4, WindowRows: 500}
	if cfg.windows() != 4 || cfg.windowRows() != 500 {
		t.Errorf("set Config not honored: windows=%d rows=%d", cfg.windows(), cfg.windowRows())
	}
}

// ---- timestamp parsing ----

func TestParseTrinoTimestamp(t *testing.T) {
	// The varchar cast renders the column's declared precision: 6 digits
	// on microsecond tables, 3 on legacy ms-declared ones, none on whole seconds.
	// time.Parse accepts the fractional field even though the layout omits
	// it — the stdlib behavior the design flagged for confirmation, pinned
	// here.
	tests := []struct {
		in   string
		want int64 // epoch microseconds
	}{
		{"2026-06-15 08:30:15.123456", base.UnixMicro() + 123456},
		{"2026-06-15 08:30:15.123", base.UnixMicro() + 123000},
		{"2026-06-15 08:30:15", base.UnixMicro()},
		{"2026-06-15 08:30:15.000001", base.UnixMicro() + 1},
		{"1969-12-31 23:59:59.5", -500000},
	}
	for _, tt := range tests {
		got, err := parseTrinoTimestamp(tt.in)
		if err != nil {
			t.Errorf("parseTrinoTimestamp(%q): %v", tt.in, err)
			continue
		}
		if got != tt.want {
			t.Errorf("parseTrinoTimestamp(%q) = %d, want %d", tt.in, got, tt.want)
		}
	}
	// Sub-microsecond digits truncate (ordering-preserving); nine digits
	// would only appear on a future ns tier.
	got, err := parseTrinoTimestamp("2026-06-15 08:30:15.123456789")
	if err != nil {
		t.Fatalf("9-digit parse: %v", err)
	}
	if got != base.UnixMicro()+123456 {
		t.Errorf("9-digit = %d, want truncation to %d", got, base.UnixMicro()+123456)
	}
	if _, err := parseTrinoTimestamp("not a timestamp"); err == nil {
		t.Error("garbage input parsed without error")
	}
}

// ---- row parsing ----

func TestParseRows(t *testing.T) {
	// Rows arrive in arbitrary order (UNION ALL promises nothing); windows
	// come back sorted by index, values pooled with nulls skipped.
	rows := [][]any{
		{int64(1), "2026-06-15 08:30:16.000000", 2.0},
		{int64(0), "2026-06-15 08:30:15.000000", 1.0},
		{int64(0), "2026-06-15 08:30:15.500000", nil},
	}
	windows, values, err := parseRows(rows)
	if err != nil {
		t.Fatalf("parseRows: %v", err)
	}
	if len(windows) != 2 {
		t.Fatalf("windows = %d, want 2", len(windows))
	}
	if len(windows[0]) != 2 || len(windows[1]) != 1 {
		t.Errorf("window sizes = %d/%d, want 2/1", len(windows[0]), len(windows[1]))
	}
	// Values pool in row arrival order (the consumer sorts uniques anyway);
	// the null row is skipped.
	if len(values) != 2 || values[0] != 2.0 || values[1] != 1.0 {
		t.Errorf("values = %v, want [2 1] in arrival order, null skipped", values)
	}

	bad := [][][]any{
		{{int64(0), "2026-06-15 08:30:15.000000"}},        // two columns
		{{"0", "2026-06-15 08:30:15.000000", 1.0}},        // win not int64
		{{int64(0), 123, 1.0}},                            // ts not string
		{{int64(0), "2026-06-15 08:30:15.000000", "1.0"}}, // val not float64
		{{int64(0), "garbage", 1.0}},                      // ts unparseable
	}
	for i, row := range bad {
		if _, _, err := parseRows(row); err == nil {
			t.Errorf("bad row set %d parsed without error", i)
		}
	}
}

// ---- delta statistics ----

func TestDeltaStats(t *testing.T) {
	mean, stddev := deltaStats(nil)
	if mean != nil || stddev != nil {
		t.Errorf("empty diffs: mean=%v stddev=%v, want both nil", mean, stddev)
	}

	mean, stddev = deltaStats([]int64{250})
	if mean == nil || *mean != 250 {
		t.Errorf("single diff: mean=%v, want 250", mean)
	}
	if stddev != nil {
		t.Errorf("single diff: stddev=%v, want nil (ddof=1 undefined)", stddev)
	}

	// 1 kHz with one 2 ms dropout: mean 1001 us; ddof=1 stddev over
	// 999×1000 + 1×2000 hand-computed.
	diffs := make([]int64, 0, 1000)
	for range 999 {
		diffs = append(diffs, 1000)
	}
	diffs = append(diffs, 2000)
	mean, stddev = deltaStats(diffs)
	if mean == nil || !f64close(*mean, 1001, 1e-9) {
		t.Fatalf("mean = %v, want 1001", mean)
	}
	if stddev == nil {
		t.Fatalf("stddev = nil, want a value")
	}
	// sqrt((999*(1001-1000)^2 + (2000-1001)^2) / 999) ≈ 31.6558...
	want := math.Sqrt((999*1.0 + 999.0*999.0) / 999)
	if !f64close(*stddev, want, 1e-9) {
		t.Errorf("stddev = %v, want %v", *stddev, want)
	}
}

// ---- quantization ----

func TestQuantizationStepKnownGrid(t *testing.T) {
	// The D8 acceptance shape: an 8-bit-ADC-style channel — a ramp plus a
	// sine, quantized at 0.25, every level hit — detects the step exactly.
	const step = 0.25
	var values []float64
	for level := range 256 {
		v := float64(level) * step
		// Repeat each level so the pooled sample has mass at every grid
		// point (the ramp+sine shape lands multiple samples per level).
		for range 8 {
			values = append(values, v)
		}
	}
	rand.Shuffle(len(values), func(i, j int) { values[i], values[j] = values[j], values[i] })

	got := quantizationStep(values)
	if got == nil {
		t.Fatal("quantizationStep = nil, want 0.25")
	}
	if !f64close(*got, step, 1e-12) {
		t.Errorf("step = %v, want %v", *got, step)
	}
}

func TestQuantizationStepSparseLevels(t *testing.T) {
	// Only every third level sampled: the true step never appears as a
	// difference, and the finest fully-explaining observed spacing (3×) is
	// the honest answer.
	const step = 0.5
	var values []float64
	for level := range 64 {
		if level%3 != 0 {
			continue
		}
		for range 8 {
			values = append(values, float64(level)*step)
		}
	}
	got := quantizationStep(values)
	if got == nil {
		t.Fatal("quantizationStep = nil, want 1.5 (3x the 0.5 grid)")
	}
	if !f64close(*got, 3*step, 1e-12) {
		t.Errorf("step = %v, want %v", *got, 3*step)
	}
}

func TestQuantizationStepContinuousIsNull(t *testing.T) {
	// Noisy continuous data reports null rather than a spurious step:
	// uniform noise over a wide range has no candidate explaining 90% of
	// its differences.
	rng := rand.New(rand.NewSource(42))
	values := make([]float64, 20000)
	for i := range values {
		values[i] = rng.NormFloat64() * 100
	}
	if got := quantizationStep(values); got != nil {
		t.Errorf("continuous channel step = %v, want nil", *got)
	}

	// Sine + quantization-scale jitter: continuous once blurred.
	for i := range values {
		values[i] = math.Sin(float64(i)/50)*10 + rng.NormFloat64()*0.05
	}
	if got := quantizationStep(values); got != nil {
		t.Errorf("jittered sine step = %v, want nil", *got)
	}
}

func TestQuantizationStepTooFewUniques(t *testing.T) {
	// Fewer than minUniques distinct values: any "step" is noise fitting.
	values := []float64{1, 1, 2, 2, 3, 3}
	if got := quantizationStep(values); got != nil {
		t.Errorf("step = %v, want nil for %d uniques", *got, len(values))
	}
	// A constant channel: one unique value, no spacing at all.
	if got := quantizationStep([]float64{7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7}); got != nil {
		t.Errorf("constant channel step = %v, want nil", *got)
	}
}

// ---- Ensure: the lazy flow ----

func TestEnsureComputesAndCaches(t *testing.T) {
	ch := channel(2000, base, base.Add(2*time.Second))
	// A 1 kHz channel: 2000 samples at exact 1 ms spacing, values on a
	// 0.5 grid. All rows in one window (the fake reader ignores the SQL;
	// window tiling is BuildSQL's contract, tested above).
	stamps := make([]int64, 2000)
	vals := make([]float64, 2000)
	for i := range stamps {
		stamps[i] = base.UnixMicro() + int64(i)*1000
		vals[i] = float64(i%16) * 0.5
	}
	reader := &fakeReader{rows: sampleRows(0, stamps, vals)}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	st, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if st.SampleRateHz == nil || !f64close(*st.SampleRateHz, 1000, 1e-9) {
		t.Errorf("rate = %v, want 1000", st.SampleRateHz)
	}
	if st.DeltaMeanNs == nil || *st.DeltaMeanNs != 1e6 {
		t.Errorf("mean = %v ns, want 1e6", st.DeltaMeanNs)
	}
	if st.DeltaStddevNs == nil || *st.DeltaStddevNs != 0 {
		t.Errorf("stddev = %v ns, want 0 (uniform 1 ms spacing)", st.DeltaStddevNs)
	}
	if st.QuantizationStep == nil || *st.QuantizationStep != 0.5 {
		t.Errorf("step = %v, want 0.5", st.QuantizationStep)
	}

	// The cache key persisted with the estimates.
	if len(channels.updates) != 1 {
		t.Fatalf("updates = %d, want 1", len(channels.updates))
	}
	up := channels.updates[0]
	if up.RowCount == nil || *up.RowCount != 2000 || up.TsMax == nil || !up.TsMax.Equal(base.Add(2*time.Second)) {
		t.Errorf("persisted key = (%v, %v), want (2000, tsMax)", up.RowCount, up.TsMax)
	}

	// A second read is served from the cache: no new query, same numbers.
	st2, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure(cached): %v", err)
	}
	if st2.SampleRateHz == nil || *st2.SampleRateHz != *st.SampleRateHz {
		t.Errorf("cached rate = %v, want %v", st2.SampleRateHz, st.SampleRateHz)
	}
	if reader.count() != 1 {
		t.Errorf("queries = %d, want 1 (the cached read must not re-query)", reader.count())
	}
	if len(channels.updates) != 1 {
		t.Errorf("updates = %d, want still 1", len(channels.updates))
	}
}

func TestEnsureStaleKeyRecomputes(t *testing.T) {
	ch := channel(1000, base, base.Add(time.Second))
	stamps := make([]int64, 1000)
	for i := range stamps {
		stamps[i] = base.UnixMicro() + int64(i)*1000
	}
	reader := &fakeReader{rows: sampleRows(0, stamps, nil)}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	if _, err := svc.Ensure(context.Background(), ch.ID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	// A new ingest lands: row_count grows and ts_max advances. The key no
	// longer matches, so the next read recomputes (design D9's
	// self-invalidating cache).
	updated := channels.byID[ch.ID]
	updated.RowCount = ptr(int64(1500))
	updated.TsMax = ptr(base.Add(1500 * time.Millisecond))
	channels.byID[ch.ID] = updated

	if _, err := svc.Ensure(context.Background(), ch.ID); err != nil {
		t.Fatalf("Ensure(stale): %v", err)
	}
	if reader.count() != 2 {
		t.Errorf("queries = %d, want 2 (stale key must re-query)", reader.count())
	}
	up := channels.updates[len(channels.updates)-1]
	if up.RowCount == nil || *up.RowCount != 1500 {
		t.Errorf("re-persisted key row_count = %v, want 1500", up.RowCount)
	}
}

func TestEnsureSingleSample(t *testing.T) {
	// One sample: no deltas exist. Nulls are persisted under the key so
	// later reads do not re-query — loud, not wrong (design D7).
	ch := channel(1, base, base)
	reader := &fakeReader{}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	st, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if st != (Stats{}) {
		t.Errorf("stats = %+v, want all null", st)
	}
	if reader.count() != 0 {
		t.Errorf("queries = %d, want 0 (no deltas to sample)", reader.count())
	}
	if len(channels.updates) != 1 {
		t.Fatalf("updates = %d, want 1 (the nulls persist under the key)", len(channels.updates))
	}
	// The persisted nulls are served from the cache on the next read.
	if _, err := svc.Ensure(context.Background(), ch.ID); err != nil {
		t.Fatalf("Ensure(cached): %v", err)
	}
	if len(channels.updates) != 1 {
		t.Errorf("updates = %d, want still 1", len(channels.updates))
	}
}

func TestEnsureZeroSpanCollidingTimestamps(t *testing.T) {
	// Every sample shares one instant (the burst-demo shape): deltas are
	// all zero — the mean and deviation are honestly 0, and the rate has
	// no finite value, so it stays null.
	ch := channel(64, base, base)
	stamps := make([]int64, 64)
	for i := range stamps {
		stamps[i] = base.UnixMicro()
	}
	reader := &fakeReader{rows: sampleRows(0, stamps, nil)}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	st, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if st.DeltaMeanNs == nil || *st.DeltaMeanNs != 0 {
		t.Errorf("mean = %v, want 0", st.DeltaMeanNs)
	}
	if st.DeltaStddevNs == nil || *st.DeltaStddevNs != 0 {
		t.Errorf("stddev = %v, want 0", st.DeltaStddevNs)
	}
	if st.SampleRateHz != nil {
		t.Errorf("rate = %v, want nil (zero mean interval has no finite rate)", *st.SampleRateHz)
	}
}

func TestEnsureNoTimeRangeIsNull(t *testing.T) {
	// No ts range (or no row count): nothing to sample and nothing to key
	// a cache entry on — nulls without querying or persisting.
	ch := channel(100, base, base)
	ch.TsMax = nil
	ch.TsMin = nil
	reader := &fakeReader{rows: sampleRows(0, []int64{base.UnixMicro()}, nil)}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	st, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if st != (Stats{}) {
		t.Errorf("stats = %+v, want all null", st)
	}
	if reader.count() != 0 || len(channels.updates) != 0 {
		t.Errorf("queries/updates = %d/%d, want 0/0", reader.count(), len(channels.updates))
	}
}

func TestEnsureCoalescesConcurrentReaders(t *testing.T) {
	// Concurrent readers of one channel share a single computation
	// (singleflight): however many goroutines arrive, the sampled query
	// runs once and every reader gets the same stats.
	ch := channel(100, base, base.Add(time.Second))
	stamps := make([]int64, 100)
	for i := range stamps {
		stamps[i] = base.UnixMicro() + int64(i)*10000
	}

	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	reader := &fakeReader{
		rows: sampleRows(0, stamps, nil),
		onQuery: func(call int) {
			if call == 1 {
				once.Do(func() { close(entered) })
				<-release
			}
		},
	}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	const readers = 8
	var wg sync.WaitGroup
	results := make([]Stats, readers)
	errs := make([]error, readers)
	for i := range readers {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], errs[i] = svc.Ensure(context.Background(), ch.ID)
		}(i)
	}
	// Wait for the flight to open, then let it finish; the remaining
	// readers join it (or find the cache fresh — either way, one query).
	<-entered
	release <- struct{}{}
	wg.Wait()

	if reader.count() != 1 {
		t.Errorf("queries = %d, want 1 (concurrent readers must coalesce)", reader.count())
	}
	for i := range readers {
		if errs[i] != nil {
			t.Fatalf("reader %d: %v", i, errs[i])
		}
		if results[i].SampleRateHz == nil || !f64close(*results[i].SampleRateHz, 100, 1e-9) {
			t.Errorf("reader %d rate = %v, want 100", i, results[i].SampleRateHz)
		}
	}
}

func TestEnsureCancelledFirstReaderDoesNotPoisonFlight(t *testing.T) {
	// The shared flight runs on a context detached from any single
	// caller: a first reader that disconnects mid-computation (cancels
	// its context) must not fail the flight — the coalesced waiter rides
	// it to completion, and the computation runs exactly once.
	ch := channel(100, base, base.Add(time.Second))
	stamps := make([]int64, 100)
	for i := range stamps {
		stamps[i] = base.UnixMicro() + int64(i)*10000
	}

	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	reader := &fakeReader{
		rows: sampleRows(0, stamps, nil),
		onQuery: func(call int) {
			if call == 1 {
				once.Do(func() { close(entered) })
				<-release
			}
		},
	}
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	firstCtx, cancel := context.WithCancel(context.Background())
	first := make(chan Stats, 1)
	firstErr := make(chan error, 1)
	go func() {
		st, err := svc.Ensure(firstCtx, ch.ID)
		first <- st
		firstErr <- err
	}()
	<-entered

	// The first reader disconnects while the flight is in progress.
	cancel()

	// A second reader joins the still-open flight.
	joined := make(chan Stats, 1)
	go func() {
		st, err := svc.Ensure(context.Background(), ch.ID)
		if err != nil {
			t.Errorf("coalesced reader: %v", err)
		}
		joined <- st
	}()
	// The joiner reaches the flight's Do() while it is still open (the
	// flight cannot finish before release), so it provably rides the
	// first reader's computation.
	time.Sleep(20 * time.Millisecond)
	release <- struct{}{}

	if err := <-firstErr; err != nil {
		t.Fatalf("first reader: %v, want success (the flight outlives its caller)", err)
	}
	st := <-joined
	if st.SampleRateHz == nil || !f64close(*st.SampleRateHz, 100, 1e-9) {
		t.Errorf("coalesced reader rate = %v, want 100", st.SampleRateHz)
	}
	if reader.count() != 1 {
		t.Errorf("queries = %d, want 1 (the cancelled reader must not restart the flight)", reader.count())
	}
}

func TestEnsureErrors(t *testing.T) {
	ch := channel(100, base, base.Add(time.Second))
	stamps := []int64{base.UnixMicro(), base.UnixMicro() + 10000}

	t.Run("channel missing", func(t *testing.T) {
		channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{}}
		svc := newService(channels, &fakeReader{})
		if _, err := svc.Ensure(context.Background(), uuid.New()); !errors.Is(err, store.ErrNotFound) {
			t.Errorf("err = %v, want ErrNotFound", err)
		}
	})

	t.Run("reader failure persists nothing", func(t *testing.T) {
		channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
		svc := newService(channels, &fakeReader{err: errors.New("trino down")})
		if _, err := svc.Ensure(context.Background(), ch.ID); err == nil || !strings.Contains(err.Error(), "trino down") {
			t.Errorf("err = %v, want the reader's failure", err)
		}
		if len(channels.updates) != 0 {
			t.Errorf("updates = %d, want 0 (a failed computation must not cache)", len(channels.updates))
		}
	})

	t.Run("persist failure surfaces", func(t *testing.T) {
		channels := &fakeChannels{
			byID:   map[uuid.UUID]store.TsChannel{ch.ID: ch},
			updErr: errors.New("postgres down"),
		}
		svc := newService(channels, &fakeReader{rows: sampleRows(0, stamps, nil)})
		if _, err := svc.Ensure(context.Background(), ch.ID); err == nil || !strings.Contains(err.Error(), "postgres down") {
			t.Errorf("err = %v, want the persist failure", err)
		}
	})
}

func TestEnsureDropoutRate(t *testing.T) {
	// The design's acceptance shape: synthetic 1 kHz with a dropout. The
	// rate tracks the mean interval (999×1 ms + 1×2 ms → 1e6/1001 Hz),
	// within the tolerance a gap rule needs.
	dropAt := 500
	stamps := make([]int64, 0, 1000)
	us := base.UnixMicro()
	for i := range 1000 {
		if i == dropAt {
			// The dropout: skip this stamp and let the interval to the
			// next one run at 2 ms (the skipped iteration's own 1 ms
			// advance plus the normal 1 ms).
			us += 1000
			continue
		}
		stamps = append(stamps, us)
		us += 1000
	}
	reader := &fakeReader{rows: sampleRows(0, stamps, nil)}
	ch := channel(int64(len(stamps)), base, base.Add(time.Second))
	channels := &fakeChannels{byID: map[uuid.UUID]store.TsChannel{ch.ID: ch}}
	svc := newService(channels, reader)

	st, err := svc.Ensure(context.Background(), ch.ID)
	if err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if st.SampleRateHz == nil {
		t.Fatal("rate = nil, want a value")
	}
	// 999 stamps → 998 deltas: 997 at 1000 microseconds and 1 at 2000 →
	// mean 999000/998 microseconds.
	want := 1e6 / (float64(997*1000+2000) / 998)
	if !f64close(*st.SampleRateHz, want, 0.5) {
		t.Errorf("rate = %v, want ~%v", *st.SampleRateHz, want)
	}
	if *st.SampleRateHz > 1000 || *st.SampleRateHz < 990 {
		t.Errorf("rate = %v, outside the plausible 1 kHz-with-dropout band", *st.SampleRateHz)
	}
}
