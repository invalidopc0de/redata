package store

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// Snapshot link-code parameters (design D8): a short, unguessable,
// URL-safe code addressing the snapshot. 10 characters from the
// unambiguous lowercase-alphanumeric alphabet below (~2^49 space —
// collisions are a non-event at review-document scale, and a primary-key
// collision just regenerates the code).
const (
	codeLength = 10
	// codeAlphabet excludes the confusable glyphs i, l, o, 0, 1 (design
	// D8), so a code read aloud or OCR'd from a slide stays unambiguous.
	codeAlphabet         = "abcdefghjkmnpqrstuvwxyz23456789"
	snapshotCodeAttempts = 5
)

// codeMaxBound is the largest multiple of len(codeAlphabet) below 256:
// random bytes at or above it are rejected so every alphabet position is
// equally likely (no modulo bias).
var codeMaxBound = 256 - (256 % len(codeAlphabet))

// newSnapshotCode generates one short link code with crypto/rand. A code
// is a citation address, not an access control (D8: unguessable ≠ secret).
func newSnapshotCode() (string, error) {
	out := make([]byte, 0, codeLength)
	buf := make([]byte, 64)
	for len(out) < codeLength {
		if _, err := rand.Read(buf); err != nil {
			return "", fmt.Errorf("generating snapshot code: %w", err)
		}
		for _, b := range buf {
			if int(b) < codeMaxBound {
				out = append(out, codeAlphabet[int(b)%len(codeAlphabet)])
			}
			if len(out) == codeLength {
				break
			}
		}
	}
	return string(out), nil
}

// insertPlotSnapshotWithRetry inserts via insert, regenerating the code on
// a primary-key collision (bounded retries, design D8). Non-collision
// errors surface immediately; an exhausted retry budget surfaces the last
// collision.
func insertPlotSnapshotWithRetry(insert func(code string) error) error {
	var lastErr error
	for attempt := 0; attempt < snapshotCodeAttempts; attempt++ {
		code, err := newSnapshotCode()
		if err != nil {
			return err
		}
		if lastErr = insert(code); lastErr == nil {
			return nil
		}
		if !errors.Is(lastErr, ErrAlreadyExists) {
			return lastErr
		}
	}
	return fmt.Errorf("could not allocate a unique snapshot code after %d attempts: %w",
		snapshotCodeAttempts, lastErr)
}

// plotSnapshotColumns is the shared projection for snapshot reads; the
// order matches scanPlotSnapshot. The retired `name` column (round 6:
// naming removed — snapshots are fully immutable) is deliberately NOT
// selected; it stays in the table because 00003 is already applied.
const plotSnapshotColumns = `code, created_at, range_from, range_to, buckets, zoom_from, zoom_to, channels, tags`

func scanPlotSnapshot(scan func(dest ...any) error) (PlotSnapshot, error) {
	var (
		snap    PlotSnapshot
		payload []byte
		tags    []byte
	)
	if err := scan(&snap.Code, &snap.CreatedAt, &snap.RangeFrom,
		&snap.RangeTo, &snap.Buckets, &snap.ZoomFrom, &snap.ZoomTo, &payload,
		&tags); err != nil {
		return PlotSnapshot{}, mapErr(err)
	}
	channels, err := unmarshalSnapshotChannels(payload)
	if err != nil {
		return PlotSnapshot{}, err
	}
	snap.Channels = channels
	frozen, err := unmarshalSnapshotTags(tags)
	if err != nil {
		return PlotSnapshot{}, err
	}
	snap.Tags = frozen
	return snap, nil
}

// CreatePlotSnapshot inserts the frozen definition under a fresh
// server-generated code, regenerating and retrying on a primary-key
// collision (bounded, design D8). The lakehouse is never touched: capture
// stores catalog metadata only. The tags ride alongside the channels —
// the run's tag set as of capture (annotations design D3).
func (p *Postgres) CreatePlotSnapshot(ctx context.Context, in PlotSnapshotCreate) (PlotSnapshot, error) {
	payload, err := marshalSnapshotChannels(in.Channels)
	if err != nil {
		return PlotSnapshot{}, err
	}
	tagsPayload, err := marshalSnapshotTags(in.Tags)
	if err != nil {
		return PlotSnapshot{}, err
	}
	var snap PlotSnapshot
	err = insertPlotSnapshotWithRetry(func(code string) error {
		row := p.pool.QueryRow(ctx,
			`INSERT INTO redata_plot_snapshots
			 (code, range_from, range_to, buckets, zoom_from, zoom_to, channels, tags)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			 RETURNING `+plotSnapshotColumns,
			code, in.RangeFrom, in.RangeTo, in.Buckets, in.ZoomFrom, in.ZoomTo, payload, tagsPayload)
		s, serr := scanPlotSnapshot(row.Scan)
		if serr != nil {
			return serr
		}
		snap = s
		return nil
	})
	if err != nil {
		return PlotSnapshot{}, err
	}
	return snap, nil
}

