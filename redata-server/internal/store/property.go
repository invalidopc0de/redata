package store

import (
	"context"

	"github.com/google/uuid"
)

// SetProperty upserts a property: setting the same (runID, name) key twice
// updates the value in place instead of failing on the unique constraint.
// ErrNotFound if the run does not exist (foreign key).
func (p *Postgres) SetProperty(ctx context.Context, runID uuid.UUID, name, value string) (RunProperty, error) {
	var pr RunProperty
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_run_properties (run_id, name, value)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (run_id, name) DO UPDATE SET value = EXCLUDED.value
		 RETURNING property_id, run_id, name, value`,
		runID, name, value).
		Scan(&pr.ID, &pr.RunID, &pr.Name, &pr.Value)
	if err != nil {
		return RunProperty{}, mapErr(err)
	}
	return pr, nil
}

// UpdateProperty changes a property's value. ErrNotFound if missing.
func (p *Postgres) UpdateProperty(ctx context.Context, id uuid.UUID, value string) (RunProperty, error) {
	var pr RunProperty
	err := p.pool.QueryRow(ctx,
		`UPDATE redata_run_properties
		 SET value = $2
		 WHERE property_id = $1
		 RETURNING property_id, run_id, name, value`,
		id, value).
		Scan(&pr.ID, &pr.RunID, &pr.Name, &pr.Value)
	if err != nil {
		return RunProperty{}, mapErr(err)
	}
	return pr, nil
}

// DeleteProperty removes a property. ErrNotFound if missing.
func (p *Postgres) DeleteProperty(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx,
		`DELETE FROM redata_run_properties WHERE property_id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// GetProperty returns one property; ErrNotFound if missing.
func (p *Postgres) GetProperty(ctx context.Context, id uuid.UUID) (RunProperty, error) {
	var pr RunProperty
	err := p.pool.QueryRow(ctx,
		`SELECT property_id, run_id, name, value FROM redata_run_properties WHERE property_id = $1`,
		id).Scan(&pr.ID, &pr.RunID, &pr.Name, &pr.Value)
	if err != nil {
		return RunProperty{}, mapErr(err)
	}
	return pr, nil
}

// ListProperties returns a run's properties ordered by name. An unknown run
// yields an empty list, not an error.
func (p *Postgres) ListProperties(ctx context.Context, runID uuid.UUID) ([]RunProperty, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT property_id, run_id, name, value
		 FROM redata_run_properties
		 WHERE run_id = $1
		 ORDER BY name`, runID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var props []RunProperty
	for rows.Next() {
		var pr RunProperty
		if err := rows.Scan(&pr.ID, &pr.RunID, &pr.Name, &pr.Value); err != nil {
			return nil, mapErr(err)
		}
		props = append(props, pr)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return props, nil
}
