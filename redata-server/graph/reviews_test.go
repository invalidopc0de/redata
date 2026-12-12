package graph

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// Reviews (reviews design D1-D12): the D3 aggregate rule, the D2
// verification derivation, the JSON-payload validation, and the resolver
// surface (validation, error mapping, model conversion).

func reviewCheck(verification, check string, status store.CheckStatus, severity store.CheckSeverity, at time.Time) store.ReviewCheck {
	return store.ReviewCheck{
		ReviewID:     uuid.New(),
		Verification: verification,
		Check:        check,
		Params:       []byte("{}"),
		Status:       status,
		Severity:     severity,
		Message:      check + " message",
		RecordedAt:   at,
	}
}

func TestVerificationStatusAppliesTheD3Rule(t *testing.T) {
	// The rule, verbatim (D3): any ERROR-severity FAIL → fail; else any
	// error status → error; else any FAIL at warning severity → warning;
	// else any pass → pass; else skip.
	base := time.Date(2026, 12, 11, 3, 0, 0, 0, time.UTC)
	check := func(status store.CheckStatus, severity store.CheckSeverity) store.ReviewCheck {
		return reviewCheck("v", "c", status, severity, base)
	}
	tests := []struct {
		name   string
		checks []store.ReviewCheck
		want   model.VerificationStatus
	}{
		{
			name:   "error-severity fail wins over everything",
			checks: []store.ReviewCheck{check(store.CheckStatusPass, store.CheckSeverityError), check(store.CheckStatusFail, store.CheckSeverityError)},
			want:   model.VerificationStatusFail,
		},
		{
			name: "error-severity fail wins over an error status",
			checks: []store.ReviewCheck{
				check(store.CheckStatusError, store.CheckSeverityError),
				check(store.CheckStatusFail, store.CheckSeverityError),
			},
			want: model.VerificationStatusFail,
		},
		{
			name:   "error status wins over a warning fail",
			checks: []store.ReviewCheck{check(store.CheckStatusFail, store.CheckSeverityWarning), check(store.CheckStatusError, store.CheckSeverityWarning)},
			want:   model.VerificationStatusError,
		},
		{
			name:   "error status ignores its severity",
			checks: []store.ReviewCheck{check(store.CheckStatusError, store.CheckSeverityWarning)},
			want:   model.VerificationStatusError,
		},
		{
			name:   "warning-severity fail aggregates to warning",
			checks: []store.ReviewCheck{check(store.CheckStatusPass, store.CheckSeverityError), check(store.CheckStatusFail, store.CheckSeverityWarning)},
			want:   model.VerificationStatusWarning,
		},
		{
			name:   "passes aggregate to pass",
			checks: []store.ReviewCheck{check(store.CheckStatusPass, store.CheckSeverityError), check(store.CheckStatusSkip, store.CheckSeverityWarning)},
			want:   model.VerificationStatusPass,
		},
		{
			name:   "all skips aggregate to skip",
			checks: []store.ReviewCheck{check(store.CheckStatusSkip, store.CheckSeverityError), check(store.CheckStatusSkip, store.CheckSeverityWarning)},
			want:   model.VerificationStatusSkip,
		},
		{
			name:   "no checks aggregate to skip",
			checks: nil,
			want:   model.VerificationStatusSkip,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := verificationStatus(tc.checks)
			if err != nil {
				t.Fatalf("verificationStatus(%v) error: %v", tc.checks, err)
			}
			if got != tc.want {
				t.Errorf("verificationStatus(%v) = %v, want %v", tc.checks, got, tc.want)
			}
		})
	}
}

func TestVerificationStatusRejectsUnknownStatus(t *testing.T) {
	_, err := verificationStatus([]store.ReviewCheck{{Status: "weird"}})
	if err == nil || !strings.Contains(err.Error(), "unknown check status") {
		t.Fatalf("err = %v, want the unknown-status reason", err)
	}
}

