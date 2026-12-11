package store

import (
	"context"

	"github.com/google/uuid"
)

// CreateSystem inserts a new system. Returns ErrAlreadyExists if the name is
// taken (unique constraint).
func (p *Postgres) CreateSystem(ctx context.Context, name string) (System, error) {
	var s System
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_systems (name) VALUES ($1) RETURNING system_id, name`,
		name).Scan(&s.ID, &s.Name)
	if err != nil {
		return System{}, mapErr(err)
	}
	return s, nil
}

// ListSystems returns all systems ordered by name.
func (p *Postgres) ListSystems(ctx context.Context) ([]System, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT system_id, name, group_id FROM redata_systems ORDER BY name`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var systems []System
	for rows.Next() {
		var s System
		if err := rows.Scan(&s.ID, &s.Name, &s.GroupID); err != nil {
			return nil, mapErr(err)
		}
		systems = append(systems, s)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return systems, nil
}

// loadSystem fetches one system by id. ErrNotFound if missing.
func (p *Postgres) loadSystem(ctx context.Context, id uuid.UUID) (System, error) {
	var s System
	err := p.pool.QueryRow(ctx,
		`SELECT system_id, name, group_id FROM redata_systems WHERE system_id = $1`,
		id).Scan(&s.ID, &s.Name, &s.GroupID)
	if err != nil {
		return System{}, mapErr(err)
	}
	return s, nil
}

// GetSystem returns one system; ErrNotFound if missing.
func (p *Postgres) GetSystem(ctx context.Context, id uuid.UUID) (System, error) {
	return p.loadSystem(ctx, id)
}
