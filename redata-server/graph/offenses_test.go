package graph

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The offense-anchor surface (reviews amendment A2): the record-time cap
// and its overflow count, the wire validation + time normalization, and
// the read-side mapping back to the wire shape. The board's merge and
// show-all logic lives client-side (src/api/offenses.ts) and is pinned
// there.

func anchor(channel, from, to string) *model.OffenseAnchorInput {
	a := &model.OffenseAnchorInput{Channel: channel, From: from}
	if to != "" {
		a.To = &to
	}
	return a
}

func TestApplyOffenseCapUnderCapKeepsEverything(t *testing.T) {
	anchors := []storedOffense{{Channel: "eng.thrust", From: "a"}, {Channel: "eng.thrust", From: "b"}}
	kept, truncated := applyOffenseCap(anchors)
	if truncated != 0 {
		t.Errorf("truncated = %d, want 0 under the cap", truncated)
	}
	if len(kept) != 2 {
		t.Errorf("kept = %d anchors, want 2", len(kept))
	}
}

func TestApplyOffenseCapTruncatesAndCountsTheOverflow(t *testing.T) {
	// One over the cap, then a batch: the overflow count is what the
	// row records and the UI surfaces (A2 addendum's loud overflow).
	single := make([]storedOffense, maxOffenseAnchors+1)
	kept, truncated := applyOffenseCap(single)
	if truncated != 1 || len(kept) != maxOffenseAnchors {
		t.Errorf("cap+1 = (%d kept, %d truncated), want (%d, 1)",
			len(kept), truncated, maxOffenseAnchors)
	}
	if &kept[0] != &single[0] {
		t.Errorf("kept is not a prefix of the input")
	}

	batch := make([]storedOffense, maxOffenseAnchors+250)
	for i := range batch {
		batch[i] = storedOffense{Channel: "eng.thrust"}
	}
	kept, truncated = applyOffenseCap(batch)
	if truncated != 250 || len(kept) != maxOffenseAnchors {
		t.Errorf("cap+250 = (%d kept, %d truncated), want (%d, 250)",
			len(kept), truncated, maxOffenseAnchors)
	}
}

func TestParseOffenseAnchorsNormalizesTimes(t *testing.T) {
	// A non-UTC offset and a span: the stored form is the shared
	// microsecond layout in UTC, so one parser reads every stamp.
	anchors, err := parseOffenseAnchors([]*model.OffenseAnchorInput{
		anchor("eng.thrust", "2026-12-12T09:52:11.904+02:00", ""),
		anchor("eng.thrust", "2026-12-12T07:52:11Z", "2026-12-12T07:52:40Z"),
	})
	if err != nil {
		t.Fatalf("parseOffenseAnchors: %v", err)
	}
	if len(anchors) != 2 {
		t.Fatalf("parsed %d anchors, want 2", len(anchors))
	}
	if anchors[0].From != "2026-12-12T07:52:11.904000Z" {
		t.Errorf("point from = %q, want the UTC microsecond layout", anchors[0].From)
	}
	if anchors[0].To != nil {
		t.Errorf("point to = %v, want nil", anchors[0].To)
	}
	if anchors[1].From != "2026-12-12T07:52:11.000000Z" ||
		anchors[1].To == nil || *anchors[1].To != "2026-12-12T07:52:40.000000Z" {
		t.Errorf("span = %+v, want the normalized from/to pair", anchors[1])
	}
}

func TestParseOffenseAnchorsRejectsBadAnchors(t *testing.T) {
	cases := []struct {
		name  string
		input []*model.OffenseAnchorInput
		want  string
	}{
		{"empty channel", []*model.OffenseAnchorInput{anchor("  ", "2026-12-12T07:52:11Z", "")}, "channel must not be empty"},
		{"null anchor", []*model.OffenseAnchorInput{nil}, "anchor must not be null"},
		{"bad from", []*model.OffenseAnchorInput{anchor("eng.thrust", "yesterday", "")}, "RFC3339"},
		{"to before from", []*model.OffenseAnchorInput{
			anchor("eng.thrust", "2026-12-12T07:52:40Z", "2026-12-12T07:52:11Z")},
			"precedes"},
	}
	for _, tc := range cases {
		_, err := parseOffenseAnchors(tc.input)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want it to mention %q", tc.name, err, tc.want)
		}
	}
}

func TestToModelReviewCheckCarriesOffenses(t *testing.T) {
	to := "2026-12-12T07:52:40.000000Z"
	stored, err := json.Marshal([]storedOffense{
		{Channel: "eng.thrust", From: "2026-12-12T07:52:11.904000Z"},
		{Channel: "eng.thrust", From: "2026-12-12T07:52:30.000000Z", To: &to},
	})
	if err != nil {
		t.Fatalf("marshaling stored offenses: %v", err)
	}
	m, err := toModelReviewCheck(store.ReviewCheck{
		Check:             "NeverAbove(thrust, 120)",
		Status:            store.CheckStatusFail,
		Severity:          store.CheckSeverityError,
		Offenses:          stored,
		OffensesTruncated: 7,
	})
	if err != nil {
		t.Fatalf("toModelReviewCheck: %v", err)
	}
	if len(m.Offenses) != 2 || m.OffensesTruncated != 7 {
		t.Fatalf("model offenses = %+v (truncated %d), want 2 anchors and 7 truncated",
			m.Offenses, m.OffensesTruncated)
	}
	if m.Offenses[0].To != nil || m.Offenses[1].To == nil || *m.Offenses[1].To != to {
		t.Errorf("anchor to values = %v / %v, want nil / %q",
			m.Offenses[0].To, m.Offenses[1].To, to)
	}

	// A check without offenses renders as today: the empty list, not nil.
	bare, err := toModelReviewCheck(store.ReviewCheck{
		Check:    "InRange(pressure, 180..240)",
		Status:   store.CheckStatusPass,
		Severity: store.CheckSeverityError,
	})
	if err != nil {
		t.Fatalf("toModelReviewCheck: %v", err)
	}
	if bare.Offenses == nil || len(bare.Offenses) != 0 || bare.OffensesTruncated != 0 {
		t.Errorf("bare check offenses = %v (truncated %d), want an empty list",
			bare.Offenses, bare.OffensesTruncated)
	}
}
