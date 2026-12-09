package series

import (
	"context"
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/store"
)

// ---- fakes ----

type fakeChannels struct {
	channels map[uuid.UUID]store.TsChannel
	err      error
}

func (f *fakeChannels) GetTsChannel(_ context.Context, id uuid.UUID) (store.TsChannel, error) {
	if f.err != nil {
		return store.TsChannel{}, f.err
	}
	if ch, ok := f.channels[id]; ok {
		return ch, nil
	}
	return store.TsChannel{}, store.ErrNotFound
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

func (f *fakeChannels) UpdateTsChannelStats(_ context.Context, _ uuid.UUID, _ store.TsChannelStats) (store.TsChannel, error) {
	panic("not used")
}

type fakeReader struct {
	rows [][]any
	err  error
	// sql captures the last query for inspection.
	sql string
}

func (f *fakeReader) QueryRows(_ context.Context, query string) ([][]any, error) {
	f.sql = query
	return f.rows, f.err
}

// ---- helpers ----

var base = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func channel(runID uuid.UUID, name, column string) store.TsChannel {
	return store.TsChannel{
		ID:            uuid.New(),
		RunID:         runID,
		Name:          name,
		SourceColumn:  name,
		IcebergColumn: column,
	}
}

// ---- BucketMicroseconds ----

func TestBucketMicroseconds(t *testing.T) {
	tests := []struct {
		name    string
		span    time.Duration
		buckets int
		want    int
	}{
		{"even split", 100 * time.Second, 10, 10_000_000},
		{"uneven split rounds up", 100*time.Second + time.Microsecond, 10, 10_000_001},
		{"floors at 1us", 500 * time.Microsecond, 1200, 1},
		{"sub-us span floors at 1", 500 * time.Nanosecond, 10, 1},
		{"single us many buckets", 1 * time.Microsecond, 10000, 1},
		{"max buckets bounds finest", 10 * time.Second, MaxBuckets, 1000},
		{"just over bucket count", 10001 * time.Microsecond, MaxBuckets, 2},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := BucketMicroseconds(base, base.Add(tt.span), tt.buckets)
			if got != tt.want {
				t.Errorf("BucketMicroseconds(span=%v, buckets=%d) = %d, want %d", tt.span, tt.buckets, got, tt.want)
			}
		})
	}
}

// ---- BuildSQL ----

func TestBuildSQLStructure(t *testing.T) {
	runA := uuid.New()
	runB := uuid.New()
	chA := channel(runA, "thrust", "thrust")
	chB := channel(runB, "ego", "ego")
	refs := []ChannelRef{{Channel: chA}, {Channel: chB}}

	cfg := Config{Catalog: "iceberg", Namespace: "telemetry"}
	sql := BuildSQL(cfg, refs, base, base.Add(time.Hour), 60)

	// One UNION ALL branch per channel, one GROUP BY over both.
	if n := strings.Count(sql, "UNION ALL"); n != 1 {
		t.Errorf("UNION ALL count = %d, want 1", n)
	}
	if !strings.Contains(sql, "iceberg.telemetry.run_"+strings.ReplaceAll(runA.String(), "-", "")) {
		t.Errorf("missing run A table:\n%s", sql)
	}
	if !strings.Contains(sql, "iceberg.telemetry.run_"+strings.ReplaceAll(runB.String(), "-", "")) {
		t.Errorf("missing run B table:\n%s", sql)
	}
	// Channel ids and sanitized columns appear as literals/identifiers.
	if !strings.Contains(sql, "'"+chA.ID.String()+"'") {
		t.Errorf("missing channel A id literal:\n%s", sql)
	}
	if !strings.Contains(sql, `"thrust"`) || !strings.Contains(sql, `"ego"`) {
		t.Errorf("missing quoted iceberg columns:\n%s", sql)
	}
	// Bucket term: the spike-verified ms expression extended by the same
	// scale (timestamp-precision D5). Bucket width: ceil(3600s / 60) =
	// 60s = 60000000 us.
	if !strings.Contains(sql, "floor(to_unixtime(with_timezone(ts, 'UTC')) * 1000000 / 60000000) * 60000000 / 1000000.0 AS bucket") {
		t.Errorf("missing microsecond bucket term (width 60000000):\n%s", sql)
	}
	// The UTC pinning is load-bearing (a session-zone skew once skewed
	// buckets +8h) and survives the expression change.
	if !strings.Contains(sql, "with_timezone(ts, 'UTC')") {
		t.Errorf("missing UTC pinning:\n%s", sql)
	}
	// Per-bucket envelope alongside the avg centerline.
	if !strings.Contains(sql, "min(val) AS val_min, avg(val) AS val_avg, max(val) AS val_max") {
		t.Errorf("missing min/avg/max envelope:\n%s", sql)
	}
	// The trino-go-client decode contract: value columns cast to double.
	if !strings.Contains(sql, `cast("thrust" AS double) AS val`) ||
		!strings.Contains(sql, `cast("ego" AS double) AS val`) {
		t.Errorf("missing double cast:\n%s", sql)
	}
	// Time bounds are TIMESTAMP literals derived from the parsed times.
	if !strings.Contains(sql, "TIMESTAMP '2026-01-01 00:00:00.000000'") {
		t.Errorf("missing from literal:\n%s", sql)
	}
	if !strings.Contains(sql, "TIMESTAMP '2026-01-01 01:00:00.000000'") {
		t.Errorf("missing to literal:\n%s", sql)
	}
	if !strings.Contains(sql, "GROUP BY channel_id, bucket") {
		t.Errorf("missing GROUP BY:\n%s", sql)
	}
}

