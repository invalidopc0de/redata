package graph

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// Review read-side helpers (reviews design D1-D12): the store→model
// converters, the D3 aggregate rule, and the verification derivation.
// They live out of schema.resolvers.go because gqlgen rewrites that file.

// toModelReview maps a store review (reviews design D2). Times render at
// the shared six-digit microsecond layout (store.TsBoundLayout) — the same
// shape the catalog bounds and tag anchors carry, so the UI's epoch parser
// is one function. Metadata is always a non-nil string because the column
// is NOT NULL (the store defaults nil to "{}"). Verifications start as the
// empty list — a review without check rows has no verifications (D2) — and
// the detail query fills the derived set in.
func toModelReview(rv store.Review) (*model.Review, error) {
	status, err := toModelReviewStatus(rv.Status)
	if err != nil {
		return nil, err
	}
	m := &model.Review{
		ID:            rv.ID.String(),
		RunID:         rv.RunID.String(),
		Name:          rv.Name,
		Status:        status,
		StartedAt:     rv.StartedAt.UTC().Format(store.TsBoundLayout),
		Metadata:      string(rv.Metadata),
		SchemaVersion: int32(rv.SchemaVersion),
		Verifications: []*model.ReviewVerification{},
	}
	if rv.Verdict != nil {
		verdict, err := toModelReviewVerdict(*rv.Verdict)
		if err != nil {
			return nil, err
		}
		m.Verdict = &verdict
	}
	if rv.FinishedAt != nil {
		finished := rv.FinishedAt.UTC().Format(store.TsBoundLayout)
		m.FinishedAt = &finished
	}
	if rv.CreatedBy != nil {
		createdBy := *rv.CreatedBy
		m.CreatedBy = &createdBy
	}
	return m, nil
}

// toModelReviewCheck maps a store check row. Recorded time renders at the
// microsecond layout: two checks of one verification can share a second,
// and the board's order is the recorded time.
func toModelReviewCheck(c store.ReviewCheck) (*model.ReviewCheck, error) {
	status, err := toModelCheckStatus(c.Status)
	if err != nil {
		return nil, err
	}
	severity, err := toModelCheckSeverity(c.Severity)
	if err != nil {
		return nil, err
	}
	m := &model.ReviewCheck{
		Verification: c.Verification,
		Check:        c.Check,
		Params:       string(c.Params),
		Status:       status,
		Severity:     severity,
		Message:      c.Message,
		RecordedAt:   c.RecordedAt.UTC().Format(store.TsBoundLayout),
	}
	if c.Details != nil {
		details := string(c.Details)
		m.Details = &details
	}
	// Offense anchors (reviews amendment A2): the stored jsonb list, or
	// the empty list when the check recorded none — the board renders a
	// check without offenses exactly as it does today. The truncated
	// count rides beside it: the cap's overflow, surfaced not dropped.
	m.Offenses = []*model.OffenseAnchor{}
	if len(c.Offenses) > 0 {
		var stored []storedOffense
		if err := json.Unmarshal(c.Offenses, &stored); err == nil {
			for _, anchor := range stored {
				a := model.OffenseAnchor{
					Channel: anchor.Channel,
					From:    anchor.From,
				}
				if anchor.To != nil {
					to := *anchor.To
					a.To = &to
				}
				m.Offenses = append(m.Offenses, &a)
			}
		}
	}
	m.OffensesTruncated = int32(c.OffensesTruncated)
	return m, nil
}

// maxOffenseAnchors is the per-check-result anchor cap (reviews amendment
// A2 addendum): the server stores at most this many anchors per check
// result and records the overflow count beside them. Refusing the whole
// result would lose the verdict's evidence; silently dropping the excess
// would lose honesty — so the excess is counted and surfaced.
const maxOffenseAnchors = 1000

// storedOffense is the jsonb shape an anchor list stores: the wire's
// channel and normalized times, `to` null for a point anchor.
type storedOffense struct {
	Channel string  `json:"channel"`
	From    string  `json:"from"`
	To      *string `json:"to"`
}

