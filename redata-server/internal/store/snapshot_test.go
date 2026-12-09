package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestNewSnapshotCode(t *testing.T) {
	// The alphabet excludes the confusable glyphs (design D8) and the
	// rejection bound covers the alphabet exactly.
	for _, confusable := range "ilo01" {
		if strings.IndexByte(codeAlphabet, byte(confusable)) >= 0 {
			t.Errorf("alphabet contains confusable %q: %q", confusable, codeAlphabet)
		}
	}
	if codeMaxBound != 256-(256%len(codeAlphabet)) || codeMaxBound%len(codeAlphabet) != 0 {
		t.Errorf("codeMaxBound %d is not the alphabet's exact rejection bound", codeMaxBound)
	}

	seen := make(map[string]bool)
	for i := 0; i < 50; i++ {
		code, err := newSnapshotCode()
		if err != nil {
			t.Fatalf("newSnapshotCode: %v", err)
		}
		if len(code) != codeLength {
			t.Fatalf("code %q has length %d, want %d", code, len(code), codeLength)
		}
		for _, c := range code {
			if strings.IndexByte(codeAlphabet, byte(c)) < 0 {
				t.Fatalf("code %q contains %q outside the alphabet", code, c)
			}
		}
		if seen[code] {
			t.Errorf("newSnapshotCode repeated %q", code)
		}
		seen[code] = true
	}
}

func TestInsertPlotSnapshotWithRetry(t *testing.T) {
	t.Run("collision then success", func(t *testing.T) {
		var codes []string
		err := insertPlotSnapshotWithRetry(func(code string) error {
			codes = append(codes, code)
			if len(codes) < 3 {
				return fmt.Errorf("%w: redata_plot_snapshots_pkey", ErrAlreadyExists)
			}
			return nil
		})
		if err != nil {
			t.Fatalf("insertPlotSnapshotWithRetry = %v, want nil", err)
		}
		if len(codes) != 3 {
			t.Fatalf("insert ran %d times, want 3 (two collisions + success)", len(codes))
		}
		for i := 1; i < len(codes); i++ {
			if codes[i] == codes[i-1] {
				t.Errorf("code not regenerated on collision: %q twice", codes[i])
			}
		}
	})

	t.Run("non-collision error surfaces immediately", func(t *testing.T) {
		boom := errors.New("connection reset by peer")
		calls := 0
		err := insertPlotSnapshotWithRetry(func(code string) error {
			calls++
			return boom
		})
		if !errors.Is(err, boom) {
			t.Errorf("err = %v, want the original error", err)
		}
		if calls != 1 {
			t.Errorf("insert ran %d times, want 1 (no retry on non-collision errors)", calls)
		}
	})

	t.Run("exhausted budget", func(t *testing.T) {
		calls := 0
		err := insertPlotSnapshotWithRetry(func(code string) error {
			calls++
			return fmt.Errorf("%w: redata_plot_snapshots_pkey", ErrAlreadyExists)
		})
		if err == nil {
			t.Fatal("err = nil, want the exhausted-budget error")
		}
		if !errors.Is(err, ErrAlreadyExists) {
			t.Errorf("err = %v, want it to wrap ErrAlreadyExists", err)
		}
		if calls != snapshotCodeAttempts {
			t.Errorf("insert ran %d times, want %d", calls, snapshotCodeAttempts)
		}
	})
}