func TestBuildSQLLiteralSafety(t *testing.T) {
	// A maliciously-named channel must not be able to break out of its
	// literals: the iceberg column is quoted with doubled quotes, and the
	// channel id / table name are UUID-derived (hex + dashes only).
	runID := uuid.New()
	ch := store.TsChannel{
		ID:            runID,
		RunID:         runID,
		Name:          `evil'; DROP TABLE x; --`,
		IcebergColumn: `weird"column`,
	}
	sql := BuildSQL(Config{Catalog: "iceberg", Namespace: "telemetry"},
		[]ChannelRef{{Channel: ch}}, base, base.Add(time.Hour), 10)

	// The embedded double quote is doubled, and no unescaped quote terminates
	// the identifier early (the column appears exactly once, fully quoted).
	if !strings.Contains(sql, `"weird""column"`) {
		t.Errorf("identifier not safely quoted:\n%s", sql)
	}
	// The raw injection payload from Name never reaches SQL at all: only the
	// sanitized IcebergColumn and UUID literals are interpolated.
	if strings.Contains(sql, "DROP TABLE") {
		t.Errorf("raw name leaked into SQL:\n%s", sql)
	}
}

// ---- Assemble ----

// TestAssembleSubSecondRange covers R-5 (review round 1): sub-second
// from/to must produce a grid at the same precision as the SQL literals.
func TestAssembleSubSecondRange(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "thrust", "thrust")
	refs := []ChannelRef{{Channel: ch}}

	// Sub-second from/to: a 10.5s span with 1 bucket (width 10s =
	// 10000000 us). A row at +10.2s is inside the SQL predicate (ts <
	// +10.5) and lands in bucket +10; truncating `to` to whole seconds for
	// the grid count (old behavior) made the grid one bucket wide and the
	// row's bucket fell outside it — a spurious "series bucket falls outside
	// the requested grid" error. The grid anchor stays UnixMicro-precision.
	from := base.Add(500 * time.Millisecond)
	to := base.Add(10500 * time.Millisecond)
	anchor := float64(base.Unix()) // base is epoch-aligned
	rows := [][]any{
		{ch.ID.String(), anchor + 10, 5.0, 5.5, 6.0},
	}

	results, err := Assemble(refs, rows, from, to, 1)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	res := results[0]
	if len(res.Values) != 2 {
		t.Fatalf("grid size = %d, want 2", len(res.Values))
	}
	if res.Values[1] == nil || *res.Values[1] != 5.5 {
		t.Errorf("bucket 1 = %v, want 5.5", res.Values[1])
	}
	// The grid is microsecond-anchored: timestamps land on bucket boundaries.
	if res.Timestamps[0] != anchor || res.Timestamps[1] != anchor+10 {
		t.Errorf("timestamps = %v, want [%v, %v]", res.Timestamps, anchor, anchor+10)
	}
	// TimestampsUs carries the same axis as exact integers; the seconds
	// field is the integer divided by 10^6 (the two never disagree).
	if res.TimestampsUs[1] != float64(base.UnixMicro()+10_000_000) {
		t.Errorf("timestampsUs[1] = %v, want %v", res.TimestampsUs[1], float64(base.UnixMicro()+10_000_000))
	}
	for j := range res.Timestamps {
		// The seconds field is the integer divided by 10^6 — one rounding
		// each way, so the round trip lands within a fraction of a
		// microsecond of the integer (exact for second-aligned anchors, as here).
		if d := math.Abs(res.Timestamps[j]*1e6 - res.TimestampsUs[j]); d > 1 {
			t.Errorf("timestamps[%d]*1e6 = %v disagrees with timestampsUs[%d] = %v",
				j, res.Timestamps[j]*1e6, j, res.TimestampsUs[j])
		}
	}
}

