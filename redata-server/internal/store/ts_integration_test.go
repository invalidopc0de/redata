package store

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// Small pointer helpers (the store API uses pointers for nullable columns).
func sptr(s string) *string       { return &s }
func i64ptr(i int64) *int64       { return &i }
func iptr(i int) *int             { return &i }
func tptr(t time.Time) *time.Time { return &t }

func TestTsChannelUpsertAndList(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "static fire #1", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	stream, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}

	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tsMax := tsMin.Add(time.Hour)

	ch, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		Unit: sptr("lbf"), SourceColumn: "thrust", IcebergColumn: "thrust",
		RowCount: i64ptr(10000), TsMin: tptr(tsMin), TsMax: tptr(tsMax),
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel: %v", err)
	}
	if ch.RunID != run.ID || ch.Name != "thrust" || ch.Unit == nil || *ch.Unit != "lbf" {
		t.Errorf("unexpected channel: %+v", ch)
	}
	if ch.RowCount == nil || *ch.RowCount != 10000 {
		t.Errorf("row_count = %v, want 10000", ch.RowCount)
	}
	if ch.TsMin == nil || !ch.TsMin.Equal(tsMin) || ch.TsMax == nil || !ch.TsMax.Equal(tsMax) {
		t.Errorf("ts range = [%v, %v], want [%v, %v]", ch.TsMin, ch.TsMax, tsMin, tsMax)
	}

	// A second channel (ordering) and a second upsert of the first (same
	// id; stats accumulate — row_count sums, ts range unions; unit is
	// last-writer-wins, cleared when the upsert has none).
	if _, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "ego", QualifiedName: "ego",
		SourceColumn: "ego", IcebergColumn: "ego",
	}); err != nil {
		t.Fatalf("UpsertTsChannel(ego): %v", err)
	}
	newMax := tsMax.Add(time.Minute)
	updated, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		SourceColumn: "thrust [lbf]", IcebergColumn: "thrust",
		RowCount: i64ptr(20000), TsMin: tptr(tsMin), TsMax: tptr(newMax),
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(thrust again): %v", err)
	}
	if updated.ID != ch.ID {
		t.Errorf("upsert created a new channel (%v != %v)", updated.ID, ch.ID)
	}
	if updated.Unit != nil {
		t.Errorf("unit = %q, want nil after upsert without unit", *updated.Unit)
	}
	if updated.RowCount == nil || *updated.RowCount != 30000 {
		t.Errorf("row_count = %v, want 30000 (10000 + 20000 accumulated)", updated.RowCount)
	}
	if updated.TsMax == nil || !updated.TsMax.Equal(newMax) {
		t.Errorf("ts_max = %v, want %v (union)", updated.TsMax, newMax)
	}
	if updated.TsMin == nil || !updated.TsMin.Equal(tsMin) {
		t.Errorf("ts_min = %v, want %v (union unchanged)", updated.TsMin, tsMin)
	}

	channels, err := p.ListTsChannels(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListTsChannels: %v", err)
	}
	if len(channels) != 2 || channels[0].Name != "ego" || channels[1].Name != "thrust" {
		t.Errorf("ListTsChannels not ordered/complete: %+v", channels)
	}

	// Unknown run: empty list, not an error (ListProperties convention).
	empty, err := p.ListTsChannels(ctx, uuid.New())
	if err != nil || len(empty) != 0 {
		t.Errorf("ListTsChannels(unknown) = %v, %v; want empty, nil", empty, err)
	}
}

func TestTsChannelUpsertUnknownRun(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: uuid.New(), Name: "thrust", SourceColumn: "thrust", IcebergColumn: "thrust",
	})
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("UpsertTsChannel(unknown run) = %v, want ErrNotFound", err)
	}
}