func TestDeriveVerificationsOrdersByFirstRecorded(t *testing.T) {
	// D2: a verification exists the moment its first check row lands,
	// ordered by first-recorded. The checks arrive ordered by recorded
	// time; first appearance in that order IS first-recorded.
	base := time.Date(2026, 12, 11, 3, 0, 0, 0, time.UTC)
	checks := []store.ReviewCheck{
		reviewCheck("second", "b1", store.CheckStatusPass, store.CheckSeverityError, base),
		reviewCheck("first", "a1", store.CheckStatusFail, store.CheckSeverityError, base.Add(time.Minute)),
		reviewCheck("second", "b2", store.CheckStatusPass, store.CheckSeverityError, base.Add(2*time.Minute)),
		reviewCheck("first", "a2", store.CheckStatusPass, store.CheckSeverityError, base.Add(3*time.Minute)),
	}
	verifications, err := deriveVerifications(checks)
	if err != nil {
		t.Fatalf("deriveVerifications: %v", err)
	}
	if len(verifications) != 2 {
		t.Fatalf("deriveVerifications returned %d verifications, want 2", len(verifications))
	}
	// "second" recorded first (base < base+1m) even though its checks are
	// interleaved with "first"'s.
	if verifications[0].Name != "second" || verifications[1].Name != "first" {
		t.Errorf("verification order = [%s, %s], want [second, first] (first-recorded)",
			verifications[0].Name, verifications[1].Name)
	}
	if len(verifications[0].Checks) != 2 || len(verifications[1].Checks) != 2 {
		t.Errorf("check grouping = %d/%d, want 2/2", len(verifications[0].Checks), len(verifications[1].Checks))
	}
	// The aggregate rides each verification (D3): "first" holds an
	// error-severity fail, "second" only passes.
	if verifications[0].Status != model.VerificationStatusPass {
		t.Errorf("second status = %v, want PASS", verifications[0].Status)
	}
	if verifications[1].Status != model.VerificationStatusFail {
		t.Errorf("first status = %v, want FAIL", verifications[1].Status)
	}
	// firstRecordedAt is the group's earliest check.
	if !strings.HasPrefix(verifications[0].FirstRecordedAt, "2026-12-11T03:00:00.000000") {
		t.Errorf("firstRecordedAt = %s, want the group's earliest check at microsecond precision",
			verifications[0].FirstRecordedAt)
	}
}

func TestParseJSONPayload(t *testing.T) {
	payload, err := parseJSONPayload(`{"a": 1}`, "params")
	if err != nil || string(payload) != `{"a": 1}` {
		t.Fatalf("parseJSONPayload(object) = (%q, %v), want the bytes back", payload, err)
	}
	if _, err := parseJSONPayload(`{oops`, "params"); err == nil || !strings.Contains(err.Error(), "must be valid JSON") {
		t.Errorf("err = %v, want the invalid-JSON reason", err)
	}
	if _, err := parseJSONPayload(`[1, 2]`, "params"); err == nil || !strings.Contains(err.Error(), "must be a JSON object") {
		t.Errorf("err = %v, want the object-only reason", err)
	}
}

// fakeReviewStore feeds the review resolvers canned rows.
type fakeReviewStore struct {
	reviews []store.Review
	checks  []store.ReviewCheck
	err     error
}

func (f *fakeReviewStore) CreateReview(_ context.Context, in store.ReviewCreate) (store.Review, error) {
	if f.err != nil {
		return store.Review{}, f.err
	}
	rv := store.Review{
		ID: uuid.New(), RunID: in.RunID, Name: in.Name,
		Status: store.ReviewStatusRunning, StartedAt: in.StartedAt,
		Metadata: in.Metadata, SchemaVersion: in.SchemaVersion,
		CreatedBy: in.CreatedBy,
	}
	if rv.Metadata == nil {
		rv.Metadata = []byte("{}")
	}
	if rv.SchemaVersion == 0 {
		rv.SchemaVersion = 1
	}
	f.reviews = append(f.reviews, rv)
	return rv, nil
}