func TestSnapshotChannelWireRoundTrip(t *testing.T) {
	tsMin := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	// A microsecond fraction on tsMax pins the bound layout: bounds render
	// fixed-width with six fractional digits (TsBoundLayout), never
	// zero-trimmed.
	tsMax := tsMin.Add(90*time.Minute + 123456*time.Microsecond)
	rowCount := int64(1234)
	unit := "lbf"
	runID := uuid.New()
	in := []PlotSnapshotChannel{
		{
			ID: uuid.New(), Name: "thrust", Unit: &unit,
			SourceColumn: "thrust [lbf]", RowCount: &rowCount,
			TsMin: &tsMin, TsMax: &tsMax, RunID: runID, RunName: "static fire #1",
		},
		{
			// Nullable fields absent: unit, row_count, ts range.
			ID: uuid.New(), Name: "ego", SourceColumn: "ego",
			RunID: runID, RunName: "static fire #1",
		},
	}

	payload, err := marshalSnapshotChannels(in)
	if err != nil {
		t.Fatalf("marshalSnapshotChannels: %v", err)
	}

	// The payload shape is the GraphQL PlotSnapshotChannel shape: camelCase
	// keys, RFC3339 UTC timestamp strings at fixed six-digit precision,
	// explicit nulls for absent fields. The literals are pinned by hand —
	// not re-derived from TsBoundLayout — so a layout change fails here.
	var raw []map[string]any
	if err := json.Unmarshal(payload, &raw); err != nil {
		t.Fatalf("payload is not a JSON array: %v", err)
	}
	if len(raw) != 2 {
		t.Fatalf("payload has %d entries, want 2", len(raw))
	}
	for _, key := range []string{"id", "name", "unit", "sourceColumn", "rowCount", "tsMin", "tsMax", "runId", "runName"} {
		if _, ok := raw[0][key]; !ok {
			t.Errorf("payload entry missing key %q: %v", key, raw[0])
		}
	}
	if raw[0]["tsMin"] != "2026-01-01T00:00:00.000000Z" {
		t.Errorf("tsMin = %v, want %q", raw[0]["tsMin"], "2026-01-01T00:00:00.000000Z")
	}
	if raw[0]["tsMax"] != "2026-01-01T01:30:00.123456Z" {
		t.Errorf("tsMax = %v, want %q", raw[0]["tsMax"], "2026-01-01T01:30:00.123456Z")
	}
	if raw[1]["unit"] != nil || raw[1]["rowCount"] != nil || raw[1]["tsMin"] != nil || raw[1]["tsMax"] != nil {
		t.Errorf("absent fields should serialize as null, got %v", raw[1])
	}

	got, err := unmarshalSnapshotChannels(payload)
	if err != nil {
		t.Fatalf("unmarshalSnapshotChannels: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("round trip has %d channels, want 2", len(got))
	}
	first := got[0]
	if first.ID != in[0].ID || first.RunID != runID || first.RunName != "static fire #1" {
		t.Errorf("ids/run lost: %+v", first)
	}
	if first.Unit == nil || *first.Unit != "lbf" || first.RowCount == nil || *first.RowCount != 1234 {
		t.Errorf("unit/row count lost: %+v", first)
	}
	if first.TsMin == nil || !first.TsMin.Equal(tsMin) || first.TsMax == nil || !first.TsMax.Equal(tsMax) {
		t.Errorf("ts range lost: %+v", first)
	}
	second := got[1]
	if second.Unit != nil || second.RowCount != nil || second.TsMin != nil || second.TsMax != nil {
		t.Errorf("absent fields came back non-nil: %+v", second)
	}
}

// TestUnmarshalSnapshotChannelsLegacyBounds pins the additive parse-back:
// payloads written before microsecond bounds carried fraction-less RFC3339 seconds;
// time.Parse(RFC3339) accepts both shapes, so old snapshot rows keep
// decoding (no migration) while new ones carry six fractional digits.
func TestUnmarshalSnapshotChannelsLegacyBounds(t *testing.T) {
	runID := uuid.New()
	payload := []byte(`[{
		"id": "` + uuid.New().String() + `",
		"name": "thrust",
		"sourceColumn": "thrust [lbf]",
		"rowCount": null,
		"tsMin": "2026-01-01T00:00:00Z",
		"tsMax": "2026-01-01T00:00:01.5Z",
		"runId": "` + runID.String() + `",
		"runName": "legacy"
	}]`)
	got, err := unmarshalSnapshotChannels(payload)
	if err != nil {
		t.Fatalf("unmarshalSnapshotChannels(legacy bounds): %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("channels = %d, want 1", len(got))
	}
	if got[0].TsMin == nil || !got[0].TsMin.Equal(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("tsMin = %v, want the fraction-less second", got[0].TsMin)
	}
	if got[0].TsMax == nil || got[0].TsMax.UnixMicro() != time.Date(2026, 1, 1, 0, 0, 1, 500000000, time.UTC).UnixMicro() {
		t.Errorf("tsMax = %v, want 500 ms past the second", got[0].TsMax)
	}
}

func TestUnmarshalSnapshotChannelsRejectsGarbage(t *testing.T) {
	if _, err := unmarshalSnapshotChannels([]byte(`{not json`)); err == nil {
		t.Error("malformed payload accepted")
	}
	// A well-formed array with an unparseable channel id is rejected too.
	if _, err := unmarshalSnapshotChannels([]byte(`[{"id":"banana","name":"x","runId":"` + uuid.New().String() + `","runName":"r"}]`)); err == nil {
		t.Error("bad channel id accepted")
	}
}