// TestTsChannelValueTypeRecorded pins the channel-types slice's catalog
// fact: the registration's Iceberg/Trino type round-trips through the
// upsert and the reads, a re-upload rewrites it (last-writer-wins with
// the other metadata), and an empty input stores NULL — the "not
// recorded" state legacy channels carry.
func TestTsChannelValueTypeRecorded(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "type run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	stream, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}

	ch, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "valve", QualifiedName: "valve",
		SourceColumn: "valve", IcebergColumn: "valve", ValueType: "boolean",
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(valve): %v", err)
	}
	if ch.ValueType == nil || *ch.ValueType != "boolean" {
		t.Errorf("value_type = %v, want boolean", ch.ValueType)
	}

	// The reads carry it: ListTsChannels and GetTsChannel.
	listed, err := p.ListTsChannels(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListTsChannels: %v", err)
	}
	if len(listed) != 1 || listed[0].ValueType == nil || *listed[0].ValueType != "boolean" {
		t.Errorf("listed channel value_type = %v, want boolean", listed[0].ValueType)
	}
	got, err := p.GetTsChannel(ctx, ch.ID)
	if err != nil {
		t.Fatalf("GetTsChannel: %v", err)
	}
	if got.ValueType == nil || *got.ValueType != "boolean" {
		t.Errorf("got channel value_type = %v, want boolean", got.ValueType)
	}

	// A re-upload rewrites the type (last-writer-wins, like unit and
	// source column) — and in practice carries the same type, since
	// evolution never retypes.
	again, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "valve", QualifiedName: "valve",
		SourceColumn: "valve", IcebergColumn: "valve", ValueType: "bigint",
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(valve again): %v", err)
	}
	if again.ID != ch.ID {
		t.Errorf("re-upload created a new channel (%v != %v)", again.ID, ch.ID)
	}
	if again.ValueType == nil || *again.ValueType != "bigint" {
		t.Errorf("re-uploaded value_type = %v, want bigint", again.ValueType)
	}

	// An untyped registration stores NULL — the "not recorded" state.
	legacy, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "legacy", QualifiedName: "legacy",
		SourceColumn: "legacy", IcebergColumn: "legacy",
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(legacy): %v", err)
	}
	if legacy.ValueType != nil {
		t.Errorf("untyped value_type = %v, want NULL", *legacy.ValueType)
	}
}

func TestStreamResolveAndList(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "streams run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	// ResolveStream creates the implicit stream; a repeat resolve returns the
	// same row (idempotent — resolving is a lookup, not a mutation).
	implicit, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream(''): %v", err)
	}
	again, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream('') again: %v", err)
	}
	if implicit.ID != again.ID || implicit.Label != "" {
		t.Errorf("ResolveStream('') not idempotent/implicit: %+v vs %+v", implicit, again)
	}
	gps, err := p.ResolveStream(ctx, run.ID, "fc1.gps1")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.gps1): %v", err)
	}
	if gps.ID == implicit.ID {
		t.Fatalf("labeled stream collides with the implicit stream")
	}

	for _, in := range []TsChannelUpsert{
		{RunID: run.ID, StreamID: implicit.ID, Name: "heartbeat", QualifiedName: "heartbeat", SourceColumn: "heartbeat", IcebergColumn: "heartbeat"},
		{RunID: run.ID, StreamID: implicit.ID, Name: "battery", QualifiedName: "battery", SourceColumn: "battery", IcebergColumn: "battery"},
		{RunID: run.ID, StreamID: gps.ID, Name: "altitude", QualifiedName: "fc1.gps1.altitude", SourceColumn: "altitude", IcebergColumn: "fc1_gps1_altitude"},
	} {
		if _, err := p.UpsertTsChannel(ctx, in); err != nil {
			t.Fatalf("UpsertTsChannel(%s): %v", in.QualifiedName, err)
		}
	}

	streams, err := p.ListStreams(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListStreams: %v", err)
	}
	if len(streams) != 2 {
		t.Fatalf("ListStreams returned %d streams, want 2", len(streams))
	}
	if streams[0].Label != "" || streams[1].Label != "fc1.gps1" {
		t.Errorf("ListStreams not ordered by label (implicit first): %q, %q", streams[0].Label, streams[1].Label)
	}
	if streams[0].ChannelCount != 2 || streams[1].ChannelCount != 1 {
		t.Errorf("channel counts = %d, %d; want 2, 1", streams[0].ChannelCount, streams[1].ChannelCount)
	}
}

