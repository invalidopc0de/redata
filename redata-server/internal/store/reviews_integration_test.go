package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The review store (reviews design D2/D8): the lifecycle, the natural-key
// upsert's idempotency, the check ordering the derivation groups on, and
// the cascade from run delete.

func TestReviewCreateAndLifecycle(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "review store run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	started := time.Date(2026, 12, 11, 3, 0, 0, 123456000, time.UTC)
	review, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "post-flight", StartedAt: started,
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	if review.Status != ReviewStatusRunning {
		t.Errorf("status = %q, want running", review.Status)
	}
	if review.Verdict != nil {
		t.Errorf("verdict = %v, want nil while running", review.Verdict)
	}
	if review.FinishedAt != nil {
		t.Errorf("finishedAt = %v, want nil while running", review.FinishedAt)
	}
	if string(review.Metadata) != "{}" {
		t.Errorf("metadata = %q, want {}", review.Metadata)
	}
	if review.SchemaVersion != 1 {
		t.Errorf("schemaVersion = %d, want 1 (pyreviewer's default)", review.SchemaVersion)
	}

	fetched, err := p.GetReview(ctx, review.ID)
	if err != nil {
		t.Fatalf("GetReview: %v", err)
	}
	if fetched.ID != review.ID || fetched.Name != "post-flight" {
		t.Errorf("GetReview = %+v, want the created review", fetched)
	}

	finished := time.Date(2026, 12, 11, 4, 30, 0, 0, time.UTC)
	verdict := ReviewVerdictFail
	completed, err := p.FinishReview(ctx, review.ID, verdict, finished)
	if err != nil {
		t.Fatalf("FinishReview: %v", err)
	}
	if completed.Status != ReviewStatusComplete {
		t.Errorf("status = %q, want complete", completed.Status)
	}
	if completed.Verdict == nil || *completed.Verdict != ReviewVerdictFail {
		t.Errorf("verdict = %v, want fail", completed.Verdict)
	}
	if completed.FinishedAt == nil || !completed.FinishedAt.Equal(finished) {
		t.Errorf("finishedAt = %v, want %v", completed.FinishedAt, finished)
	}

	// Finishing again overwrites the verdict and time (a retried
	// review_finished resends the same values; a different one is a
	// client fault the server does not police in v1).
	again, err := p.FinishReview(ctx, review.ID, ReviewVerdictPass, finished.Add(time.Minute))
	if err != nil {
		t.Fatalf("FinishReview(again): %v", err)
	}
	if again.Verdict == nil || *again.Verdict != ReviewVerdictPass {
		t.Errorf("re-finished verdict = %v, want pass", again.Verdict)
	}

	if _, err := p.FinishReview(ctx, uuid.New(), verdict, finished); !errors.Is(err, ErrNotFound) {
		t.Errorf("FinishReview(unknown) = %v, want ErrNotFound", err)
	}
	if _, err := p.GetReview(ctx, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetReview(unknown) = %v, want ErrNotFound", err)
	}
}

func TestReviewCreateUnknownRun(t *testing.T) {
	p := openTestStore(t)
	_, err := p.CreateReview(context.Background(), ReviewCreate{
		RunID: uuid.New(), Name: "orphan", StartedAt: time.Now().UTC(),
	})
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("CreateReview(unknown run) = %v, want ErrNotFound", err)
	}
}

