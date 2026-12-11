-- +goose Up
-- Offense anchors on check results (reviews amendment A2): a check may
-- carry an ordered list of offending {channel, from, to} anchors — the
-- "let me go look at it" story from the board to Explore. Optional
-- everywhere: a check without offenses renders exactly as today. The
-- record-time cap (A2 addendum) keeps the list bounded: at most 1000
-- anchors per check result, with the overflow count recorded beside it
-- (offenses_truncated) and surfaced — truncating keeps the verdict while
-- refusing the whole result would lose evidence, and silently dropping
-- would lose honesty.
--
-- Times ride the row in the shared microsecond RFC3339 layout (the
-- catalog bounds' shape, store.TsBoundLayout): the resolver validates
-- the wire's RFC3339 and stores the normalized form, so one parser
-- reads every stamp.

-- +goose StatementBegin
ALTER TABLE redata_review_checks
    ADD COLUMN offenses jsonb
        CHECK (offenses IS NULL OR jsonb_typeof(offenses) = 'array'),
    ADD COLUMN offenses_truncated integer NOT NULL DEFAULT 0
        CHECK (offenses_truncated >= 0);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_review_checks
    DROP COLUMN offenses,
    DROP COLUMN offenses_truncated;
-- +goose StatementEnd