func TestListStreamsHidesEmptyStreams(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "empty stream run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	// A failed ingest can leave a stream row behind: ResolveStream runs before
	// the file's channels register (and before qualification/collision checks).
	// Streams with no channels are not listed (design D5's error path) — the
	// tree must not grow empty stream nodes.
	orphan, err := p.ResolveStream(ctx, run.ID, "fc1.orphan")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.orphan): %v", err)
	}
	live, err := p.ResolveStream(ctx, run.ID, "fc1.live")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.live): %v", err)
	}
	if _, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: live.ID, Name: "temp", QualifiedName: "fc1.live.temp",
		SourceColumn: "temp", IcebergColumn: "fc1_live_temp",
	}); err != nil {
		t.Fatalf("UpsertTsChannel: %v", err)
	}

	streams, err := p.ListStreams(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListStreams: %v", err)
	}
	if len(streams) != 1 || streams[0].ID != live.ID {
		t.Errorf("ListStreams = %+v; want only fc1.live (the orphan %v hidden)", streams, orphan.ID)
	}
}

func TestStreamSameBareNameDistinctStreams(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "same-name run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	gps1, err := p.ResolveStream(ctx, run.ID, "fc1.gps1")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.gps1): %v", err)
	}
	gps2, err := p.ResolveStream(ctx, run.ID, "fc1.gps2")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.gps2): %v", err)
	}
	// Both streams carry an "altitude" channel: distinct qualified names, so
	// both land. The old UNIQUE (run_id, name) would have rejected the second.
	for _, in := range []TsChannelUpsert{
		{RunID: run.ID, StreamID: gps1.ID, Name: "altitude", QualifiedName: "fc1.gps1.altitude", SourceColumn: "altitude", IcebergColumn: "fc1_gps1_altitude"},
		{RunID: run.ID, StreamID: gps2.ID, Name: "altitude", QualifiedName: "fc1.gps2.altitude", SourceColumn: "altitude", IcebergColumn: "fc1_gps2_altitude"},
	} {
		if _, err := p.UpsertTsChannel(ctx, in); err != nil {
			t.Fatalf("UpsertTsChannel(%s): %v", in.QualifiedName, err)
		}
	}
	channels, err := p.ListTsChannelsByStream(ctx, run.ID, gps1.ID)
	if err != nil {
		t.Fatalf("ListTsChannelsByStream(gps1): %v", err)
	}
	if len(channels) != 1 || channels[0].QualifiedName != "fc1.gps1.altitude" {
		t.Errorf("gps1 channels = %+v, want just fc1.gps1.altitude", channels)
	}
}

func TestStreamQualifiedCollisionFails(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "collision run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	// Stream "fc1" carries a channel named "gps1.altitude" → qualified
	// "fc1.gps1.altitude".
	fc1, err := p.ResolveStream(ctx, run.ID, "fc1")
	if err != nil {
		t.Fatalf("ResolveStream(fc1): %v", err)
	}
	if _, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: fc1.ID, Name: "gps1.altitude", QualifiedName: "fc1.gps1.altitude",
		SourceColumn: "gps1.altitude", IcebergColumn: "fc1_gps1_altitude",
	}); err != nil {
		t.Fatalf("UpsertTsChannel(fc1 gps1.altitude): %v", err)
	}
	// Stream "fc1.gps1" carries a channel named "altitude" → the SAME
	// qualified name. The run already has it under a different stream, so the
	// upsert must reject rather than merge one stream's data into the other's.
	fc1gps1, err := p.ResolveStream(ctx, run.ID, "fc1.gps1")
	if err != nil {
		t.Fatalf("ResolveStream(fc1.gps1): %v", err)
	}
	_, err = p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: fc1gps1.ID, Name: "altitude", QualifiedName: "fc1.gps1.altitude",
		SourceColumn: "altitude", IcebergColumn: "fc1_gps1_altitude",
	})
	if err == nil || !strings.Contains(err.Error(), "different stream") {
		t.Errorf("err = %v, want a qualified-name collision rejection", err)
	}
}