func TestReviewListOrders(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "review list run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	other, err := p.CreateRun(ctx, "other run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	base := time.Date(2026, 12, 11, 3, 0, 0, 0, time.UTC)
	for i, name := range []string{"early", "mid", "late"} {
		if _, err := p.CreateReview(ctx, ReviewCreate{
			RunID: run.ID, Name: name, StartedAt: base.Add(time.Duration(i) * time.Hour),
		}); err != nil {
			t.Fatalf("CreateReview(%s): %v", name, err)
		}
	}
	// A review on another run: the all-reviews listing is global, the run
	// listing is not.
	if _, err := p.CreateReview(ctx, ReviewCreate{
		RunID: other.ID, Name: "elsewhere", StartedAt: base.Add(30 * time.Minute),
	}); err != nil {
		t.Fatalf("CreateReview(elsewhere): %v", err)
	}

	all, err := p.ListAllReviews(ctx)
	if err != nil {
		t.Fatalf("ListAllReviews: %v", err)
	}
	if len(all) != 4 {
		t.Fatalf("ListAllReviews returned %d reviews, want 4", len(all))
	}
	// Newest first: late (5:00), mid (4:00), elsewhere (3:30), early (3:00).
	if all[0].Name != "late" || all[1].Name != "mid" || all[2].Name != "elsewhere" || all[3].Name != "early" {
		t.Errorf("order = [%s, %s, %s, %s], want newest first",
			all[0].Name, all[1].Name, all[2].Name, all[3].Name)
	}

	byRun, err := p.ListReviewsForRun(ctx, run.ID)
	if err != nil {
		t.Fatalf("ListReviewsForRun: %v", err)
	}
	if len(byRun) != 3 {
		t.Fatalf("ListReviewsForRun returned %d reviews, want 3", len(byRun))
	}
	// Newest first.
	if byRun[0].Name != "late" || byRun[2].Name != "early" {
		t.Errorf("run order = [%s ... %s], want newest first", byRun[0].Name, byRun[2].Name)
	}

	// An unknown run yields an empty list, not an error (the resolver
	// checks the run's existence to keep the loud-reference convention).
	empty, err := p.ListReviewsForRun(ctx, uuid.New())
	if err != nil || len(empty) != 0 {
		t.Errorf("ListReviewsForRun(unknown) = (%v, %v), want empty", empty, err)
	}
}

