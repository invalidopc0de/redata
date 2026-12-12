package store

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
)

// annotationColumns is the shared projection for tag reads; the order
// matches scanAnnotation.
const annotationColumns = `id, run_id, channel_id, t_start, t_end, name, metadata,
	created_by, created_at, updated_at`

// annotationKVWire is one metadata pair in the JSONB array: the design's
// {k, v} shape (annotations D1) — short keys because the array is the
// column's storage form, not a wire contract.
type annotationKVWire struct {
	K string `json:"k"`
	V string `json:"v"`
}

func scanAnnotation(scan func(dest ...any) error) (Annotation, error) {
	var (
		a        Annotation
		metadata []byte
	)
	if err := scan(&a.ID, &a.RunID, &a.ChannelID, &a.TStart, &a.TEnd,
		&a.Name, &metadata, &a.CreatedBy, &a.CreatedAt, &a.UpdatedAt); err != nil {
		return Annotation{}, mapErr(err)
	}
	kvs, err := unmarshalAnnotationMetadata(metadata)
	if err != nil {
		return Annotation{}, err
	}
	a.Metadata = kvs
	return a, nil
}

func unmarshalAnnotationMetadata(payload []byte) ([]AnnotationKeyValue, error) {
	var wire []annotationKVWire
	if err := json.Unmarshal(payload, &wire); err != nil {
		return nil, fmt.Errorf("decoding annotation metadata: %w", err)
	}
	kvs := make([]AnnotationKeyValue, 0, len(wire))
	for _, w := range wire {
		kvs = append(kvs, AnnotationKeyValue{Key: w.K, Value: w.V})
	}
	return kvs, nil
}

func marshalAnnotationMetadata(kvs []AnnotationKeyValue) ([]byte, error) {
	wire := make([]annotationKVWire, 0, len(kvs))
	for _, kv := range kvs {
		wire = append(wire, annotationKVWire{K: kv.Key, V: kv.Value})
	}
	payload, err := json.Marshal(wire)
	if err != nil {
		return nil, fmt.Errorf("encoding annotation metadata: %w", err)
	}
	return payload, nil
}

// CreateAnnotation inserts a tag. The metadata array preserves the input
// order (the column's JSONB array contract). ErrNotFound if the run — or
// the referenced channel — does not exist (foreign keys); the resolver
// checks both beforehand for the verbatim rejection reason, so a
// not-found here means a concurrent delete raced the check.
func (p *Postgres) CreateAnnotation(ctx context.Context, in AnnotationCreate) (Annotation, error) {
	metadata, err := marshalAnnotationMetadata(in.Metadata)
	if err != nil {
		return Annotation{}, err
	}
	row := p.pool.QueryRow(ctx,
		`INSERT INTO redata_annotations
		 (run_id, channel_id, t_start, t_end, name, metadata, created_by)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)
		 RETURNING `+annotationColumns,
		in.RunID, in.ChannelID, in.TStart, in.TEnd, in.Name, metadata, in.CreatedBy)
	return scanAnnotation(row.Scan)
}

// GetAnnotation returns one tag; ErrNotFound if missing.
func (p *Postgres) GetAnnotation(ctx context.Context, id uuid.UUID) (Annotation, error) {
	row := p.pool.QueryRow(ctx,
		`SELECT `+annotationColumns+`
		 FROM redata_annotations
		 WHERE id = $1`, id)
	return scanAnnotation(row.Scan)
}

// UpdateAnnotation changes a tag's name and/or metadata (nil fields keep
// their current values) and stamps UpdatedAt. ErrNotFound if missing.
func (p *Postgres) UpdateAnnotation(ctx context.Context, id uuid.UUID, up AnnotationUpdate) (Annotation, error) {
	// The COALESCE keeps the current value where the update carries none;
	// the metadata parameter stays NULL-able so "no metadata change" is
	// distinguishable from "set to the empty list" (an empty array is a
	// value; NULL is the absence of one).
	var metadataParam []byte
	if up.Metadata != nil {
		metadata, err := marshalAnnotationMetadata(*up.Metadata)
		if err != nil {
			return Annotation{}, err
		}
		metadataParam = metadata
	}
	row := p.pool.QueryRow(ctx,
		`UPDATE redata_annotations
		 SET name = COALESCE($2, name),
		     metadata = COALESCE($3, metadata),
		     updated_at = now()
		 WHERE id = $1
		 RETURNING `+annotationColumns,
		id, up.Name, metadataParam)
	return scanAnnotation(row.Scan)
}

// DeleteAnnotation removes a tag. ErrNotFound if missing.
func (p *Postgres) DeleteAnnotation(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM redata_annotations WHERE id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ListAnnotations returns a run's tags ordered by start, then name (the
// annotations query's contract). An unknown run yields an empty list.
func (p *Postgres) ListAnnotations(ctx context.Context, runID uuid.UUID) ([]Annotation, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT `+annotationColumns+`
		 FROM redata_annotations
		 WHERE run_id = $1
		 ORDER BY t_start, name`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var annotations []Annotation
	for rows.Next() {
		a, err := scanAnnotation(rows.Scan)
		if err != nil {
			return nil, err
		}
		annotations = append(annotations, a)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return annotations, nil
}
