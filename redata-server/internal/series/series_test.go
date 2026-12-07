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

// ---- BucketSeconds ----

func TestBucketSeconds(t *testing.T) {
	tests := []struct {
		name    string
		span    time.Duration
		buckets int
		want    int
	}{
		{"even split", 100 * time.Second, 10, 10},
		{"rounds up", 101 * time.Second, 10, 11},
		{"floors at 1s", 5 * time.Second, 1200, 1},
		{"sub-second span floors at 1s", 500 * time.Millisecond, 1200, 1},
		{"single second many buckets", 1 * time.Second, 10000, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := BucketSeconds(base, base.Add(tt.span), tt.buckets)
			if got != tt.want {
				t.Errorf("BucketSeconds(span=%v, buckets=%d) = %d, want %d", tt.span, tt.buckets, got, tt.want)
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
	// Bucket width: 3600s / 60 = 60.
	if !strings.Contains(sql, "/ 60) * 60") {
		t.Errorf("missing bucket width 60:\n%s", sql)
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

	// Sub-second from/to: a 10.5s span with 1 bucket (width 10). A row at
	// +10.2s is inside the SQL predicate (ts < +10.5) and lands in bucket
	// +10; truncating `to` to whole seconds for the grid count (old
	// behavior) made the grid one bucket wide and the row's bucket fell
	// outside it — a spurious "series bucket falls outside the requested
	// grid" error.
	from := base.Add(500 * time.Millisecond)
	to := base.Add(10500 * time.Millisecond)
	anchor := float64(base.Unix()) // base is epoch-aligned
	rows := [][]any{
		{ch.ID.String(), anchor + 10, 5.5},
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
}

func TestAssembleDenseGrid(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "thrust", "thrust")
	refs := []ChannelRef{{Channel: ch}}

	// 100s span, bucket width 10 -> 10 buckets anchored at base (epoch-aligned).
	from, to := base, base.Add(100*time.Second)
	bucketSec := BucketSeconds(from, to, 10) // 10

	// Provide samples for buckets 0, 2, and 9; leave the rest as gaps.
	anchor := float64(from.Unix())
	rows := [][]any{
		{ch.ID.String(), anchor + 0, 1.5},
		{ch.ID.String(), anchor + 20, 2.5},
		{ch.ID.String(), anchor + 90, nil}, // all-NULL bucket -> gap
	}

	results, err := Assemble(refs, rows, from, to, 10)
	if err != nil {
		t.Fatalf("Assemble: %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("results = %d, want 1", len(results))
	}
	res := results[0]
	if len(res.Timestamps) != 10 || len(res.Values) != 10 {
		t.Fatalf("grid size = %d/%d, want 10/10", len(res.Timestamps), len(res.Values))
	}
	// Timestamps ascend by bucketSec from the anchor.
	for i := 1; i < 10; i++ {
		if got, want := res.Timestamps[i]-res.Timestamps[i-1], float64(bucketSec); math.Abs(got-want) > 1e-9 {
			t.Fatalf("timestamp[%d]-timestamp[%d] = %v, want %v", i, i-1, got, want)
		}
	}
	// Filled buckets carry their value; empty buckets are nil.
	if res.Values[0] == nil || *res.Values[0] != 1.5 {
		t.Errorf("bucket 0 = %v, want 1.5", res.Values[0])
	}
	if res.Values[2] == nil || *res.Values[2] != 2.5 {
		t.Errorf("bucket 2 = %v, want 2.5", res.Values[2])
	}
	for _, i := range []int{1, 3, 4, 5, 6, 7, 8} {
		if res.Values[i] != nil {
			t.Errorf("bucket %d = %v, want nil gap", i, res.Values[i])
		}
	}
	if res.Values[9] != nil {
		t.Errorf("bucket 9 (all-NULL avg) = %v, want nil", res.Values[9])
	}
}

func TestAssembleMultipleChannelsInterleaved(t *testing.T) {
	runID := uuid.New()
	chA := channel(runID, "a", "a")
	chB := channel(runID, "b", "b")
	refs := []ChannelRef{{Channel: chA}, {Channel: chB}}

	from, to := base, base.Add(30*time.Second) // bucket width 3 -> 10 buckets
	anchor := float64(from.Unix())
	rows := [][]any{
		{chA.ID.String(), anchor + 0, 1.0},
		{chB.ID.String(), anchor + 3, 2.0},
		{chA.ID.String(), anchor + 27, 3.0},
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
	if a.Values[9] == nil || *a.Values[9] != 3.0 {
		t.Errorf("a[9] = %v, want 3.0", a.Values[9])
	}
	b := byName["b"]
	if b.Values[1] == nil || *b.Values[1] != 2.0 {
		t.Errorf("b[1] = %v, want 2.0", b.Values[1])
	}
	if b.Values[0] != nil {
		t.Errorf("b[0] = %v, want nil", b.Values[0])
	}
}

func TestAssembleRejectsBadRows(t *testing.T) {
	runID := uuid.New()
	ch := channel(runID, "a", "a")
	refs := []ChannelRef{{Channel: ch}}
	from, to := base, base.Add(30*time.Second)

	t.Run("wrong column count", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{ch.ID.String(), 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "3") {
			t.Errorf("err = %v, want column-count error", err)
		}
	})
	t.Run("unknown channel", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{uuid.New().String(), 1.0, 1.0}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "unexpected channel") {
			t.Errorf("err = %v, want unexpected-channel error", err)
		}
	})
	t.Run("non-float value", func(t *testing.T) {
		_, err := Assemble(refs, [][]any{{ch.ID.String(), 1.0, "x"}}, from, to, 10)
		if err == nil || !strings.Contains(err.Error(), "want float or null") {
			t.Errorf("err = %v, want value-type error", err)
		}
	})
	t.Run("bucket outside grid", func(t *testing.T) {
		// A bucket far beyond the range must be rejected, not silently dropped.
		far := float64(from.Unix()) + 100000
		_, err := Assemble(refs, [][]any{{ch.ID.String(), far, 1.0}}, from, to, 10)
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
	// D5 / schema comment) rather than resetting to the default.
	if _, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 0); err != nil {
		t.Fatalf("Query(0): %v", err)
	}
	if !strings.Contains(reader.sql, "/ 3600) * 3600") {
		t.Errorf("buckets=0 did not clamp to 1 (bucket width 3600):\n%s", reader.sql)
	}
	if _, err := svc.Query(context.Background(), []uuid.UUID{ch.ID}, base, base.Add(time.Hour), 999999); err != nil {
		t.Fatalf("Query(huge): %v", err)
	}
	if !strings.Contains(reader.sql, "/ 1) * 1") {
		t.Errorf("huge buckets did not clamp to MaxBuckets (bucket width 1):\n%s", reader.sql)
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