func TestTsChannelCascadeDelete(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "cascade run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	stream, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}
	if _, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		SourceColumn: "thrust", IcebergColumn: "thrust",
	}); err != nil {
		t.Fatalf("UpsertTsChannel: %v", err)
	}
	if err := p.DeleteRun(ctx, run.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}

	channels, err := p.ListTsChannels(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListTsChannels: %v", err)
	}
	if len(channels) != 0 {
		t.Errorf("channels survived run deletion: %+v", channels)
	}
	// The streams table cascades with the run too (review CR-1-6d): a deleted
	// run leaves no stream rows behind, listed or not.
	streams, err := p.ListStreams(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListStreams: %v", err)
	}
	if len(streams) != 0 {
		t.Errorf("streams survived run deletion: %+v", streams)
	}
}

func TestIngestJobLifecycle(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "job run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	job, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "chunk-0001.parquet", SizeBytes: 1234,
		TimeColumn: sptr("t"),
	})
	if err != nil || !created {
		t.Fatalf("CreateIngestJob(created, err) = (%v, %v); want (true, nil)", created, err)
	}
	if job.Status != IngestStatusReceived {
		t.Errorf("initial status = %q, want received", job.Status)
	}
	if job.TimeColumn == nil || *job.TimeColumn != "t" {
		t.Errorf("time_column = %v, want t (upload override)", job.TimeColumn)
	}
	if job.DeduplicatedRows != nil {
		t.Errorf("fresh job deduplicated_rows = %v, want nil (the dedup path has not run)", *job.DeduplicatedRows)
	}

	// received → ingesting: worker records the resolved time column.
	job, err = p.UpdateIngestJobStatus(ctx, job.ID, IngestJobUpdate{
		Status: IngestStatusIngesting, TimeColumn: sptr("timestamp"),
	})
	if err != nil {
		t.Fatalf("UpdateIngestJobStatus(ingesting): %v", err)
	}
	if job.Status != IngestStatusIngesting {
		t.Errorf("status = %q, want ingesting", job.Status)
	}
	if job.TimeColumn == nil || *job.TimeColumn != "timestamp" {
		t.Errorf("time_column = %v, want timestamp (resolved)", job.TimeColumn)
	}

	// ingesting → complete: channel count and dedup count land, no error.
	count := 3
	deduped := int64(2)
	job, err = p.UpdateIngestJobStatus(ctx, job.ID, IngestJobUpdate{
		Status: IngestStatusComplete, ChannelCount: &count, DeduplicatedRows: &deduped,
	})
	if err != nil {
		t.Fatalf("UpdateIngestJobStatus(complete): %v", err)
	}
	if job.Status != IngestStatusComplete || job.ChannelCount == nil || *job.ChannelCount != 3 {
		t.Errorf("complete job = %+v, want status complete, channel_count 3", job)
	}
	if job.DeduplicatedRows == nil || *job.DeduplicatedRows != 2 {
		t.Errorf("deduplicated_rows = %v, want 2", job.DeduplicatedRows)
	}
	if job.Error != nil {
		t.Errorf("error = %q, want nil", *job.Error)
	}

	// A failure transition sets the error verbatim; a later status change
	// with nil error clears it. The dedup count is preserved when nil
	// (COALESCE), like channel_count and time_column.
	errMsg := "parquet: column 'label' is not numeric"
	job, err = p.UpdateIngestJobStatus(ctx, job.ID, IngestJobUpdate{
		Status: IngestStatusFailed, Error: &errMsg,
	})
	if err != nil {
		t.Fatalf("UpdateIngestJobStatus(failed): %v", err)
	}
	if job.Error == nil || *job.Error != errMsg {
		t.Errorf("error = %v, want %q", job.Error, errMsg)
	}
	if job.DeduplicatedRows == nil || *job.DeduplicatedRows != 2 {
		t.Errorf("deduplicated_rows = %v after a nil-count update, want preserved 2", job.DeduplicatedRows)
	}
	job, err = p.UpdateIngestJobStatus(ctx, job.ID, IngestJobUpdate{Status: IngestStatusReceived})
	if err != nil {
		t.Fatalf("UpdateIngestJobStatus(re-reset): %v", err)
	}
	if job.Error != nil {
		t.Errorf("error = %q after reset, want nil", *job.Error)
	}

	// Get round-trips.
	got, err := p.GetIngestJob(ctx, job.ID)
	if err != nil || got.ID != job.ID {
		t.Errorf("GetIngestJob = %+v, %v", got, err)
	}
	if _, err := p.GetIngestJob(ctx, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetIngestJob(unknown) = %v, want ErrNotFound", err)
	}

	// List is newest first.
	older, _, err := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "older.parquet", SizeBytes: 1})
	if err != nil {
		t.Fatalf("CreateIngestJob(older): %v", err)
	}
	// Force a deterministic order: older job gets an older created_at.
	if _, err := p.pool.Exec(ctx,
		`UPDATE redata_ts_ingests SET created_at = created_at - interval '1 hour' WHERE ingest_id = $1`,
		older.ID); err != nil {
		t.Fatalf("backdate: %v", err)
	}
	jobs, err := p.ListIngestJobs(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListIngestJobs: %v", err)
	}
	if len(jobs) != 2 || jobs[0].ID != job.ID || jobs[1].ID != older.ID {
		t.Errorf("ListIngestJobs order = %v, want [newest, older]", jobs)
	}
}

