package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

// snapshotFixture creates a run with two channels (one fully populated, one
// bare) and returns the run plus both channels.
func snapshotFixture(t *testing.T, p *Postgres) (Run, TsChannel, TsChannel) {
	t.Helper()
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "snapshot run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tsMax := tsMin.Add(time.Hour)
	unit := "lbf"
	rowCount := int64(600)
	thrust, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, Name: "thrust", Unit: &unit,
		SourceColumn: "thrust [lbf]", IcebergColumn: "thrust",
		RowCount: &rowCount, TsMin: &tsMin, TsMax: &tsMax,
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(thrust): %v", err)
	}
	temp, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, Name: "temp", SourceColumn: "temp", IcebergColumn: "temp",
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(temp): %v", err)
	}
	return run, thrust, temp
}

// freezeResolved resolves ids the way capture does and maps them onto the
// frozen payload rows.
func freezeResolved(t *testing.T, p *Postgres, ids []uuid.UUID) []PlotSnapshotChannel {
	t.Helper()
	resolved, missing, err := p.GetTsChannelsByIDs(context.Background(), ids)
	if err != nil {
		t.Fatalf("GetTsChannelsByIDs: %v", err)
	}
	if len(missing) > 0 {
		t.Fatalf("GetTsChannelsByIDs reported missing %v, want none", missing)
	}
	frozen := make([]PlotSnapshotChannel, 0, len(resolved))
	for _, ch := range resolved {
		frozen = append(frozen, PlotSnapshotChannel{
			ID: ch.ID, Name: ch.Name, Unit: ch.Unit, SourceColumn: ch.SourceColumn,
			RowCount: ch.RowCount, TsMin: ch.TsMin, TsMax: ch.TsMax,
			RunID: ch.RunID, RunName: ch.RunName,
		})
	}
	return frozen
}

func TestPlotSnapshotLifecycle(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, thrust, temp := snapshotFixture(t, p)
	frozen := freezeResolved(t, p, []uuid.UUID{thrust.ID, temp.ID})

	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.Add(time.Hour)
	snap, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: to, Buckets: 1200, Channels: frozen,
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}
	if len(snap.Code) != codeLength {
		t.Errorf("code %q has length %d, want %d", snap.Code, len(snap.Code), codeLength)
	}
	if snap.Name != nil {
		t.Errorf("new snapshot name = %q, want nil", *snap.Name)
	}
	if snap.CreatedAt.IsZero() {
		t.Error("created_at not initialized")
	}

	// The definition round-trips: range, buckets, and the frozen catalog
	// rows (labels, units, stats, run identity) exactly as captured.
	got, err := p.GetPlotSnapshot(ctx, snap.Code)
	if err != nil {
		t.Fatalf("GetPlotSnapshot: %v", err)
	}
	if got.Code != snap.Code {
		t.Errorf("code = %q, want %q", got.Code, snap.Code)
	}
	if !got.RangeFrom.Equal(from) || !got.RangeTo.Equal(to) {
		t.Errorf("range = [%v, %v], want [%v, %v]", got.RangeFrom, got.RangeTo, from, to)
	}
	if got.Buckets != 1200 {
		t.Errorf("buckets = %d, want 1200", got.Buckets)
	}
	if len(got.Channels) != 2 {
		t.Fatalf("channels = %+v, want 2", got.Channels)
	}
	// Input order is preserved (plot order).
	if got.Channels[0].ID != thrust.ID || got.Channels[1].ID != temp.ID {
		t.Errorf("channel order = [%v, %v], want [thrust, temp]",
			got.Channels[0].ID, got.Channels[1].ID)
	}
	first := got.Channels[0]
	if first.Name != "thrust" || first.Unit == nil || *first.Unit != "lbf" ||
		first.SourceColumn != "thrust [lbf]" || first.RunName != "snapshot run" {
		t.Errorf("frozen channel lost metadata: %+v", first)
	}
	if first.RowCount == nil || *first.RowCount != 600 {
		t.Errorf("row_count = %v, want 600", first.RowCount)
	}
	if first.TsMin == nil || first.TsMax == nil ||
		!first.TsMin.Equal(*thrust.TsMin) || !first.TsMax.Equal(*thrust.TsMax) {
		t.Errorf("ts range lost: %+v", first)
	}
	if got.Channels[1].Unit != nil || got.Channels[1].RowCount != nil ||
		got.Channels[1].TsMin != nil || got.Channels[1].TsMax != nil {
		t.Errorf("bare channel gained metadata: %+v", got.Channels[1])
	}

	if _, err := p.GetPlotSnapshot(ctx, "nosuchcode"); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetPlotSnapshot(unknown) = %v, want ErrNotFound", err)
	}
}

