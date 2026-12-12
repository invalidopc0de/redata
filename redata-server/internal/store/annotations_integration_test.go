package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The annotation store (annotations design D1): the list ordering, the
// metadata array's insertion order, the cascade/set-null foreign keys, the
// non-empty-name check, and microsecond anchor precision.

// seedAnnotationChannel inserts a channel directly (the upsert path needs
// a stream; the tag tests only need the catalog row).
func seedAnnotationChannel(t *testing.T, p *Postgres, runID uuid.UUID, name string) uuid.UUID {
	t.Helper()
	stream, err := p.ResolveStream(context.Background(), runID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}
	var id uuid.UUID
	err = p.pool.QueryRow(context.Background(),
		`INSERT INTO redata_ts_channels (run_id, stream_id, name, qualified_name, source_column, iceberg_column)
		 VALUES ($1, $2, $3, $3, $3, $3) RETURNING channel_id`,
		runID, stream.ID, name).Scan(&id)
	if err != nil {
		t.Fatalf("seeding channel %q: %v", name, err)
	}
	return id
}

func TestAnnotationCreateAndList(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "annot store run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	channelID := seedAnnotationChannel(t, p, run.ID, "if_i")

	base := time.Date(2026, 12, 10, 8, 0, 0, 123456000, time.UTC)
	end := base.Add(5 * time.Minute)

	// Inserted out of list order on purpose: the ORDER BY (start, then
	// name) is the query contract, not the insert order.
	point, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, TStart: base.Add(time.Hour), Name: "zeta",
		Metadata: []AnnotationKeyValue{{Key: "phase", Value: "coast"}},
	})
	if err != nil {
		t.Fatalf("CreateAnnotation(point): %v", err)
	}
	span, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, ChannelID: &channelID, TStart: base, TEnd: &end, Name: "alpha",
	})
	if err != nil {
		t.Fatalf("CreateAnnotation(span): %v", err)
	}
	if _, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, TStart: base, Name: "beta",
	}); err != nil {
		t.Fatalf("CreateAnnotation(beta): %v", err)
	}

	list, err := p.ListAnnotations(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListAnnotations: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("list = %d tags, want 3", len(list))
	}
	// Start order first: the two at `base` come before the +1h point;
	// within the same start, name order ("alpha" < "beta").
	if list[0].Name != "alpha" || list[1].Name != "beta" || list[2].Name != "zeta" {
		t.Errorf("list order = [%s %s %s], want [alpha beta zeta]",
			list[0].Name, list[1].Name, list[2].Name)
	}

	// The span round-trips its channel, end, and metadata shape.
	if span.ChannelID == nil || *span.ChannelID != channelID {
		t.Errorf("span channel = %v, want %s", span.ChannelID, channelID)
	}
	if span.TEnd == nil || !span.TEnd.Equal(end) {
		t.Errorf("span end = %v, want %v", span.TEnd, end)
	}
	if point.TEnd != nil {
		t.Errorf("point end = %v, want nil", point.TEnd)
	}
	if len(point.Metadata) != 1 || point.Metadata[0].Key != "phase" || point.Metadata[0].Value != "coast" {
		t.Errorf("point metadata = %+v, want the one pair", point.Metadata)
	}
	if span.Metadata == nil || len(span.Metadata) != 0 {
		t.Errorf("span metadata = %+v, want the empty list (not nil)", span.Metadata)
	}

	// Microsecond anchor precision survives the round trip
	// (REQ-data.us-precision): 123456 microseconds, not a millisecond floor.
	if point.TStart.Nanosecond() != 123456000 {
		t.Errorf("anchor nanos = %d, want 123456000", point.TStart.Nanosecond())
	}

	// An unknown run lists nothing (the resolver keeps the loud reference).
	empty, err := p.ListAnnotations(ctx, uuid.New())
	if err != nil || len(empty) != 0 {
		t.Errorf("ListAnnotations(unknown) = %v, %v; want empty, nil", empty, err)
	}
}