// TestAssembleMicrosecondGrid pins the microsecond grid at unit granularity
// (timestamp-precision D5): the anchor sits on an absolute microsecond
// boundary even when `from` carries a sub-width offset, rows land by the
// floor assignment SQL's bucket expression produces, and TimestampsUs
// carries the exact integer axis.
func TestAssembleMicrosecondGrid(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "thrust", "thrust")
	refs := []ChannelRef{{Channel: ch}}

	// from/to carry offsets of 250 and 3250 microseconds from the
	// epoch-aligned base; 3 buckets over the 3000-microsecond span ->
	// width 1000 microseconds. The anchor floors to the width boundary at
	// or before `from` — base is epoch-aligned, so the anchor is base_us
	// even though `from` sits 250 microseconds into the first bucket.
	from := base.Add(250 * time.Microsecond)
	to := base.Add(3250 * time.Microsecond)
	anchorUs := base.UnixMicro()

	// Samples at +1250 and +2250 microseconds: SQL's floor expression
	// assigns them to the +1000 and +2000-microsecond buckets, rendered
	// here as epoch-seconds floats — what the query returns for those rows.
	render := func(bucketUs int64) float64 { return float64(anchorUs+bucketUs) / 1e6 }
	rows := [][]any{
		{ch.ID.String(), render(1000), 1.0, 1.5, 2.0},
		{ch.ID.String(), render(2000), 3.0, 3.5, 4.0},
	}

	results, err := Assemble(refs, rows, from, to, 3)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	res := results[0]
	// Buckets at +0/+1000/+2000/+3000 microseconds start before `to`
	// (+3250): four.
	if len(res.Values) != 4 {
		t.Fatalf("grid size = %d, want 4", len(res.Values))
	}
	if res.Values[0] != nil || res.Values[3] != nil {
		t.Errorf("buckets 0/3 = %v/%v, want nil gaps", res.Values[0], res.Values[3])
	}
	if res.Values[1] == nil || *res.Values[1] != 1.5 {
		t.Errorf("bucket 1 = %v, want 1.5", res.Values[1])
	}
	if res.Values[2] == nil || *res.Values[2] != 3.5 {
		t.Errorf("bucket 2 = %v, want 3.5", res.Values[2])
	}
	for j, want := range []int64{0, 1000, 2000, 3000} {
		if res.TimestampsUs[j] != float64(anchorUs+want) {
			t.Errorf("timestampsUs[%d] = %v, want %v", j, res.TimestampsUs[j], float64(anchorUs+want))
		}
	}
}