func (f *fakeReviewStore) DeleteReview(_ context.Context, id uuid.UUID) error {
	if f.err != nil {
		return f.err
	}
	for i, rv := range f.reviews {
		if rv.ID == id {
			f.reviews = append(f.reviews[:i], f.reviews[i+1:]...)
			return nil
		}
	}
	return store.ErrNotFound
}

func (f *fakeReviewStore) GetReview(_ context.Context, id uuid.UUID) (store.Review, error) {
	if f.err != nil {
		return store.Review{}, f.err
	}
	for _, rv := range f.reviews {
		if rv.ID == id {
			return rv, nil
		}
	}
	return store.Review{}, store.ErrNotFound
}

func (f *fakeReviewStore) ListAllReviews(_ context.Context) ([]store.Review, error) {
	if f.err != nil {
		return nil, f.err
	}
	out := make([]store.Review, len(f.reviews))
	copy(out, f.reviews)
	return out, nil
}

func (f *fakeReviewStore) ListReviewsForRun(_ context.Context, runID uuid.UUID) ([]store.Review, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []store.Review
	for _, rv := range f.reviews {
		if rv.RunID == runID {
			out = append(out, rv)
		}
	}
	return out, nil
}

func (f *fakeReviewStore) FinishReview(_ context.Context, id uuid.UUID, verdict store.ReviewVerdict, finishedAt time.Time) (store.Review, error) {
	if f.err != nil {
		return store.Review{}, f.err
	}
	for i := range f.reviews {
		if f.reviews[i].ID == id {
			f.reviews[i].Status = store.ReviewStatusComplete
			f.reviews[i].Verdict = &verdict
			f.reviews[i].FinishedAt = &finishedAt
			return f.reviews[i], nil
		}
	}
	return store.Review{}, store.ErrNotFound
}

func (f *fakeReviewStore) RecordCheckResult(_ context.Context, in store.ReviewCheckCreate) (store.ReviewCheck, error) {
	if f.err != nil {
		return store.ReviewCheck{}, f.err
	}
	c := store.ReviewCheck{
		ReviewID: in.ReviewID, Verification: in.Verification, Check: in.Check,
		Params: in.Params, Status: in.Status, Severity: in.Severity,
		Message: in.Message, Details: in.Details, RecordedAt: in.RecordedAt,
	}
	if c.Params == nil {
		c.Params = []byte("{}")
	}
	f.checks = append(f.checks, c)
	return c, nil
}

func (f *fakeReviewStore) ListReviewChecks(_ context.Context, reviewID uuid.UUID) ([]store.ReviewCheck, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []store.ReviewCheck
	for _, c := range f.checks {
		if c.ReviewID == reviewID {
			out = append(out, c)
		}
	}
	return out, nil
}

func newReviewTestResolver(reviews *fakeReviewStore) *Resolver {
	r := newTestResolver(&fakeSystems{}, &fakeRuns{}, &fakeProps{})
	r.ReviewStore = reviews
	return r
}

func TestCreateReviewValidatesInput(t *testing.T) {
	reviews := &fakeReviewStore{}
	r := newReviewTestResolver(reviews)

	if _, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: "not-a-uuid", Name: "review",
	}); err == nil || !strings.Contains(err.Error(), "invalid runId") {
		t.Fatalf("err = %v, want the invalid-runId reason", err)
	}
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "   ",
	}); err == nil || !strings.Contains(err.Error(), "must not be empty") {
		t.Fatalf("err = %v, want the empty-name reason", err)
	}
	if _, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "review", Metadata: strPtr(`[1,2]`),
	}); err == nil || !strings.Contains(err.Error(), "must be a JSON object") {
		t.Fatalf("err = %v, want the object-only reason", err)
	}
}