// applyOffenseCap keeps the first maxOffenseAnchors anchors and reports
// the overflow count (0 when the author stayed under the cap). The cap
// lands before the store, so the stored list and the count always agree.
func applyOffenseCap(anchors []storedOffense) ([]storedOffense, int) {
	if len(anchors) <= maxOffenseAnchors {
		return anchors, 0
	}
	return anchors[:maxOffenseAnchors], len(anchors) - maxOffenseAnchors
}

// parseOffenseAnchors validates the wire's anchors and normalizes their
// times to the stored layout: the channel names the channel within the
// run's streams (loud when empty), `to` is optional and never precedes
// `from`. The normalization keeps one parser reading every stamp on the
// read side.
func parseOffenseAnchors(inputs []*model.OffenseAnchorInput) ([]storedOffense, error) {
	if len(inputs) == 0 {
		return nil, nil
	}
	anchors := make([]storedOffense, 0, len(inputs))
	for i, input := range inputs {
		if input == nil {
			return nil, fmt.Errorf("offense %d: anchor must not be null", i)
		}
		channel := strings.TrimSpace(input.Channel)
		if channel == "" {
			return nil, fmt.Errorf("offense %d: channel must not be empty", i)
		}
		from, err := parseTime(input.From, fmt.Sprintf("offense %d from", i))
		if err != nil {
			return nil, err
		}
		stored := storedOffense{
			Channel: channel,
			From:    from.UTC().Format(store.TsBoundLayout),
		}
		if input.To != nil {
			to, terr := parseTime(*input.To, fmt.Sprintf("offense %d to", i))
			if terr != nil {
				return nil, terr
			}
			if to.Before(from) {
				return nil, fmt.Errorf("offense %d: 'to' precedes 'from'", i)
			}
			normalized := to.UTC().Format(store.TsBoundLayout)
			stored.To = &normalized
		}
		anchors = append(anchors, stored)
	}
	return anchors, nil
}

// deriveVerifications groups a review's check rows into verifications
// (reviews design D2): a verification exists the moment its first check
// row lands, ordered by first-recorded. The checks arrive ordered by
// recorded time, so first appearance in that order IS first-recorded.
// Each verification's status is the aggregate over its checks (D3).
func deriveVerifications(checks []store.ReviewCheck) ([]*model.ReviewVerification, error) {
	var order []string
	byVerification := map[string][]store.ReviewCheck{}
	for _, c := range checks {
		if _, seen := byVerification[c.Verification]; !seen {
			order = append(order, c.Verification)
		}
		byVerification[c.Verification] = append(byVerification[c.Verification], c)
	}
	verifications := make([]*model.ReviewVerification, 0, len(order))
	for _, name := range order {
		group := byVerification[name]
		status, err := verificationStatus(group)
		if err != nil {
			return nil, err
		}
		m := &model.ReviewVerification{
			Name:            name,
			Status:          status,
			FirstRecordedAt: group[0].RecordedAt.UTC().Format(store.TsBoundLayout),
			Checks:          make([]*model.ReviewCheck, 0, len(group)),
		}
		for _, c := range group {
			cm, err := toModelReviewCheck(c)
			if err != nil {
				return nil, err
			}
			m.Checks = append(m.Checks, cm)
		}
		verifications = append(verifications, m)
	}
	return verifications, nil
}

// verificationStatus derives a verification's status from its checks —
// the D3 rule, written down: any ERROR-severity FAIL → FAIL; else any
// ERROR status → ERROR; else any FAIL at warning severity → WARNING; else
// any PASS → PASS; else SKIP. Check rows keep pyreviewer's status/severity
// verbatim; the aggregate is read-side only — nothing stores it.
func verificationStatus(checks []store.ReviewCheck) (model.VerificationStatus, error) {
	var (
		errorSeverityFail bool
		errorStatus       bool
		warningFail       bool
		pass              bool
	)
	for _, c := range checks {
		switch c.Status {
		case store.CheckStatusFail:
			if c.Severity == store.CheckSeverityError {
				errorSeverityFail = true
			} else {
				warningFail = true
			}
		case store.CheckStatusError:
			errorStatus = true
		case store.CheckStatusPass:
			pass = true
		case store.CheckStatusSkip:
			// Contributes nothing: a verification whose checks all
			// skipped aggregates to SKIP.
		default:
			return "", fmt.Errorf("unknown check status %q", string(c.Status))
		}
	}
	switch {
	case errorSeverityFail:
		return model.VerificationStatusFail, nil
	case errorStatus:
		return model.VerificationStatusError, nil
	case warningFail:
		return model.VerificationStatusWarning, nil
	case pass:
		return model.VerificationStatusPass, nil
	default:
		return model.VerificationStatusSkip, nil
	}
}