func TestAnnotationMetadataOrderPreserved(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "annot order run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	// A repeated key and a deliberate order: the JSONB array is the
	// storage form precisely so insertion order survives.
	kvs := []AnnotationKeyValue{
		{Key: "z", Value: "1"},
		{Key: "a", Value: "2"},
		{Key: "z", Value: "3"},
		{Key: "m", Value: "4"},
	}
	created, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, TStart: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC),
		Name: "ordered", Metadata: kvs,
	})
	if err != nil {
		t.Fatalf("CreateAnnotation: %v", err)
	}
	list, err := p.ListAnnotations(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListAnnotations: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("list = %d, want 1", len(list))
	}
	got := list[0].Metadata
	if len(got) != len(kvs) {
		t.Fatalf("metadata = %+v, want %d pairs", got, len(kvs))
	}
	for i := range kvs {
		if got[i] != kvs[i] {
			t.Errorf("metadata[%d] = %+v, want %+v", i, got[i], kvs[i])
		}
	}
	if created.ID == uuid.Nil {
		t.Error("created id is nil")
	}
}

func TestAnnotationUpdateAndDelete(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "annot mutate run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	created, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, TStart: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC),
		Name: "old", Metadata: []AnnotationKeyValue{{Key: "a", Value: "1"}},
	})
	if err != nil {
		t.Fatalf("CreateAnnotation: %v", err)
	}

	// Name only: metadata keeps its value.
	newName := "new"
	renamed, err := p.UpdateAnnotation(ctx, created.ID, AnnotationUpdate{Name: &newName})
	if err != nil {
		t.Fatalf("UpdateAnnotation(name): %v", err)
	}
	if renamed.Name != "new" || len(renamed.Metadata) != 1 || renamed.Metadata[0].Value != "1" {
		t.Errorf("rename = %+v, want name changed, metadata kept", renamed)
	}

	// Metadata only: the name keeps its value.
	empty := []AnnotationKeyValue{}
	cleared, err := p.UpdateAnnotation(ctx, created.ID, AnnotationUpdate{Metadata: &empty})
	if err != nil {
		t.Fatalf("UpdateAnnotation(metadata): %v", err)
	}
	if cleared.Name != "new" || len(cleared.Metadata) != 0 {
		t.Errorf("metadata clear = %+v, want name kept, metadata empty", cleared)
	}

	if err := p.DeleteAnnotation(ctx, created.ID); err != nil {
		t.Fatalf("DeleteAnnotation: %v", err)
	}
	if err := p.DeleteAnnotation(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second delete = %v, want ErrNotFound", err)
	}
	if _, err := p.UpdateAnnotation(ctx, created.ID, AnnotationUpdate{Name: &newName}); !errors.Is(err, ErrNotFound) {
		t.Errorf("update of deleted = %v, want ErrNotFound", err)
	}
}

func TestAnnotationForeignKeys(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "annot fk run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	channelID := seedAnnotationChannel(t, p, run.ID, "if_i")
	start := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)

	// Unknown run and unknown channel: ErrNotFound (the resolver turns
	// these into the verbatim rejection messages).
	if _, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: uuid.New(), TStart: start, Name: "x",
	}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown run = %v, want ErrNotFound", err)
	}
	if _, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, ChannelID: uuidptr(uuid.New()), TStart: start, Name: "x",
	}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown channel = %v, want ErrNotFound", err)
	}

	// A channel delete leaves the tag run-level (SET NULL), not destroyed.
	tag, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID: run.ID, ChannelID: &channelID, TStart: start, Name: "linked",
	})
	if err != nil {
		t.Fatalf("CreateAnnotation(linked): %v", err)
	}
	if _, err := p.pool.Exec(ctx, `DELETE FROM redata_ts_channels WHERE channel_id = $1`, channelID); err != nil {
		t.Fatalf("deleting channel: %v", err)
	}
	list, err := p.ListAnnotations(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListAnnotations: %v", err)
	}
	if len(list) != 1 || list[0].ID != tag.ID || list[0].ChannelID != nil {
		t.Errorf("after channel delete = %+v, want the tag with a null channel", list)
	}

	// A run delete cascades its tags away.
	if err := p.DeleteRun(ctx, run.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}
	after, err := p.ListAnnotations(ctx, run.ID)
	if err != nil || len(after) != 0 {
		t.Errorf("after run delete = %v, %v; want empty, nil", after, err)
	}
}

func TestAnnotationEmptyNameRejected(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "annot name run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	// The resolver rejects empty names before the store; the check
	// constraint is the backstop for direct SQL (and any future writer).
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_annotations (run_id, t_start, name) VALUES ($1, now(), '')`,
		run.ID); err == nil {
		t.Error("empty name accepted; want a check violation")
	}
}

func uuidptr(id uuid.UUID) *uuid.UUID { return &id }