func TestCreateReviewDefaultsAndRunNotFound(t *testing.T) {
	reviews := &fakeReviewStore{}
	r := newReviewTestResolver(reviews)
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}

	created, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "post-flight",
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	// D9: schema_version defaults to pyreviewer's SCHEMA_VERSION (1); the
	// status is running; metadata reads as "{}".
	if created.SchemaVersion != 1 {
		t.Errorf("schemaVersion = %d, want 1", created.SchemaVersion)
	}
	if created.Status != model.ReviewStatusRunning {
		t.Errorf("status = %v, want RUNNING", created.Status)
	}
	if created.Metadata != "{}" {
		t.Errorf("metadata = %q, want {}", created.Metadata)
	}
	if created.Verifications == nil || len(created.Verifications) != 0 {
		t.Errorf("verifications = %v, want the empty list", created.Verifications)
	}

	// An unknown run surfaces as "run not found" (the store's FK mapping).
	unknown := &fakeReviewStore{err: store.ErrNotFound}
	r2 := newReviewTestResolver(unknown)
	if _, err := r2.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: uuid.New().String(), Name: "review",
	}); err == nil || !strings.Contains(err.Error(), "run not found") {
		t.Fatalf("err = %v, want the run-not-found reason", err)
	}
}

func TestRecordCheckResultValidatesInput(t *testing.T) {
	reviews := &fakeReviewStore{}
	r := newReviewTestResolver(reviews)
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	created, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "review",
	})
	if err != nil {
		t.Fatal(err)
	}

	base := model.RecordCheckResultInput{
		ReviewID:     created.ID,
		Verification: "structural",
		Check:        "thrust-in-range",
		Status:       model.CheckStatusPass,
		Message:      "thrust held the band",
	}
	if _, err := r.Mutation().RecordCheckResult(testContext(), model.RecordCheckResultInput{
		ReviewID: base.ReviewID, Verification: "  ", Check: base.Check,
		Status: base.Status, Message: base.Message,
	}); err == nil || !strings.Contains(err.Error(), "verification must not be empty") {
		t.Fatalf("err = %v, want the empty-verification reason", err)
	}
	if _, err := r.Mutation().RecordCheckResult(testContext(), model.RecordCheckResultInput{
		ReviewID: base.ReviewID, Verification: base.Verification, Check: " ",
		Status: base.Status, Message: base.Message,
	}); err == nil || !strings.Contains(err.Error(), "check name must not be empty") {
		t.Fatalf("err = %v, want the empty-check reason", err)
	}
	if _, err := r.Mutation().RecordCheckResult(testContext(), model.RecordCheckResultInput{
		ReviewID: base.ReviewID, Verification: base.Verification, Check: base.Check,
		Status: base.Status, Message: base.Message, Params: strPtr(`nope`),
	}); err == nil || !strings.Contains(err.Error(), "must be valid JSON") {
		t.Fatalf("err = %v, want the invalid-params reason", err)
	}
	if _, err := r.Mutation().RecordCheckResult(testContext(), model.RecordCheckResultInput{
		ReviewID: base.ReviewID, Verification: base.Verification, Check: base.Check,
		Status: base.Status, Message: base.Message, RecordedAt: strPtr("yesterday"),
	}); err == nil || !strings.Contains(err.Error(), "RFC3339") {
		t.Fatalf("err = %v, want the RFC3339 reason", err)
	}

	recorded, err := r.Mutation().RecordCheckResult(testContext(), base)
	if err != nil {
		t.Fatalf("RecordCheckResult: %v", err)
	}
	// pyreviewer's default severity rides when the input omits it.
	if recorded.Severity != model.CheckSeverityError {
		t.Errorf("severity = %v, want ERROR (pyreviewer's default)", recorded.Severity)
	}
	if recorded.Params != "{}" {
		t.Errorf("params = %q, want {}", recorded.Params)
	}

	// An unknown review surfaces as "review not found".
	unknown := &fakeReviewStore{err: store.ErrNotFound}
	r2 := newReviewTestResolver(unknown)
	if _, err := r2.Mutation().RecordCheckResult(testContext(), base); err == nil ||
		!strings.Contains(err.Error(), "review not found") {
		t.Fatalf("err = %v, want the review-not-found reason", err)
	}
}