func TestAssembleDenseGrid(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "thrust", "thrust")
	refs := []ChannelRef{{Channel: ch}}

	// 100s span, bucket width 10s (10000000 us) -> 10 buckets anchored at
	// base (epoch-aligned).
	from, to := base, base.Add(100*time.Second)
	bucketUs := BucketMicroseconds(from, to, 10) // 10000000

	// Provide samples for buckets 0, 2, and 9; leave the rest as gaps.
	// Rows carry (channel, bucket, min, avg, max).
	anchor := float64(from.Unix())
	rows := [][]any{
		{ch.ID.String(), anchor + 0, 1.0, 1.5, 2.0},
		{ch.ID.String(), anchor + 20, 2.0, 2.5, 3.0},
		{ch.ID.String(), anchor + 90, nil, nil, nil}, // all-NULL bucket -> gap
	}

	results, err := Assemble(refs, rows, from, to, 10)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("results = %d, want 1", len(results))
	}
	res := results[0]
	if len(res.Timestamps) != 10 || len(res.Values) != 10 ||
		len(res.ValuesMin) != 10 || len(res.ValuesMax) != 10 {
		t.Fatalf("grid size = %d/%d/%d/%d, want 10/10/10/10",
			len(res.Timestamps), len(res.Values), len(res.ValuesMin), len(res.ValuesMax))
	}
	// Timestamps ascend by the bucket width from the microsecond-anchored
	// anchor; TimestampsUs carries the same axis as exact integers.
	anchorUs := from.UnixMicro()
	for i := 1; i < 10; i++ {
		if got, want := res.Timestamps[i]-res.Timestamps[i-1], float64(bucketUs)/1e6; math.Abs(got-want) > 1e-9 {
			t.Fatalf("timestamp[%d]-timestamp[%d] = %v, want %v", i, i-1, got, want)
		}
		if want := float64(anchorUs + int64(i)*int64(bucketUs)); res.TimestampsUs[i] != want {
			t.Fatalf("timestampsUs[%d] = %v, want %v", i, res.TimestampsUs[i], want)
		}
	}
	// Filled buckets carry min/avg/max; empty buckets are nil in ALL three
	// arrays (gap semantics unchanged).
	filled := []struct {
		i             int
		min, avg, max float64
	}{
		{0, 1.0, 1.5, 2.0},
		{2, 2.0, 2.5, 3.0},
	}
	for _, f := range filled {
		if res.ValuesMin[f.i] == nil || *res.ValuesMin[f.i] != f.min {
			t.Errorf("bucket %d min = %v, want %v", f.i, res.ValuesMin[f.i], f.min)
		}
		if res.Values[f.i] == nil || *res.Values[f.i] != f.avg {
			t.Errorf("bucket %d avg = %v, want %v", f.i, res.Values[f.i], f.avg)
		}
		if res.ValuesMax[f.i] == nil || *res.ValuesMax[f.i] != f.max {
			t.Errorf("bucket %d max = %v, want %v", f.i, res.ValuesMax[f.i], f.max)
		}
	}
	for _, i := range []int{1, 3, 4, 5, 6, 7, 8} {
		if res.Values[i] != nil || res.ValuesMin[i] != nil || res.ValuesMax[i] != nil {
			t.Errorf("bucket %d = %v/%v/%v, want nil gaps in all arrays",
				i, res.Values[i], res.ValuesMin[i], res.ValuesMax[i])
		}
	}
	if res.Values[9] != nil || res.ValuesMin[9] != nil || res.ValuesMax[9] != nil {
		t.Errorf("bucket 9 (all-NULL aggregates) = %v/%v/%v, want nil in all arrays",
			res.Values[9], res.ValuesMin[9], res.ValuesMax[9])
	}
}