// GetPlotSnapshot returns the snapshot for a code. ErrNotFound if the code
// is unknown.
func (p *Postgres) GetPlotSnapshot(ctx context.Context, code string) (PlotSnapshot, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+plotSnapshotColumns+` FROM redata_plot_snapshots WHERE code = $1`, code)
	return scanPlotSnapshot(row.Scan)
}

// CountCitingRun counts the snapshots whose frozen channels carry the run's
// id (the channels JSONB's runId key — the citation link review documents
// rely on). Snapshots deliberately have no FK to runs, so this is a JSONB
// scan; the table is small (citations, not telemetry).
func (p *Postgres) CountCitingRun(ctx context.Context, runID uuid.UUID) (int, error) {
	var count int
	err := p.pool.QueryRow(ctx,
		`SELECT count(*) FROM redata_plot_snapshots s
		 WHERE EXISTS (
		     SELECT 1 FROM jsonb_array_elements(s.channels) ch
		     WHERE ch->>'runId' = $1::text)`,
		runID).Scan(&count)
	if err != nil {
		return 0, mapErr(err)
	}
	return count, nil
}

// snapshotChannelWire is the JSONB payload shape: the frozen catalog rows
// with camelCase keys mirroring the GraphQL PlotSnapshotChannel fields and
// timestamps as RFC3339 UTC strings at the shared microsecond-bound layout
// (TsBoundLayout — the API's tsMin/tsMax rendering).
type snapshotChannelWire struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Unit         *string `json:"unit"`
	SourceColumn string  `json:"sourceColumn"`
	RowCount     *int64  `json:"rowCount"`
	TsMin        *string `json:"tsMin"`
	TsMax        *string `json:"tsMax"`
	RunID        string  `json:"runId"`
	RunName      string  `json:"runName"`
}

func marshalSnapshotChannels(channels []PlotSnapshotChannel) ([]byte, error) {
	wire := make([]snapshotChannelWire, 0, len(channels))
	for _, ch := range channels {
		w := snapshotChannelWire{
			ID:           ch.ID.String(),
			Name:         ch.Name,
			Unit:         ch.Unit,
			SourceColumn: ch.SourceColumn,
			RowCount:     ch.RowCount,
			RunID:        ch.RunID.String(),
			RunName:      ch.RunName,
		}
		if ch.TsMin != nil {
			tsMin := ch.TsMin.UTC().Format(TsBoundLayout)
			w.TsMin = &tsMin
		}
		if ch.TsMax != nil {
			tsMax := ch.TsMax.UTC().Format(TsBoundLayout)
			w.TsMax = &tsMax
		}
		wire = append(wire, w)
	}
	payload, err := json.Marshal(wire)
	if err != nil {
		return nil, fmt.Errorf("encoding snapshot channels: %w", err)
	}
	return payload, nil
}

// unmarshalSnapshotChannels decodes the frozen payload. A malformed payload
// is a server-side invariant break (the row was written by this code), not
// a client error.
func unmarshalSnapshotChannels(payload []byte) ([]PlotSnapshotChannel, error) {
	var wire []snapshotChannelWire
	if err := json.Unmarshal(payload, &wire); err != nil {
		return nil, fmt.Errorf("decoding snapshot channels: %w", err)
	}
	channels := make([]PlotSnapshotChannel, 0, len(wire))
	for _, w := range wire {
		id, err := uuid.Parse(w.ID)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot channels: channel id %q: %w", w.ID, err)
		}
		runID, err := uuid.Parse(w.RunID)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot channels: run id %q: %w", w.RunID, err)
		}
		ch := PlotSnapshotChannel{
			ID:           id,
			Name:         w.Name,
			Unit:         w.Unit,
			SourceColumn: w.SourceColumn,
			RowCount:     w.RowCount,
			RunID:        runID,
			RunName:      w.RunName,
		}
		if w.TsMin != nil {
			tsMin, err := time.Parse(time.RFC3339, *w.TsMin)
			if err != nil {
				return nil, fmt.Errorf("decoding snapshot channels: tsMin %q: %w", *w.TsMin, err)
			}
			ch.TsMin = &tsMin
		}
		if w.TsMax != nil {
			tsMax, err := time.Parse(time.RFC3339, *w.TsMax)
			if err != nil {
				return nil, fmt.Errorf("decoding snapshot channels: tsMax %q: %w", *w.TsMax, err)
			}
			ch.TsMax = &tsMax
		}
		channels = append(channels, ch)
	}
	return channels, nil
}

