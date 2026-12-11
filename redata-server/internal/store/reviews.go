package store

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// reviewColumns is the shared projection for review reads; the order
// matches scanReview.
const reviewColumns = `id, run_id, name, status, verdict, started_at,
	finished_at, metadata, schema_version, created_by`

// reviewCheckColumns is the shared projection for check reads; the order
// matches scanReviewCheck. `check` is a reserved word: quoted everywhere.
const reviewCheckColumns = `review_id, verification, "check", params, status,
	severity, message, details, recorded_at, offenses, offenses_truncated`

func scanReview(scan func(dest ...any) error) (Review, error) {
	var rv Review
	if err := scan(&rv.ID, &rv.RunID, &rv.Name, &rv.Status, &rv.Verdict,
		&rv.StartedAt, &rv.FinishedAt, &rv.Metadata, &rv.SchemaVersion,
		&rv.CreatedBy); err != nil {
		return Review{}, mapErr(err)
	}
	return rv, nil
}

func scanReviewCheck(scan func(dest ...any) error) (ReviewCheck, error) {
	var c ReviewCheck
	if err := scan(&c.ReviewID, &c.Verification, &c.Check, &c.Params,
		&c.Status, &c.Severity, &c.Message, &c.Details, &c.RecordedAt,
		&c.Offenses, &c.OffensesTruncated); err != nil {
		return ReviewCheck{}, mapErr(err)
	}
	return c, nil
}

// defaultIfNil applies a column's NOT NULL default when the input carries
// no value — the store owns the column contract so every caller gets the
// same stored form.
func defaultIfNil(payload []byte, fallback string) []byte {
	if payload == nil {
		return []byte(fallback)
	}
	return payload
}

// CreateReview inserts a review in status running. ErrNotFound if the run
// does not exist (foreign key); the resolver relies on that mapping for
// its "run not found" message.
func (p *Postgres) CreateReview(ctx context.Context, in ReviewCreate) (Review, error) {
	schemaVersion := in.SchemaVersion
	if schemaVersion == 0 {
		// pyreviewer's SCHEMA_VERSION starts at 1 (reviews design D9).
		schemaVersion = 1
	}
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_reviews
		 (run_id, name, started_at, metadata, schema_version, created_by)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 RETURNING `+reviewColumns,
		in.RunID, in.Name, in.StartedAt,
		defaultIfNil(in.Metadata, "{}"), schemaVersion, in.CreatedBy)
	return scanReview(row.Scan)
}

// GetReview returns one review; ErrNotFound if missing.
func (p *Postgres) GetReview(ctx context.Context, id uuid.UUID) (Review, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+reviewColumns+`
		 FROM redata_reviews
		 WHERE id = $1`, id)
	return scanReview(row.Scan)
}

// ListAllReviews returns every review, newest first (the board's column 1
// lists them all — reviews design amendment A4; the Run info section
// filters by run through ListReviewsForRun).
func (p *Postgres) ListAllReviews(ctx context.Context) ([]Review, error) {
	return p.listReviews(ctx, `ORDER BY started_at DESC`)
}

// ListReviewsForRun returns a run's reviews newest first; an unknown run
// yields an empty list.
func (p *Postgres) ListReviewsForRun(ctx context.Context, runID uuid.UUID) ([]Review, error) {
	return p.listReviews(ctx, `WHERE run_id = $1 ORDER BY started_at DESC`, runID)
}

func (p *Postgres) listReviews(ctx context.Context, where string, args ...any) ([]Review, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+reviewColumns+` FROM redata_reviews `+where, args...)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var reviews []Review
	for rows.Next() {
		rv, err := scanReview(rows.Scan)
		if err != nil {
			return nil, err
		}
		reviews = append(reviews, rv)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return reviews, nil
}

// FinishReview completes a review with its verdict and stamps the finish
// time. An already-complete review takes the new verdict and time (a
// retried review_finished event resends the same values). ErrNotFound if
// missing.
func (p *Postgres) FinishReview(ctx context.Context, id uuid.UUID, verdict ReviewVerdict, finishedAt time.Time) (Review, error) {
	row := p.pool.QueryRow(ctx,
		`UPDATE redata_reviews
		 SET status = 'complete',
		     verdict = $2,
		     finished_at = $3
		 WHERE id = $1
		 RETURNING `+reviewColumns,
		id, verdict, finishedAt)
	return scanReview(row.Scan)
}

// DeleteReview removes a review permanently (reviews design A5). The
// check rows — and with them their offenses — cascade with it (the
// foreign key's ON DELETE CASCADE): a review without its checks is not a
// review. ErrNotFound if missing.
func (p *Postgres) DeleteReview(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM redata_reviews WHERE id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// RecordCheckResult upserts a check result on the natural key (reviews
// design D8): the insert conflicts on (review_id, verification, check,
// params, recorded_at) and the first write wins — a conflict returns the
// stored row unchanged, so a retried mutation cannot duplicate the row.
// The sink adapter streams over a network and pyreviewer's runner is
// thread-safe but the wire is not; this is where that asymmetry lands.
// ErrNotFound if the review does not exist (foreign key).
func (p *Postgres) RecordCheckResult(ctx context.Context, in ReviewCheckCreate) (ReviewCheck, error) {
	severity := in.Severity
	if severity == "" {
		// pyreviewer's default severity (Check.__init__).
		severity = CheckSeverityError
	}
	recordedAt := in.RecordedAt
	if recordedAt.IsZero() {
		recordedAt = time.Now().UTC()
	}
	params := defaultIfNil(in.Params, "{}")
	// The insert and the read are separate statements so a foreign-key
	// violation surfaces as ErrNotFound immediately — a conflict is not an
	// error, and the read-back returns whichever row the key holds (the
	// one just inserted, or the first write that won a concurrent retry).
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_review_checks
		 (review_id, verification, "check", params, status, severity, message, details, recorded_at, offenses, offenses_truncated)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		 ON CONFLICT (review_id, verification, "check", params, recorded_at)
		 DO NOTHING`,
		in.ReviewID, in.Verification, in.Check, params, in.Status,
		severity, in.Message, in.Details, recordedAt, in.Offenses,
		in.OffensesTruncated); err != nil {
		return ReviewCheck{}, mapErr(err)
	}
	row := p.pool.QueryRow(ctx,
		`SELECT `+reviewCheckColumns+`
		 FROM redata_review_checks
		 WHERE review_id = $1 AND verification = $2 AND "check" = $3
		   AND params = $4 AND recorded_at = $5`,
		in.ReviewID, in.Verification, in.Check, params, recordedAt)
	return scanReviewCheck(row.Scan)
}

// ListReviewChecks returns a review's check results ordered by recorded
// time, then verification, then check name — the order the board renders
// in and the verification derivation groups on. An unknown review yields
// an empty list.
func (p *Postgres) ListReviewChecks(ctx context.Context, reviewID uuid.UUID) ([]ReviewCheck, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+reviewCheckColumns+`
		 FROM redata_review_checks
		 WHERE review_id = $1
		 ORDER BY recorded_at, verification, "check"`, reviewID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var checks []ReviewCheck
	for rows.Next() {
		c, err := scanReviewCheck(rows.Scan)
		if err != nil {
			return nil, err
		}
		checks = append(checks, c)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return checks, nil
}