func TestIngestJobChunkDedup(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "dedup run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	chunkID := uuid.New()

	first, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "chunk.parquet", SizeBytes: 10, ChunkID: &chunkID,
	})
	if err != nil || !created {
		t.Fatalf("CreateIngestJob(first) = (%v, %v); want (true, nil)", created, err)
	}

	// A retried flush (same chunk id) returns the existing job, not a new
	// one — design D11.
	retry, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "chunk.parquet", SizeBytes: 10, ChunkID: &chunkID,
	})
	if err != nil {
		t.Fatalf("CreateIngestJob(retry): %v", err)
	}
	if created {
		t.Error("retry with known chunk_id reported created=true")
	}
	if retry.ID != first.ID {
		t.Errorf("retry returned job %v, want existing %v", retry.ID, first.ID)
	}

	byChunk, err := p.GetIngestJobByChunkID(ctx, chunkID)
	if err != nil || byChunk.ID != first.ID {
		t.Errorf("GetIngestJobByChunkID = %+v, %v; want the first job", byChunk, err)
	}
	if _, err := p.GetIngestJobByChunkID(ctx, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetIngestJobByChunkID(unknown) = %v, want ErrNotFound", err)
	}

	// Jobs without a chunk id never dedup.
	a, createdA, err := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "f1.parquet", SizeBytes: 1})
	b, createdB, err2 := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "f1.parquet", SizeBytes: 1})
	if err != nil || err2 != nil || !createdA || !createdB || a.ID == b.ID {
		t.Errorf("chunkless creates = (%v, %v), (%v, %v), err %v %v; want two distinct jobs",
			a.ID, createdA, b.ID, createdB, err, err2)
	}
}

func TestIngestJobUnknownRun(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	_, _, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: uuid.New(), Filename: "x.parquet", SizeBytes: 1,
	})
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("CreateIngestJob(unknown run) = %v, want ErrNotFound", err)
	}
}