// parseJSONPayload validates a JSON-string payload — params, details,
// metadata: the schema carries JSON objects as strings (the
// RunChannel.metadata convention) — and returns its bytes for storage.
// The object requirement is the payload's contract: pyreviewer's
// CheckResult carries params and details as dicts, and the review
// metadata is an object.
func parseJSONPayload(raw, field string) ([]byte, error) {
	var parsed any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return nil, fmt.Errorf("invalid %s: must be valid JSON", field)
	}
	if _, ok := parsed.(map[string]any); !ok {
		return nil, fmt.Errorf("invalid %s: must be a JSON object", field)
	}
	return []byte(raw), nil
}

func toModelReviewStatus(s store.ReviewStatus) (model.ReviewStatus, error) {
	switch s {
	case store.ReviewStatusRunning:
		return model.ReviewStatusRunning, nil
	case store.ReviewStatusComplete:
		return model.ReviewStatusComplete, nil
	default:
		return "", fmt.Errorf("unknown review status %q", string(s))
	}
}

func toModelReviewVerdict(v store.ReviewVerdict) (model.ReviewVerdict, error) {
	switch v {
	case store.ReviewVerdictPass:
		return model.ReviewVerdictPass, nil
	case store.ReviewVerdictFail:
		return model.ReviewVerdictFail, nil
	case store.ReviewVerdictIncomplete:
		return model.ReviewVerdictIncomplete, nil
	default:
		return "", fmt.Errorf("unknown review verdict %q", string(v))
	}
}

func toModelCheckStatus(s store.CheckStatus) (model.CheckStatus, error) {
	switch s {
	case store.CheckStatusPass:
		return model.CheckStatusPass, nil
	case store.CheckStatusFail:
		return model.CheckStatusFail, nil
	case store.CheckStatusError:
		return model.CheckStatusError, nil
	case store.CheckStatusSkip:
		return model.CheckStatusSkip, nil
	default:
		return "", fmt.Errorf("unknown check status %q", string(s))
	}
}

func toModelCheckSeverity(s store.CheckSeverity) (model.CheckSeverity, error) {
	switch s {
	case store.CheckSeverityError:
		return model.CheckSeverityError, nil
	case store.CheckSeverityWarning:
		return model.CheckSeverityWarning, nil
	default:
		return "", fmt.Errorf("unknown check severity %q", string(s))
	}
}

func toStoreCheckStatus(s model.CheckStatus) (store.CheckStatus, error) {
	switch s {
	case model.CheckStatusPass:
		return store.CheckStatusPass, nil
	case model.CheckStatusFail:
		return store.CheckStatusFail, nil
	case model.CheckStatusError:
		return store.CheckStatusError, nil
	case model.CheckStatusSkip:
		return store.CheckStatusSkip, nil
	default:
		return "", fmt.Errorf("unknown check status %q", string(s))
	}
}

func toStoreCheckSeverity(s model.CheckSeverity) (store.CheckSeverity, error) {
	switch s {
	case model.CheckSeverityError:
		return store.CheckSeverityError, nil
	case model.CheckSeverityWarning:
		return store.CheckSeverityWarning, nil
	default:
		return "", fmt.Errorf("unknown check severity %q", string(s))
	}
}

func toStoreReviewVerdict(v model.ReviewVerdict) (store.ReviewVerdict, error) {
	switch v {
	case model.ReviewVerdictPass:
		return store.ReviewVerdictPass, nil
	case model.ReviewVerdictFail:
		return store.ReviewVerdictFail, nil
	case model.ReviewVerdictIncomplete:
		return store.ReviewVerdictIncomplete, nil
	default:
		return "", fmt.Errorf("unknown review verdict %q", string(v))
	}
}