// TestPlotSnapshotZoomRoundTrip covers the zoom refinement (design D7,
// 2026-12-06): a capture taken zoomed stores the visible window alongside
// the queried range and it round-trips through the zoom columns — which
// also proves migration 00004 applied (the INSERT/SELECT name them). An
// unzoomed capture stores no window (both NULL).
func TestPlotSnapshotZoomRoundTrip(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, thrust, _ := snapshotFixture(t, p)
	frozen := freezeResolved(t, p, []uuid.UUID{thrust.ID})

	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.Add(time.Hour)
	quarter := from.Add(15 * time.Minute)
	half := from.Add(30 * time.Minute)

	// Zoomed capture: the queried range and the visible window coexist.
	zoomed, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: to, Buckets: 1200,
		ZoomFrom: &quarter, ZoomTo: &half,
		Channels: frozen,
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot(zoomed): %v", err)
	}
	got, err := p.GetPlotSnapshot(ctx, zoomed.Code)
	if err != nil {
		t.Fatalf("GetPlotSnapshot: %v", err)
	}
	if got.ZoomFrom == nil || !got.ZoomFrom.Equal(quarter) {
		t.Errorf("zoomFrom = %v, want %v", got.ZoomFrom, quarter)
	}
	if got.ZoomTo == nil || !got.ZoomTo.Equal(half) {
		t.Errorf("zoomTo = %v, want %v", got.ZoomTo, half)
	}
	if !got.RangeFrom.Equal(from) || !got.RangeTo.Equal(to) {
		t.Errorf("range = [%v, %v], want the queried range [%v, %v]",
			got.RangeFrom, got.RangeTo, from, to)
	}
	// The zoom window is plot content: the rename path leaves it untouched.
	name := "deck slide 3"
	renamed, err := p.RenamePlotSnapshot(ctx, zoomed.Code, &name)
	if err != nil {
		t.Fatalf("RenamePlotSnapshot: %v", err)
	}
	if renamed.ZoomFrom == nil || !renamed.ZoomFrom.Equal(quarter) ||
		renamed.ZoomTo == nil || !renamed.ZoomTo.Equal(half) {
		t.Errorf("rename disturbed the zoom window: (%v, %v)", renamed.ZoomFrom, renamed.ZoomTo)
	}

	// Unzoomed capture: both columns NULL.
	plain, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: to, Buckets: 1200, Channels: frozen,
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot(unzoomed): %v", err)
	}
	gotPlain, err := p.GetPlotSnapshot(ctx, plain.Code)
	if err != nil {
		t.Fatalf("GetPlotSnapshot(unzoomed): %v", err)
	}
	if gotPlain.ZoomFrom != nil || gotPlain.ZoomTo != nil {
		t.Errorf("unzoomed capture stored a zoom window: (%v, %v)",
			gotPlain.ZoomFrom, gotPlain.ZoomTo)
	}
}