func TestFinishReview(t *testing.T) {
	reviews := &fakeReviewStore{}
	r := newReviewTestResolver(reviews)
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	created, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "review",
	})
	if err != nil {
		t.Fatal(err)
	}

	finished, err := r.Mutation().FinishReview(testContext(), created.ID, model.ReviewVerdictFail, strPtr("2026-12-11T04:00:00Z"))
	if err != nil {
		t.Fatalf("FinishReview: %v", err)
	}
	if finished.Status != model.ReviewStatusComplete {
		t.Errorf("status = %v, want COMPLETE", finished.Status)
	}
	if finished.Verdict == nil || *finished.Verdict != model.ReviewVerdictFail {
		t.Errorf("verdict = %v, want FAIL", finished.Verdict)
	}
	if finished.FinishedAt == nil || !strings.HasPrefix(*finished.FinishedAt, "2026-12-11T04:00:00.000000") {
		t.Errorf("finishedAt = %v, want the supplied instant at microsecond precision", finished.FinishedAt)
	}

	if _, err := r.Mutation().FinishReview(testContext(), uuid.New().String(), model.ReviewVerdictPass, nil); err == nil ||
		!strings.Contains(err.Error(), "review not found") {
		t.Fatalf("err = %v, want the review-not-found reason", err)
	}
}

func TestReviewQueries(t *testing.T) {
	reviews := &fakeReviewStore{}
	r := newReviewTestResolver(reviews)
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	created, err := r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "review",
	})
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 12, 11, 3, 0, 0, 0, time.UTC)
	errorSeverity := model.CheckSeverityError
	recordedAt := base.Format(time.RFC3339)
	if _, err := r.Mutation().RecordCheckResult(testContext(), model.RecordCheckResultInput{
		ReviewID: created.ID, Verification: "structural", Check: "thrust",
		Status: model.CheckStatusFail, Severity: &errorSeverity,
		Message: "thrust out of band", RecordedAt: &recordedAt,
	}); err != nil {
		t.Fatal(err)
	}

	// reviews (no runId): the board's column 1 — every review, each row
	// carrying its run (amendment A4).
	all, err := r.Query().Reviews(testContext(), nil)
	if err != nil {
		t.Fatalf("Reviews: %v", err)
	}
	if len(all) != 1 || all[0].ID != created.ID {
		t.Fatalf("Reviews = %v, want the one review", all)
	}
	if all[0].Run == nil || all[0].Run.ID != run.ID.String() {
		t.Errorf("run = %v, want the review's run", all[0].Run)
	}
	// The list shape carries the empty verification list; the detail query
	// derives the real set.
	if len(all[0].Verifications) != 0 {
		t.Errorf("verifications = %v, want the empty list on the list shape", all[0].Verifications)
	}

	// review: the detail payload derives verifications from the check rows.
	detail, err := r.Query().Review(testContext(), created.ID)
	if err != nil {
		t.Fatalf("Review: %v", err)
	}
	if len(detail.Verifications) != 1 || detail.Verifications[0].Name != "structural" {
		t.Fatalf("verifications = %v, want the derived structural verification", detail.Verifications)
	}
	if detail.Verifications[0].Status != model.VerificationStatusFail {
		t.Errorf("verification status = %v, want FAIL (D3)", detail.Verifications[0].Status)
	}
	if len(detail.Verifications[0].Checks) != 1 {
		t.Errorf("checks = %d, want 1", len(detail.Verifications[0].Checks))
	}

	// An unknown review is null, not an error (the plotSnapshot convention).
	missing, err := r.Query().Review(testContext(), uuid.New().String())
	if err != nil || missing != nil {
		t.Fatalf("Review(unknown) = (%v, %v), want (nil, nil)", missing, err)
	}

	// reviews: loud reference on an unknown run.
	unknownRun := uuid.New().String()
	if _, err := r.Query().Reviews(testContext(), &unknownRun); err == nil ||
		!strings.Contains(err.Error(), "run not found") {
		t.Fatalf("err = %v, want the run-not-found reason", err)
	}
	byRunID := run.ID.String()
	byRun, err := r.Query().Reviews(testContext(), &byRunID)
	if err != nil {
		t.Fatalf("Reviews: %v", err)
	}
	if len(byRun) != 1 || byRun[0].Run == nil || byRun[0].Run.ID != run.ID.String() {
		t.Errorf("Reviews = %v, want the run's review carrying the run", byRun)
	}
	// The run's reviews carry their derived verifications (the offense
	// anchors ride the check rows, amendment A3) — the same detail payload
	// the singular resolver builds, so a run's offenses come through here.
	if len(byRun[0].Verifications) != 1 || byRun[0].Verifications[0].Name != "structural" {
		t.Errorf("verifications = %v, want the derived structural verification", byRun[0].Verifications)
	}
	if len(byRun[0].Verifications[0].Checks) != 1 {
		t.Errorf("checks = %d, want 1", len(byRun[0].Verifications[0].Checks))
	}
}