func TestReviewRecordCheckIdempotent(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "check idempotency run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	review, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "review", StartedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	recorded := time.Date(2026, 12, 11, 3, 5, 0, 123000000, time.UTC)
	in := ReviewCheckCreate{
		ReviewID:     review.ID,
		Verification: "structural",
		Check:        "thrust-in-range",
		Params:       []byte(`{"lo": 100, "hi": 900}`),
		Status:       CheckStatusFail,
		Severity:     CheckSeverityError,
		Message:      "thrust out of band",
		Details:      []byte(`{"peak": 950}`),
		RecordedAt:   recorded,
	}

	first, err := p.RecordCheckResult(ctx, in)
	if err != nil {
		t.Fatalf("RecordCheckResult(first): %v", err)
	}
	// The retried mutation: same natural key, same payload — the first
	// write wins and the row is not duplicated (D8).
	retry, err := p.RecordCheckResult(ctx, in)
	if err != nil {
		t.Fatalf("RecordCheckResult(retry): %v", err)
	}
	if retry.RecordedAt != first.RecordedAt || retry.Message != first.Message {
		t.Errorf("retry returned %+v, want the stored row %+v", retry, first)
	}
	checks, err := p.ListReviewChecks(ctx, review.ID)
	if err != nil {
		t.Fatalf("ListReviewChecks: %v", err)
	}
	if len(checks) != 1 {
		t.Fatalf("ListReviewChecks returned %d rows, want 1 (retry must not duplicate)", len(checks))
	}
	// jsonb normalizes key order on storage, so compare the payload
	// semantically rather than as text.
	var params map[string]any
	if err := json.Unmarshal(checks[0].Params, &params); err != nil {
		t.Fatalf("decoding stored params: %v", err)
	}
	if params["lo"] != float64(100) || params["hi"] != float64(900) {
		t.Errorf("params = %q, want the stored payload {lo: 100, hi: 900}", checks[0].Params)
	}

	// Semantically identical params with different key order are the same
	// payload — jsonb equality is semantic, so the key still collides.
	reordered := in
	reordered.Params = []byte(`{"hi": 900, "lo": 100}`)
	if _, err := p.RecordCheckResult(ctx, reordered); err != nil {
		t.Fatalf("RecordCheckResult(reordered): %v", err)
	}
	checks, err = p.ListReviewChecks(ctx, review.ID)
	if err != nil {
		t.Fatalf("ListReviewChecks: %v", err)
	}
	if len(checks) != 1 {
		t.Errorf("ListReviewChecks returned %d rows after a reordered-params retry, want 1", len(checks))
	}

	// A different recorded time is a different row: the key includes it.
	later := in
	later.RecordedAt = recorded.Add(time.Second)
	if _, err := p.RecordCheckResult(ctx, later); err != nil {
		t.Fatalf("RecordCheckResult(later): %v", err)
	}
	checks, err = p.ListReviewChecks(ctx, review.ID)
	if err != nil {
		t.Fatalf("ListReviewChecks: %v", err)
	}
	if len(checks) != 2 {
		t.Errorf("ListReviewChecks returned %d rows, want 2 (a new timestamp is a new row)", len(checks))
	}
	// Ordered by recorded time.
	if !checks[0].RecordedAt.Before(checks[1].RecordedAt) {
		t.Errorf("checks not ordered by recorded time: %v then %v", checks[0].RecordedAt, checks[1].RecordedAt)
	}

	// Defaults: no params stores "{}", no severity stores error, no
	// recorded time stamps the server's clock.
	bare, err := p.RecordCheckResult(ctx, ReviewCheckCreate{
		ReviewID: review.ID, Verification: "structural", Check: "bare",
		Status: CheckStatusPass, Message: "bare",
	})
	if err != nil {
		t.Fatalf("RecordCheckResult(bare): %v", err)
	}
	if string(bare.Params) != "{}" {
		t.Errorf("bare params = %q, want {}", bare.Params)
	}
	if bare.Severity != CheckSeverityError {
		t.Errorf("bare severity = %q, want error (pyreviewer's default)", bare.Severity)
	}
	if bare.Details != nil {
		t.Errorf("bare details = %q, want nil", bare.Details)
	}
	if bare.RecordedAt.IsZero() {
		t.Errorf("bare recordedAt is zero, want the server's clock")
	}

	// An unknown review is ErrNotFound, and its checks list is empty.
	if _, err := p.RecordCheckResult(ctx, ReviewCheckCreate{
		ReviewID: uuid.New(), Verification: "v", Check: "c",
		Status: CheckStatusPass, Message: "m",
	}); !errors.Is(err, ErrNotFound) {
		t.Errorf("RecordCheckResult(unknown review) = %v, want ErrNotFound", err)
	}
	empty, err := p.ListReviewChecks(ctx, uuid.New())
	if err != nil || len(empty) != 0 {
		t.Errorf("ListReviewChecks(unknown) = (%v, %v), want empty", empty, err)
	}
}

func TestReviewCheckOrderingGroupsVerifications(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "check order run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	review, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "review", StartedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	base := time.Date(2026, 12, 11, 3, 0, 0, 0, time.UTC)
	// Inserted out of read order on purpose: the ORDER BY (recorded time,
	// then verification, then check name) is the derivation's contract,
	// not the insert order.
	rows := []ReviewCheckCreate{
		{ReviewID: review.ID, Verification: "second", Check: "b", Status: CheckStatusPass, Message: "b", RecordedAt: base},
		{ReviewID: review.ID, Verification: "first", Check: "a2", Status: CheckStatusPass, Message: "a2", RecordedAt: base.Add(time.Minute)},
		{ReviewID: review.ID, Verification: "first", Check: "a1", Status: CheckStatusPass, Message: "a1", RecordedAt: base.Add(time.Minute)},
		{ReviewID: review.ID, Verification: "second", Check: "a", Status: CheckStatusPass, Message: "a", RecordedAt: base.Add(2 * time.Minute)},
	}
	for _, row := range rows {
		if _, err := p.RecordCheckResult(ctx, row); err != nil {
			t.Fatalf("RecordCheckResult(%s/%s): %v", row.Verification, row.Check, err)
		}
	}
	checks, err := p.ListReviewChecks(ctx, review.ID)
	if err != nil {
		t.Fatalf("ListReviewChecks: %v", err)
	}
	want := []string{"second/b", "first/a1", "first/a2", "second/a"}
	got := make([]string, 0, len(checks))
	for _, c := range checks {
		got = append(got, c.Verification+"/"+c.Check)
	}
	if len(got) != len(want) {
		t.Fatalf("checks = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("checks[%d] = %s, want %s (full ordering at each step)", i, got[i], want[i])
		}
	}
}