// TestAssembleEnvelopeInvariant pins the column placement: every filled
// bucket carries its triple in the right array (distinguishable values catch
// a min/max swap), every empty bucket is null in all three arrays. The
// min <= avg <= max ordering is a property of SQL's aggregates over live
// data — the synthetic triples are ordered by construction, so the ordering
// check below is belt-and-braces documentation, and the live pin is the
// smoke envelope case.
func TestAssembleEnvelopeInvariant(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "vib", "vib")
	refs := []ChannelRef{{Channel: ch}}

	// 30s span, 10 buckets -> 3s width; every bucket filled with a
	// distinguishable triple, including a zero-width one.
	from, to := base, base.Add(30*time.Second)
	triples := [][3]float64{
		{0, 0, 0}, {-1, 0, 1}, {2, 5, 8}, {-0.5, -0.25, 0},
		{100, 100, 100}, {-3, -2.5, -2}, {0.1, 0.2, 0.3}, {7, 7.5, 8},
		{-1000, 0, 1000}, {1, 1.000001, 1.000002},
	}
	anchor := float64(from.Unix())
	rows := make([][]any, 0, len(triples))
	for i, tr := range triples {
		rows = append(rows, []any{ch.ID.String(), anchor + float64(i)*3, tr[0], tr[1], tr[2]})
	}

	results, err := Assemble(refs, rows, from, to, 10)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	res := results[0]
	for i, tr := range triples {
		if res.ValuesMin[i] == nil || res.Values[i] == nil || res.ValuesMax[i] == nil {
			t.Fatalf("bucket %d = %v/%v/%v, want the filled triple",
				i, res.ValuesMin[i], res.Values[i], res.ValuesMax[i])
		}
		min, avg, max := *res.ValuesMin[i], *res.Values[i], *res.ValuesMax[i]
		if min != tr[0] || avg != tr[1] || max != tr[2] {
			t.Errorf("bucket %d = (%v, %v, %v), want (%v, %v, %v) — columns misplaced",
				i, min, avg, max, tr[0], tr[1], tr[2])
		}
		// Belt-and-braces: ordered by construction, so this can only trip
		// if the equality check above is removed — it documents the
		// contract, not the pin.
		if !(min <= avg && avg <= max) {
			t.Errorf("bucket %d violates min <= avg <= max: %v <= %v <= %v", i, min, avg, max)
		}
	}
}

// TestAssembleRejectsMixedNullRow pins the all-or-nothing null contract
// (CR-1-1): a row with some aggregates present and others null would emit a
// wire response violating the documented "null in all arrays" semantics.
// Unreachable from the current SQL shape (Trino aggregates over one non-NULL
// set) — this is drift protection in the package's fail-loud style, the same
// treatment a query/grid disagreement gets.
func TestAssembleRejectsMixedNullRow(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "vib", "vib")
	refs := []ChannelRef{{Channel: ch}}
	from, to := base, base.Add(30*time.Second)
	anchor := float64(from.Unix())

	rows := [][]any{
		{ch.ID.String(), anchor, 1.0, nil, 3.0}, // min present, avg null
	}
	if _, err := Assemble(refs, rows, from, to, 10); err == nil {
		t.Fatal("Assemble accepted a mixed null/float row, want an error")
	}

	// The all-null row remains valid (the empty-bucket shape).
	rows = [][]any{{ch.ID.String(), anchor, nil, nil, nil}}
	results, err := Assemble(refs, rows, from, to, 10)
	if err != nil {
		t.Fatalf("Assemble rejected an all-null row: %v", err)
	}
	if results[0].ValuesMin[0] != nil || results[0].Values[0] != nil ||
		results[0].ValuesMax[0] != nil {
		t.Error("all-null row should leave the bucket null in all arrays")
	}
}