func TestMarkInterruptedJobs(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "restart run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	received, _, err := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "a.parquet", SizeBytes: 1})
	if err != nil {
		t.Fatalf("CreateIngestJob(a): %v", err)
	}
	ingesting, _, err := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "b.parquet", SizeBytes: 1})
	if err != nil {
		t.Fatalf("CreateIngestJob(b): %v", err)
	}
	complete, _, err := p.CreateIngestJob(ctx, IngestJobCreate{RunID: run.ID, Filename: "c.parquet", SizeBytes: 1})
	if err != nil {
		t.Fatalf("CreateIngestJob(c): %v", err)
	}
	if _, err := p.UpdateIngestJobStatus(ctx, ingesting.ID, IngestJobUpdate{Status: IngestStatusIngesting}); err != nil {
		t.Fatalf("UpdateIngestJobStatus(ingesting): %v", err)
	}
	if _, err := p.UpdateIngestJobStatus(ctx, complete.ID, IngestJobUpdate{Status: IngestStatusComplete}); err != nil {
		t.Fatalf("UpdateIngestJobStatus(complete): %v", err)
	}

	marked, err := p.MarkInterruptedJobs(ctx)
	if err != nil {
		t.Fatalf("MarkInterruptedJobs: %v", err)
	}
	if marked != 2 {
		t.Errorf("MarkInterruptedJobs marked %d, want 2 (received + ingesting)", marked)
	}

	for _, id := range []uuid.UUID{received.ID, ingesting.ID} {
		job, err := p.GetIngestJob(ctx, id)
		if err != nil {
			t.Fatalf("GetIngestJob(%v): %v", id, err)
		}
		if job.Status != IngestStatusFailed {
			t.Errorf("job %v status = %q, want failed", id, job.Status)
		}
		if job.Error == nil || !strings.Contains(*job.Error, "interrupted") {
			t.Errorf("job %v error = %v, want an 'interrupted' message", id, job.Error)
		}
	}

	// Complete jobs are untouched.
	job, err := p.GetIngestJob(ctx, complete.ID)
	if err != nil {
		t.Fatalf("GetIngestJob(complete): %v", err)
	}
	if job.Status != IngestStatusComplete || job.Error != nil {
		t.Errorf("complete job disturbed: %+v", job)
	}

	// Idempotent: nothing left to mark.
	again, err := p.MarkInterruptedJobs(ctx)
	if err != nil || again != 0 {
		t.Errorf("second MarkInterruptedJobs = (%d, %v), want (0, nil)", again, err)
	}
}

func TestIngestJobChunkReviveAfterFailure(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "revive run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	chunkID := uuid.New()

	first, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "c.parquet", SizeBytes: 5, ChunkID: &chunkID,
	})
	if err != nil || !created {
		t.Fatalf("CreateIngestJob = (%v, %v), want (job, true)", first.ID, created)
	}

	// Fail it, as the pipeline would on a transient error.
	errMsg := "trino exploded"
	if _, err := p.UpdateIngestJobStatus(ctx, first.ID, IngestJobUpdate{
		Status: IngestStatusFailed, Error: &errMsg,
	}); err != nil {
		t.Fatalf("UpdateIngestJobStatus(failed): %v", err)
	}

	// The client retries the same chunk: the job is revived in place and
	// reported as new (created=true) so the handler re-enqueues it —
	// store-and-forward retries must be able to succeed after a failure.
	revived, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "c.parquet", SizeBytes: 5, ChunkID: &chunkID,
	})
	if err != nil {
		t.Fatalf("CreateIngestJob(retry): %v", err)
	}
	if !created {
		t.Error("revived job not reported as created")
	}
	if revived.ID != first.ID {
		t.Errorf("revive created a new job (%v != %v)", revived.ID, first.ID)
	}
	if revived.Status != IngestStatusReceived {
		t.Errorf("status = %q, want received", revived.Status)
	}
	if revived.Error != nil {
		t.Errorf("error = %q, want cleared", *revived.Error)
	}

	// A non-failed duplicate still dedups silently.
	same, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "c.parquet", SizeBytes: 5, ChunkID: &chunkID,
	})
	if err != nil || created || same.ID != first.ID {
		t.Errorf("second create = (%v, %v, %v), want dedup to the existing job", same.ID, created, err)
	}
}

func TestIngestJobDelete(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "delete run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	job, _, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: run.ID, Filename: "d.parquet", SizeBytes: 1,
	})
	if err != nil {
		t.Fatalf("CreateIngestJob: %v", err)
	}

	if err := p.DeleteIngestJob(ctx, job.ID); err != nil {
		t.Fatalf("DeleteIngestJob: %v", err)
	}
	if _, err := p.GetIngestJob(ctx, job.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetIngestJob after delete = %v, want ErrNotFound", err)
	}
	if err := p.DeleteIngestJob(ctx, job.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second DeleteIngestJob = %v, want ErrNotFound", err)
	}
}

