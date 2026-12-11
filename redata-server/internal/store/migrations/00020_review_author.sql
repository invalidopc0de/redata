-- +goose Up
-- Authorship for the review-deletion amendment (reviews design A5; the
-- authorship-axis idiom the annotations amendment set): deleteReview is
-- gated creator-or-admin, so the creator lives on the row. Reviews
-- created before this migration carry NULL — no author exists for them,
-- and only admins delete those (the safe reading of a missing author).
-- ON DELETE SET NULL: deleting a user must not take their reviews with
-- them — the reviews are run data; authorship is metadata about who may
-- delete them.
ALTER TABLE redata_reviews
    ADD COLUMN created_by text REFERENCES redata_auth_users(subject) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE redata_reviews DROP COLUMN created_by;