func TestAssembleMultipleChannelsInterleaved(t *testing.T) {
	runID := uuid.New()
	chA := channel(runID, "a", "a")
	chB := channel(runID, "b", "b")
	refs := []ChannelRef{{Channel: chA}, {Channel: chB}}

	from, to := base, base.Add(30*time.Second) // bucket width 3s -> 10 buckets
	anchor := float64(from.Unix())
	rows := [][]any{
		{chA.ID.String(), anchor + 0, 0.5, 1.0, 1.5},
		{chB.ID.String(), anchor + 3, 1.5, 2.0, 2.5},
		{chA.ID.String(), anchor + 27, 2.5, 3.0, 3.5},
	}

	results, err := Assemble(refs, rows, from, to, 10)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	byName := map[string]Result{}
	for _, r := range results {
		byName[r.Channel.Name] = r
	}
	a := byName["a"]
	if a.Values[0] == nil || *a.Values[0] != 1.0 {
		t.Errorf("a[0] = %v, want 1.0", a.Values[0])
	}
	if a.ValuesMin[0] == nil || *a.ValuesMin[0] != 0.5 ||
		a.ValuesMax[0] == nil || *a.ValuesMax[0] != 1.5 {
		t.Errorf("a[0] envelope = %v/%v, want 0.5/1.5", a.ValuesMin[0], a.ValuesMax[0])
	}
	if a.Values[9] == nil || *a.Values[9] != 3.0 {
		t.Errorf("a[9] = %v, want 3.0", a.Values[9])
	}
	b := byName["b"]
	if b.Values[1] == nil || *b.Values[1] != 2.0 {
		t.Errorf("b[1] = %v, want 2.0", b.Values[1])
	}
	if b.Values[0] != nil || b.ValuesMin[0] != nil || b.ValuesMax[0] != nil {
		t.Errorf("b[0] = %v/%v/%v, want nil in all arrays", b.Values[0], b.ValuesMin[0], b.ValuesMax[0])
	}
}

func TestAssembleRejectsBadRows(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "a", "a")
	refs := []ChannelRef{{Channel: ch}}
	from, to := base, base.Add(30*time.Second)

	t.Run("wrong column count", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{ch.ID.String(), 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "5") {
			t.Errorf("err = %v, want column-count error", err)
		}
	})
	t.Run("unknown channel", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{uuid.New().String(), 1.0, 1.0, 1.0, 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "unexpected channel") {
			t.Errorf("err = %v, want unexpected-channel error", err)
		}
	})
	t.Run("non-float value", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{ch.ID.String(), 1.0, "x", 1.0, 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "want float or null") {
			t.Errorf("err = %v, want value-type error", err)
		}
	})
	t.Run("bucket outside grid", func(t *testing.T) {
		// A bucket far beyond the range must be rejected, not silently dropped.
		far := float64(from.Unix()) + 100000
		_, err := Assemble(refs, [][]any{{ch.ID.String(), far, 1.0, 1.0, 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "outside") {
			t.Errorf("err = %v, want outside-grid error", err)
		}
	})
}

// ---- Service.Query ----

func TestServiceQueryValidatesInput(t *testing.T) {
	ch := channel(uuid.New(), "a", "a")
	svc := NewService(&fakeChannels{channels: map[uuid.UUID]store.TsChannel{ch.ID: ch}},
		&fakeReader{}, Config{Catalog: "iceberg", Namespace: "telemetry"})

	t.Run("empty channels", func(t *testing.T) {
		_, err := svc.Query(context.Background(), nil, base, base.Add(time.Hour), 10)
		var inv *InvalidError
		if !errors.As(err, &inv) || !strings.Contains(err.Error(), "must not be empty") {
			t.Errorf("err = %v, want empty-channels InvalidError", err)
		}
	})
	t.Run("too many channels", func(t *testing.T) {
		ids := make([]uuid.UUID, MaxChannels+1)
		for i := range ids {
			ids[i] = uuid.New()
		}
		_, err := svc.Query(context.Background(), ids, base, base.Add(time.Hour), 10)
		var inv *InvalidError
		if !errors.As(err, &inv) || !strings.Contains(err.Error(), "at most") {
			t.Errorf("err = %v, want too-many-channels InvalidError", err)
		}
	})
	t.Run("from not before to", func(t *testing.T) {
		_, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base.Add(time.Hour), base, 10)
		var inv *InvalidError
		if !errors.As(err, &inv) || !strings.Contains(err.Error(), "before to") {
			t.Errorf("err = %v, want range InvalidError", err)
		}
	})
	t.Run("unknown channel", func(t *testing.T) {
		_, err := svc.Query(context.Background(), []uuid.UUID{uuid.New()}, base, base.Add(time.Hour), 10)
		var inv *InvalidError
		if !errors.As(err, &inv) || !strings.Contains(err.Error(), "channel not found") {
			t.Errorf("err = %v, want channel-not-found InvalidError", err)
		}
	})
}