func TestDeleteReviewIsCreatorOrAdmin(t *testing.T) {
	// reviews design A5: the creator may always delete their own review;
	// the admin tier (or an instance admin) deletes reviews on the
	// review's run's system; nobody else. Reviews with no author (created
	// before authorship existed) are admin-deletable only.
	runs := &fakeRuns{}
	run, err := runs.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	reviews := &fakeReviewStore{}
	roles := &fakeRoles{}
	r := &Resolver{
		RunStore:    runs,
		ReviewStore: reviews,
		RoleStore:   roles,
	}

	alice := subjectCtx("alice")
	// The instance admin seeds the reviews (the lifecycle gate is the
	// reviewer tier; the instance admin holds every capability).
	roles.isAdmin = true
	created, err := r.Mutation().CreateReview(alice, model.CreateReviewInput{
		RunID: run.ID.String(), Name: "post-flight",
	})
	if err != nil {
		t.Fatal(err)
	}
	// The creator rides the row (A5) — the model carries the subject.
	if created.CreatedBy == nil || *created.CreatedBy != "alice" {
		t.Errorf("createdBy = %v, want the creator's subject", created.CreatedBy)
	}
	roles.isAdmin = false

	// A subject who is not the creator is refused — the reason names both
	// paths (creator, or admin on the run's system).
	_, err = r.Mutation().DeleteReview(subjectCtx("bob"), created.ID)
	if err == nil || !strings.Contains(err.Error(),
		"deleting this review requires being its creator or the admin tier instance-wide") {
		t.Fatalf("DeleteReview as non-creator = %v, want the creator-or-admin reason", err)
	}

	// The creator deletes their own review — tier-independent.
	if ok, err := r.Mutation().DeleteReview(alice, created.ID); err != nil || !ok {
		t.Fatalf("DeleteReview as creator = (%v, %v), want (true, nil)", ok, err)
	}

	// An admin deletes anyone's review.
	roles.isAdmin = true
	other, err := r.Mutation().CreateReview(alice, model.CreateReviewInput{
		RunID: run.ID.String(), Name: "static fire",
	})
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := r.Mutation().DeleteReview(subjectCtx("carol"), other.ID); err != nil || !ok {
		t.Fatalf("DeleteReview as admin = (%v, %v), want (true, nil)", ok, err)
	}
	roles.isAdmin = false

	// A no-author review (the NULL backfill) is admin-deletable only, and
	// the bootstrap subject is exempt by construction (the dev stack's
	// headless credential).
	legacy := store.Review{
		ID: uuid.New(), RunID: run.ID, Name: "legacy",
		Status: store.ReviewStatusRunning, StartedAt: time.Now().UTC(),
		Metadata: []byte("{}"), SchemaVersion: 1,
	}
	reviews.reviews = append(reviews.reviews, legacy)
	if _, err := r.Mutation().DeleteReview(subjectCtx("bob"), legacy.ID.String()); err == nil ||
		!strings.Contains(err.Error(), "creator or the admin tier") {
		t.Fatalf("DeleteReview of a no-author review as non-admin = %v, want the creator-or-admin reason", err)
	}
	if ok, err := r.Mutation().DeleteReview(testContext(), legacy.ID.String()); err != nil || !ok {
		t.Fatalf("DeleteReview as bootstrap = (%v, %v), want (true, nil)", ok, err)
	}
}