func TestGetTsChannel(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "channel get run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	stream, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}
	unit := "lbf"
	rows := int64(42)
	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	created, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		Unit: &unit, SourceColumn: "thrust [lbf]", IcebergColumn: "thrust",
		RowCount: &rows, TsMin: &tsMin,
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel: %v", err)
	}

	got, err := p.GetTsChannel(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetTsChannel: %v", err)
	}
	if got.Name != "thrust" || got.QualifiedName != "thrust" || got.StreamID != stream.ID ||
		got.Unit == nil || *got.Unit != "lbf" ||
		got.RowCount == nil || *got.RowCount != 42 {
		t.Errorf("channel = %+v, want the upserted metadata", got)
	}

	if _, err := p.GetTsChannel(ctx, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetTsChannel(unknown) = %v, want ErrNotFound", err)
	}
}

// TestIngestJobChunkConflictAcrossRuns covers R-3 (review round 1):
// chunk_id is globally unique, so the same chunkId submitted against a
// different run is a conflict, not a dedup hit — returning run A's job to
// run B's client would silently drop run B's data.
func TestIngestJobChunkConflictAcrossRuns(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	runA, err := p.CreateRun(ctx, "conflict run a", nil)
	if err != nil {
		t.Fatalf("CreateRun(A): %v", err)
	}
	runB, err := p.CreateRun(ctx, "conflict run b", nil)
	if err != nil {
		t.Fatalf("CreateRun(B): %v", err)
	}

	chunkID := uuid.New()
	first, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: runA.ID, Filename: "chunk.parquet", SizeBytes: 10, ChunkID: &chunkID,
	})
	if err != nil || !created {
		t.Fatalf("CreateIngestJob(A) = (%v, %v); want (true, nil)", created, err)
	}

	_, _, err = p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: runB.ID, Filename: "chunk.parquet", SizeBytes: 10, ChunkID: &chunkID,
	})
	if !errors.Is(err, ErrChunkConflict) {
		t.Fatalf("cross-run chunkId: err = %v, want ErrChunkConflict", err)
	}

	// Same-run dedup is untouched: the existing job comes back, not created.
	again, created, err := p.CreateIngestJob(ctx, IngestJobCreate{
		RunID: runA.ID, Filename: "chunk.parquet", SizeBytes: 10, ChunkID: &chunkID,
	})
	if err != nil || created || again.ID != first.ID {
		t.Fatalf("same-run dedup: job=%+v created=%v err=%v", again, created, err)
	}
}

