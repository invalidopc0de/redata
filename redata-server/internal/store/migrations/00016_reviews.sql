-- +goose Up
-- Reviews (reviews design D1/D2): a review session against a run and its
-- recorded check results. The wire vocabulary is pyreviewer's (status
-- pass/fail/error/skip, severity error/warning, verdict
-- pass/fail/incomplete); reData owns the server side. There is NO
-- verifications table: a verification exists the moment its first check
-- row lands, ordered by first-recorded (D2) — a table would promise
-- lifecycle events the upstream stream does not emit.
--
-- The review's status is the client's lifecycle: running from
-- createReview until finishReview (pyreviewer's PENDING state never
-- crosses the wire — review_started fires as the review begins running).
-- The verdict is null until the review finishes. schema_version rides
-- per review (D9): stored and reported, never rejected — pyreviewer's
-- SCHEMA_VERSION starts at 1 and evolves additively. Producer identity
-- (pyreviewer's own review_id) lives in metadata under "producer_id"
-- (D10): one identity, one lookup path, no external-id column.
--
-- Check rows carry no surrogate id: their identity IS the natural key
-- (review, verification, check, params, recorded_at — D8). A retried
-- mutation resends the same event and cannot duplicate the row. params
-- is NOT NULL DEFAULT '{}' so the unique key covers it — a NULL params
-- would defeat the constraint (NULLs are distinct), and "no params"
-- reads as the empty object, which is what pyreviewer's CheckResult
-- carries anyway. `check` is a reserved word: quoted everywhere.
--
-- Run delete cascades: a review without its run anchors to nothing.

-- +goose StatementBegin
CREATE TABLE redata_reviews (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id         uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name           text NOT NULL CHECK (name <> ''),
    status         text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'complete')),
    verdict        text CHECK (verdict IN ('pass', 'fail', 'incomplete')),
    started_at     timestamptz NOT NULL DEFAULT now(),
    finished_at    timestamptz,
    metadata       jsonb NOT NULL DEFAULT '{}',
    schema_version integer NOT NULL DEFAULT 1
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_reviews_run_started_idx
    ON redata_reviews (run_id, started_at);
-- +goose StatementEnd

-- The board polls for running reviews (reviews design D4): the partial
-- index keeps that read trivial while the table grows.
-- +goose StatementBegin
CREATE INDEX redata_reviews_running_idx
    ON redata_reviews (started_at)
    WHERE status = 'running';
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE redata_review_checks (
    review_id    uuid NOT NULL REFERENCES redata_reviews(id) ON DELETE CASCADE,
    verification text NOT NULL CHECK (verification <> ''),
    "check"      text NOT NULL CHECK ("check" <> ''),
    params       jsonb NOT NULL DEFAULT '{}',
    status       text NOT NULL CHECK (status IN ('pass', 'fail', 'error', 'skip')),
    severity     text NOT NULL DEFAULT 'error' CHECK (severity IN ('error', 'warning')),
    message      text NOT NULL DEFAULT '',
    details      jsonb,
    recorded_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT redata_review_checks_natural_key
        UNIQUE (review_id, verification, "check", params, recorded_at)
);
-- +goose StatementEnd

-- The board lists a review's checks ordered by recorded time; the unique
-- key's leading column (review_id) serves the WHERE, this index serves
-- the order.
-- +goose StatementBegin
CREATE INDEX redata_review_checks_review_recorded_idx
    ON redata_review_checks (review_id, recorded_at);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_review_checks;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_reviews;
-- +goose StatementEnd