// snapshotTagWire is the frozen-tag payload shape: the tag's full shape
// with camelCase keys mirroring the GraphQL Annotation fields, so replay
// seeds the frozen set without a second wire dialect. The anchor times
// render at the shared six-digit microsecond layout (TsBoundLayout) in
// UTC — the same rendering the live Annotation fields carry; the lifecycle
// stamps stay at the second-precision display convention. Metadata is an
// array of {key, value} objects — the GraphQL KeyValue shape, NOT the
// column's {k, v} form (the payload is a wire contract; the column is
// storage).
type snapshotTagWire struct {
	ID        string              `json:"id"`
	RunID     string              `json:"runId"`
	ChannelID *string             `json:"channelId"`
	Start     string              `json:"start"`
	End       *string             `json:"end"`
	Name      string              `json:"name"`
	Metadata  []snapshotTagKVWire `json:"metadata"`
	CreatedAt string              `json:"createdAt"`
	UpdatedAt string              `json:"updatedAt"`
}

type snapshotTagKVWire struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

func marshalSnapshotTags(tags []PlotSnapshotTag) ([]byte, error) {
	wire := make([]snapshotTagWire, 0, len(tags))
	for _, t := range tags {
		w := snapshotTagWire{
			ID:        t.ID.String(),
			RunID:     t.RunID.String(),
			Start:     t.Start.UTC().Format(TsBoundLayout),
			Name:      t.Name,
			Metadata:  make([]snapshotTagKVWire, 0, len(t.Metadata)),
			CreatedAt: t.CreatedAt.Format(time.RFC3339),
			UpdatedAt: t.UpdatedAt.Format(time.RFC3339),
		}
		if t.ChannelID != nil {
			channelID := t.ChannelID.String()
			w.ChannelID = &channelID
		}
		if t.End != nil {
			end := t.End.UTC().Format(TsBoundLayout)
			w.End = &end
		}
		for _, kv := range t.Metadata {
			w.Metadata = append(w.Metadata, snapshotTagKVWire{Key: kv.Key, Value: kv.Value})
		}
		wire = append(wire, w)
	}
	payload, err := json.Marshal(wire)
	if err != nil {
		return nil, fmt.Errorf("encoding snapshot tags: %w", err)
	}
	return payload, nil
}

// unmarshalSnapshotTags decodes the frozen tag payload. A malformed
// payload is a server-side invariant break (the row was written by this
// code), not a client error. The result is always non-nil: an old
// snapshot's default '[]' seeds the empty set (tags did not exist when it
// was captured — the historically accurate freeze).
func unmarshalSnapshotTags(payload []byte) ([]PlotSnapshotTag, error) {
	var wire []snapshotTagWire
	if err := json.Unmarshal(payload, &wire); err != nil {
		return nil, fmt.Errorf("decoding snapshot tags: %w", err)
	}
	tags := make([]PlotSnapshotTag, 0, len(wire))
	for _, w := range wire {
		id, err := uuid.Parse(w.ID)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot tags: tag id %q: %w", w.ID, err)
		}
		runID, err := uuid.Parse(w.RunID)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot tags: run id %q: %w", w.RunID, err)
		}
		var channelID *uuid.UUID
		if w.ChannelID != nil {
			parsed, err := uuid.Parse(*w.ChannelID)
			if err != nil {
				return nil, fmt.Errorf("decoding snapshot tags: channel id %q: %w", *w.ChannelID, err)
			}
			channelID = &parsed
		}
		start, err := time.Parse(time.RFC3339, w.Start)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot tags: start %q: %w", w.Start, err)
		}
		tag := PlotSnapshotTag{
			ID:        id,
			RunID:     runID,
			ChannelID: channelID,
			Start:     start,
			Name:      w.Name,
			Metadata:  make([]AnnotationKeyValue, 0, len(w.Metadata)),
		}
		if w.End != nil {
			end, err := time.Parse(time.RFC3339, *w.End)
			if err != nil {
				return nil, fmt.Errorf("decoding snapshot tags: end %q: %w", *w.End, err)
			}
			tag.End = &end
		}
		createdAt, err := time.Parse(time.RFC3339, w.CreatedAt)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot tags: createdAt %q: %w", w.CreatedAt, err)
		}
		updatedAt, err := time.Parse(time.RFC3339, w.UpdatedAt)
		if err != nil {
			return nil, fmt.Errorf("decoding snapshot tags: updatedAt %q: %w", w.UpdatedAt, err)
		}
		tag.CreatedAt = createdAt
		tag.UpdatedAt = updatedAt
		for _, kv := range w.Metadata {
			tag.Metadata = append(tag.Metadata, AnnotationKeyValue{Key: kv.Key, Value: kv.Value})
		}
		tags = append(tags, tag)
	}
	return tags, nil
}