func TestTsChannelUpdateStats(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()

	run, err := p.CreateRun(ctx, "stats run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	stream, err := p.ResolveStream(ctx, run.ID, "")
	if err != nil {
		t.Fatalf("ResolveStream: %v", err)
	}
	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tsMax := tsMin.Add(time.Hour)

	ch, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		SourceColumn: "thrust", IcebergColumn: "thrust",
		RowCount: i64ptr(1000), TsMin: tptr(tsMin), TsMax: tptr(tsMax),
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel: %v", err)
	}
	// A fresh channel carries no stats: every column null.
	if ch.SampleRateHz != nil || ch.DeltaMeanNs != nil || ch.DeltaStddevNs != nil ||
		ch.QuantizationStep != nil || ch.StatsRowCount != nil || ch.StatsTsMax != nil ||
		ch.StatsComputedAt != nil {
		t.Errorf("fresh channel carries stats: %+v", ch)
	}

	// Persist estimates under the cache key; the updated row comes back
	// complete (the shared projection covers the stats columns).
	rate, mean, stddev, step := 999.5, 1000500.5, 31.6, 0.25
	updated, err := p.UpdateTsChannelStats(ctx, ch.ID, TsChannelStats{
		SampleRateHz: &rate, DeltaMeanNs: &mean, DeltaStddevNs: &stddev, QuantizationStep: &step,
		RowCount: i64ptr(1000), TsMax: tptr(tsMax),
	})
	if err != nil {
		t.Fatalf("UpdateTsChannelStats: %v", err)
	}
	if updated.SampleRateHz == nil || *updated.SampleRateHz != rate {
		t.Errorf("sample_rate_hz = %v, want %v", updated.SampleRateHz, rate)
	}
	if updated.DeltaMeanNs == nil || *updated.DeltaMeanNs != mean {
		t.Errorf("delta_mean_ns = %v, want %v", updated.DeltaMeanNs, mean)
	}
	if updated.DeltaStddevNs == nil || *updated.DeltaStddevNs != stddev {
		t.Errorf("delta_stddev_ns = %v, want %v", updated.DeltaStddevNs, stddev)
	}
	if updated.QuantizationStep == nil || *updated.QuantizationStep != step {
		t.Errorf("quantization_step = %v, want %v", updated.QuantizationStep, step)
	}
	if updated.StatsRowCount == nil || *updated.StatsRowCount != 1000 {
		t.Errorf("stats_row_count = %v, want 1000", updated.StatsRowCount)
	}
	if updated.StatsTsMax == nil || !updated.StatsTsMax.Equal(tsMax) {
		t.Errorf("stats_ts_max = %v, want %v", updated.StatsTsMax, tsMax)
	}
	if updated.StatsComputedAt == nil {
		t.Error("stats_computed_at = nil, want the persist timestamp")
	}

	// Reads project the stats columns back.
	got, err := p.GetTsChannel(ctx, ch.ID)
	if err != nil {
		t.Fatalf("GetTsChannel: %v", err)
	}
	if got.SampleRateHz == nil || *got.SampleRateHz != rate || got.StatsComputedAt == nil {
		t.Errorf("GetTsChannel lost the stats: %+v", got)
	}
	listed, err := p.ListTsChannels(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListTsChannels: %v", err)
	}
	if len(listed) != 1 || listed[0].DeltaMeanNs == nil || *listed[0].DeltaMeanNs != mean {
		t.Errorf("ListTsChannels lost the stats: %+v", listed)
	}

	// A re-ingest accumulates row_count/ts_max but leaves the stats and
	// their key untouched — the mismatch is what tells the stats service
	// its cache entry is stale.
	newMax := tsMax.Add(time.Minute)
	reupserted, err := p.UpsertTsChannel(ctx, TsChannelUpsert{
		RunID: run.ID, StreamID: stream.ID, Name: "thrust", QualifiedName: "thrust",
		SourceColumn: "thrust", IcebergColumn: "thrust",
		RowCount: i64ptr(500), TsMin: tptr(tsMin), TsMax: tptr(newMax),
	})
	if err != nil {
		t.Fatalf("UpsertTsChannel(again): %v", err)
	}
	if reupserted.RowCount == nil || *reupserted.RowCount != 1500 {
		t.Errorf("row_count = %v, want 1500 (accumulated)", reupserted.RowCount)
	}
	if reupserted.SampleRateHz == nil || *reupserted.SampleRateHz != rate {
		t.Errorf("re-upsert dropped the stats: %+v", reupserted)
	}
	if reupserted.StatsRowCount == nil || *reupserted.StatsRowCount != 1000 {
		t.Errorf("re-upsert moved the cache key: %+v", reupserted.StatsRowCount)
	}

	// Persisting nulls clears them (an unsupported estimate must not keep
	// a previous value's confidence).
	cleared, err := p.UpdateTsChannelStats(ctx, ch.ID, TsChannelStats{
		RowCount: i64ptr(1500), TsMax: tptr(newMax),
	})
	if err != nil {
		t.Fatalf("UpdateTsChannelStats(clear): %v", err)
	}
	if cleared.SampleRateHz != nil || cleared.DeltaMeanNs != nil ||
		cleared.DeltaStddevNs != nil || cleared.QuantizationStep != nil {
		t.Errorf("clear left estimates behind: %+v", cleared)
	}

	// Unknown channel: ErrNotFound.
	if _, err := p.UpdateTsChannelStats(ctx, uuid.New(), TsChannelStats{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("UpdateTsChannelStats(unknown) err = %v, want ErrNotFound", err)
	}
}