func TestServiceQueryDedupsAndOrders(t *testing.T) {
	runID := uuid.New()
	chA := channel(runID, "a", "a")
	chB := channel(runID, "b", "b")
	reader := &fakeReader{rows: [][]any{}}
	svc := NewService(&fakeChannels{channels: map[uuid.UUID]store.TsChannel{
		chA.ID: chA, chB.ID: chB,
	}}, reader, Config{Catalog: "iceberg", Namespace: "telemetry"})

	// Ask for B, A, then B again: duplicates drop, order preserves.
	results, err := svc.Query(context.Background(),
		[]uuid.UUID{chB.ID, chA.ID, chB.ID}, base, base.Add(time.Hour), 10)
	if err != nil {
		t.Fatalf("Query: %v", err)
	}
	if len(results) != 2 {
		t.Fatalf("results = %d, want 2 (deduped)", len(results))
	}
	if results[0].Channel.Name != "b" || results[1].Channel.Name != "a" {
		t.Errorf("order = [%s, %s], want [b, a]", results[0].Channel.Name, results[1].Channel.Name)
	}
	// The SQL carries one branch per unique channel.
	if n := strings.Count(reader.sql, "UNION ALL"); n != 1 {
		t.Errorf("SQL branches = %d, want 1 (deduped)", n)
	}
}

func TestServiceQueryPropagatesReaderError(t *testing.T) {
	ch := channel(uuid.New(), "a", "a")
	boom := errors.New("trino unavailable")
	svc := NewService(&fakeChannels{channels: map[uuid.UUID]store.TsChannel{ch.ID: ch}},
		&fakeReader{err: boom}, Config{Catalog: "iceberg", Namespace: "telemetry"})

	_, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 10)
	if !errors.Is(err, boom) {
		t.Errorf("err = %v, want the reader error", err)
	}
	var inv *InvalidError
	if errors.As(err, &inv) {
		t.Errorf("reader error misclassified as InvalidError: %v", err)
	}
}

func TestServiceQueryClampsBuckets(t *testing.T) {
	ch := channel(uuid.New(), "a", "a")
	reader := &fakeReader{}
	svc := NewService(&fakeChannels{channels: map[uuid.UUID]store.TsChannel{ch.ID: ch}},
		reader, Config{Catalog: "iceberg", Namespace: "telemetry"})

	// Out-of-range buckets clamp to the documented 1..10000 bound (design
	// D5 / schema comment) rather than resetting to the default. The 1h
	// span is 3600000000 us: clamped to 1 bucket -> width 3600000000 us;
	// clamped to MaxBuckets (10000) -> width 360000 us (360 ms).
	if _, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 0); err != nil {
		t.Fatalf("Query(0): %v", err)
	}
	if !strings.Contains(reader.sql, "* 1000000 / 3600000000) * 3600000000 / 1000000.0") {
		t.Errorf("buckets=0 did not clamp to 1 (bucket width 3600000000 us):\n%s", reader.sql)
	}
	if _, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 999999); err != nil {
		t.Fatalf("Query(huge): %v", err)
	}
	if !strings.Contains(reader.sql, "* 1000000 / 360000) * 360000 / 1000000.0") {
		t.Errorf("huge buckets did not clamp to MaxBuckets (bucket width 360000 us):\n%s", reader.sql)
	}
}

// TestServiceQueryCastsValues covers R-1 (review round 1): value columns
// must be cast to double in the generated SQL.
func TestServiceQueryCastsValues(t *testing.T) {
	ch := channel(uuid.New(), "thrust", "thrust")
	reader := &fakeReader{}
	svc := NewService(&fakeChannels{channels: map[uuid.UUID]store.TsChannel{ch.ID: ch}},
		reader, Config{Catalog: "iceberg", Namespace: "telemetry"})

	if _, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 10); err != nil {
		t.Fatalf("Query: %v", err)
	}
	if !strings.Contains(reader.sql, `cast("thrust" AS double) AS val`) {
		t.Errorf("value column not cast to double:\n%s", reader.sql)
	}
}