func TestPlotSnapshotRename(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, thrust, temp := snapshotFixture(t, p)
	frozen := freezeResolved(t, p, []uuid.UUID{thrust.ID, temp.ID})
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	snap, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: from.Add(time.Hour), Buckets: 10, Channels: frozen,
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}

	// Setting the name is the only update path — and it touches nothing
	// else: the plot content is untouched (design D7's immutability).
	name := "deck slide 3"
	renamed, err := p.RenamePlotSnapshot(ctx, snap.Code, &name)
	if err != nil {
		t.Fatalf("RenamePlotSnapshot(set): %v", err)
	}
	if renamed.Name == nil || *renamed.Name != name {
		t.Errorf("name = %v, want %q", renamed.Name, name)
	}
	if !renamed.RangeFrom.Equal(from) || renamed.Buckets != 10 ||
		len(renamed.Channels) != 2 || renamed.Channels[0].ID != thrust.ID {
		t.Errorf("rename disturbed the plot content: %+v", renamed)
	}

	// A nil name clears it.
	cleared, err := p.RenamePlotSnapshot(ctx, snap.Code, nil)
	if err != nil {
		t.Fatalf("RenamePlotSnapshot(clear): %v", err)
	}
	if cleared.Name != nil {
		t.Errorf("name = %q after clear, want nil", *cleared.Name)
	}
	if len(cleared.Channels) != 2 {
		t.Errorf("channels after clear = %+v, want the frozen rows", cleared.Channels)
	}

	if _, err := p.RenamePlotSnapshot(ctx, "nosuchcode", &name); !errors.Is(err, ErrNotFound) {
		t.Errorf("RenamePlotSnapshot(unknown) = %v, want ErrNotFound", err)
	}
}

// TestPlotSnapshotSurvivesRunDeletion is the no-FK guarantee (design D9 /
// REQ-db.migration-snapshots): deleting the source run must not erase the
// citation — the snapshot keeps returning its frozen definition while the
// channels are gone (the open-time series query then fails loudly).
func TestPlotSnapshotSurvivesRunDeletion(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, thrust, temp := snapshotFixture(t, p)
	frozen := freezeResolved(t, p, []uuid.UUID{thrust.ID, temp.ID})
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	snap, err := p.CreatePlotSnapshot(ctx, PlotSnapshotCreate{
		RangeFrom: from, RangeTo: from.Add(time.Hour), Buckets: 10, Channels: frozen,
	})
	if err != nil {
		t.Fatalf("CreatePlotSnapshot: %v", err)
	}

	if err := p.DeleteRun(ctx, run.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}

	got, err := p.GetPlotSnapshot(ctx, snap.Code)
	if err != nil {
		t.Fatalf("GetPlotSnapshot after run deletion: %v", err)
	}
	if len(got.Channels) != 2 || got.Channels[0].RunName != "snapshot run" ||
		got.Buckets != 10 || !got.RangeFrom.Equal(from) {
		t.Errorf("snapshot disturbed by run deletion: %+v", got)
	}

	// The channels themselves are gone: resolve reports them missing.
	channels, missing, err := p.GetTsChannelsByIDs(ctx, []uuid.UUID{thrust.ID, temp.ID})
	if err != nil {
		t.Fatalf("GetTsChannelsByIDs after deletion: %v", err)
	}
	if len(channels) != 0 || len(missing) != 2 {
		t.Errorf("resolve after deletion = (%d found, %v missing), want (0, 2)", len(channels), missing)
	}
}

func TestGetTsChannelsByIDsOrderAndMissing(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, thrust, temp := snapshotFixture(t, p)
	missingA, missingB := uuid.New(), uuid.New()

	// Input order preserved, duplicates collapsed, missing ids reported in
	// input order (deduplicated).
	channels, missing, err := p.GetTsChannelsByIDs(ctx, []uuid.UUID{
		temp.ID, missingA, thrust.ID, missingB, temp.ID,
	})
	if err != nil {
		t.Fatalf("GetTsChannelsByIDs: %v", err)
	}
	if len(channels) != 2 || channels[0].ID != temp.ID || channels[1].ID != thrust.ID {
		t.Errorf("channels = %+v, want [temp, thrust] in input order", channels)
	}
	if len(missing) != 2 || missing[0] != missingA || missing[1] != missingB {
		t.Errorf("missing = %v, want [%v, %v] in input order", missing, missingA, missingB)
	}
	for _, ch := range channels {
		if ch.RunName != "snapshot run" {
			t.Errorf("channel %v run name = %q, want the joined run name", ch.ID, ch.RunName)
		}
	}

	// Empty input: nothing found, nothing missing.
	channels, missing, err = p.GetTsChannelsByIDs(ctx, nil)
	if err != nil || len(channels) != 0 || len(missing) != 0 {
		t.Errorf("GetTsChannelsByIDs(nil) = (%d, %v, %v), want empty", len(channels), missing, err)
	}
}