func TestReviewLifecycleEnforcesReviewerTier(t *testing.T) {
	// The confirmed mapping: reviewer creates, records, and finishes
	// reviews — the lifecycle is a reviewer-tier write on the review's
	// run.
	sysID := uuid.New()
	runs := &fakeRuns{}
	run, err := runs.CreateRun(testContext(), "lifecycle run", &sysID)
	if err != nil {
		t.Fatal(err)
	}
	reviews := &fakeReviewStore{}
	rbac := newEnforcementRbac()
	r := &Resolver{RunStore: runs, ReviewStore: reviews, RbacStore: rbac}

	alice := subjectCtx("alice")
	_, err = r.Mutation().CreateReview(alice, model.CreateReviewInput{
		RunID: run.ID.String(), Name: "post-flight",
	})
	if err == nil || !strings.Contains(err.Error(), "creating a review requires the reviewer tier on system") {
		t.Fatalf("CreateReview without the tier = %v, want the reviewer-tier reason", err)
	}

	rbac.res = store.Resolution{
		Subject:      "alice",
		Tiers:        map[store.Tier]bool{store.TierReviewer: true},
		Capabilities: map[store.Capability]bool{store.CapReviewLifecycle: true},
	}
	created, err := r.Mutation().CreateReview(alice, model.CreateReviewInput{
		RunID: run.ID.String(), Name: "post-flight",
	})
	if err != nil {
		t.Fatalf("CreateReview with the reviewer tier: %v", err)
	}

	// Recording and finishing are the same tier's write.
	rbac.res = store.Resolution{Subject: "bob"}
	_, err = r.Mutation().RecordCheckResult(subjectCtx("bob"), model.RecordCheckResultInput{
		ReviewID: created.ID, Verification: "structural", Check: "thrust",
		Status: model.CheckStatusPass,
	})
	if err == nil || !strings.Contains(err.Error(), "recording a check requires the reviewer tier on system") {
		t.Fatalf("RecordCheckResult without the tier = %v, want the reviewer-tier reason", err)
	}
	_, err = r.Mutation().FinishReview(subjectCtx("bob"), created.ID, model.ReviewVerdictPass, nil)
	if err == nil || !strings.Contains(err.Error(), "finishing a review requires the reviewer tier on system") {
		t.Fatalf("FinishReview without the tier = %v, want the reviewer-tier reason", err)
	}
}

func TestReviewResolverStoreErrorsAreInternal(t *testing.T) {
	// A store fault other than not-found is an internal error, never a
	// leak of the underlying cause.
	r := newReviewTestResolver(&fakeReviewStore{err: errors.New("boom")})
	run, err := r.RunStore.CreateRun(testContext(), "review run", nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.Mutation().CreateReview(testContext(), model.CreateReviewInput{
		RunID: run.ID.String(), Name: "review",
	})
	if err == nil || !strings.Contains(err.Error(), "internal server error") {
		t.Fatalf("err = %v, want the generic internal error", err)
	}
}