func TestReviewCascadeOnRunDelete(t *testing.T) {
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "cascade run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	review, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "review", StartedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	if _, err := p.RecordCheckResult(ctx, ReviewCheckCreate{
		ReviewID: review.ID, Verification: "v", Check: "c",
		Status: CheckStatusPass, Message: "m", RecordedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatalf("RecordCheckResult: %v", err)
	}
	if err := p.DeleteRun(ctx, run.ID); err != nil {
		t.Fatalf("DeleteRun: %v", err)
	}
	if _, err := p.GetReview(ctx, review.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetReview after run delete = %v, want ErrNotFound (cascade)", err)
	}
	checks, err := p.ListReviewChecks(ctx, review.ID)
	if err != nil || len(checks) != 0 {
		t.Errorf("ListReviewChecks after cascade = (%v, %v), want empty", checks, err)
	}
}

func TestReviewDeleteCascadesAndStampsAuthor(t *testing.T) {
	// reviews design A5: the creator rides the row, and deleting a review
	// takes its check rows — and with them their offenses — with it.
	p := openTestStore(t)
	ctx := context.Background()
	run, err := p.CreateRun(ctx, "review delete run", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	base := time.Date(2026, 12, 12, 3, 0, 0, 0, time.UTC)
	author := "subject-delete-test"
	// The authorship column's FK needs the user row: production stamps a
	// signed-in subject (the wall's guarantee); the test seeds the row.
	if err := p.UpsertAuthUser(ctx, author, author+"@example.com", "Delete Test"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	created, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "doomed", StartedAt: base, CreatedBy: &author,
	})
	if err != nil {
		t.Fatalf("CreateReview: %v", err)
	}
	got, err := p.GetReview(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetReview: %v", err)
	}
	if got.CreatedBy == nil || *got.CreatedBy != author {
		t.Errorf("createdBy = %v, want the stamped author", got.CreatedBy)
	}

	if _, err := p.RecordCheckResult(ctx, ReviewCheckCreate{
		ReviewID: created.ID, Verification: "structural", Check: "thrust",
		Status: CheckStatusPass, Message: "m", RecordedAt: base,
	}); err != nil {
		t.Fatalf("RecordCheckResult: %v", err)
	}
	if err := p.DeleteReview(ctx, created.ID); err != nil {
		t.Fatalf("DeleteReview: %v", err)
	}
	if _, err := p.GetReview(ctx, created.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetReview after delete = %v, want ErrNotFound", err)
	}
	checks, err := p.ListReviewChecks(ctx, created.ID)
	if err != nil || len(checks) != 0 {
		t.Errorf("ListReviewChecks after delete = (%v, %v), want empty (cascade)", checks, err)
	}

	// A review created without an author reads back nil — the NULL-backfill
	// shape pre-authorship reviews carry.
	plain, err := p.CreateReview(ctx, ReviewCreate{
		RunID: run.ID, Name: "plain", StartedAt: base,
	})
	if err != nil {
		t.Fatalf("CreateReview(plain): %v", err)
	}
	if plain.CreatedBy != nil {
		t.Errorf("createdBy = %v, want nil without an author", plain.CreatedBy)
	}

	if err := p.DeleteReview(ctx, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Errorf("DeleteReview(unknown) = %v, want ErrNotFound", err)
	}
}
