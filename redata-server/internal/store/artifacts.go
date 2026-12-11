package store

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// Artifact is one raw file kept with a run (artifacts design D1): the
// metadata row; the bytes live in the object store under StorageKey.
// UploadedBy is the uploader's IdP subject — the delete gate compares it
// (the author-or-admin idiom the annotations amendment set), and the UI
// resolves it to a name through the users query.
type Artifact struct {
	ID          uuid.UUID
	RunID       uuid.UUID
	Name        string
	SizeBytes   int64
	SHA256      string
	ContentType *string
	UploadedBy  string
	UploadedAt  time.Time
	StorageKey  string
}

// ArtifactCreate is the input for CreateArtifact. The id is the caller's
// (the upload handler mints it before staging the bytes, so the storage
// key and the row agree); ContentType nil stores as NULL (the download
// then serves application/octet-stream).
type ArtifactCreate struct {
	ID          uuid.UUID
	RunID       uuid.UUID
	Name        string
	SizeBytes   int64
	SHA256      string
	ContentType *string
	UploadedBy  string
	StorageKey  string
}

// artifactColumns is the shared projection for artifact reads; the order
// matches scanArtifact.
const artifactColumns = `id, run_id, name, size_bytes, sha256, content_type,
	uploaded_by, uploaded_at, storage_key`

func scanArtifact(scan func(dest ...any) error) (Artifact, error) {
	var a Artifact
	if err := scan(&a.ID, &a.RunID, &a.Name, &a.SizeBytes, &a.SHA256,
		&a.ContentType, &a.UploadedBy, &a.UploadedAt, &a.StorageKey); err != nil {
		return Artifact{}, mapErr(err)
	}
	return a, nil
}

// CreateArtifact inserts the metadata row for bytes already in the object
// store. ErrNotFound if the run does not exist (foreign key); the upload
// handler relies on that mapping for its "run not found" message.
func (p *Postgres) CreateArtifact(ctx context.Context, in ArtifactCreate) (Artifact, error) {
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_artifacts
		 (id, run_id, name, size_bytes, sha256, content_type, uploaded_by, storage_key)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 RETURNING `+artifactColumns,
		in.ID, in.RunID, in.Name, in.SizeBytes, in.SHA256, in.ContentType,
		in.UploadedBy, in.StorageKey)
	return scanArtifact(row.Scan)
}

// GetArtifact returns one artifact. ErrNotFound if missing.
func (p *Postgres) GetArtifact(ctx context.Context, id uuid.UUID) (Artifact, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+artifactColumns+` FROM redata_artifacts WHERE id = $1`, id)
	return scanArtifact(row.Scan)
}

// ListArtifactsForRun returns a run's artifacts, newest upload first (the
// section's row order). An unknown run yields an empty list, not an error
// (the resolver checks the run's existence to keep the loud-reference
// convention).
func (p *Postgres) ListArtifactsForRun(ctx context.Context, runID uuid.UUID) ([]Artifact, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+artifactColumns+` FROM redata_artifacts
		 WHERE run_id = $1 ORDER BY uploaded_at DESC`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []Artifact
	for rows.Next() {
		a, err := scanArtifact(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// DeleteArtifact removes the metadata row; ErrNotFound if missing. The
// handler removes the object-store bytes first (a row without bytes is a
// broken download for everyone; orphaned bytes are merely wasted
// storage), so by this call the bytes are already gone.
func (p *Postgres) DeleteArtifact(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM redata_artifacts WHERE id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}
