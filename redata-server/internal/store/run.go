package store

import (
	"context"

	"github.com/google/uuid"
)

// runSelect is the shared projection for run reads: the run row plus its
// (nullable) system via LEFT JOIN.
const runSelect = `
	SELECT r.run_id, r.name, r.created_at, r.updated_at, s.system_id, s.name
	FROM redata_runs r
	LEFT JOIN redata_systems s ON s.system_id = r.system_id`

// scanRunRow scans one row of runSelect. NULL system columns leave
// Run.System nil.
func scanRunRow(scan func(dest ...any) error) (Run, error) {
	var (
		run     Run
		sysID   *uuid.UUID
		sysName *string
	)
	if err := scan(&run.ID, &run.Name, &run.CreatedAt, &run.UpdatedAt, &sysID, &sysName); err != nil {
		return Run{}, mapErr(err)
	}
	if sysID != nil {
		name := ""
		if sysName != nil {
			name = *sysName
		}
		run.System = &System{ID: *sysID, Name: name}
	}
	return run, nil
}

// CreateRun inserts a run with an optional system. ErrNotFound if the system
// does not exist (foreign key).
func (p *Postgres) CreateRun(ctx context.Context, name string, systemID *uuid.UUID) (Run, error) {
	var run Run
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_runs (name, system_id)
		 VALUES ($1, $2)
		 RETURNING run_id, name, created_at, updated_at`,
		name, systemID).
		Scan(&run.ID, &run.Name, &run.CreatedAt, &run.UpdatedAt)
	if err != nil {
		return Run{}, mapErr(err)
	}
	if systemID != nil {
		sys, err := p.loadSystem(ctx, *systemID)
		if err != nil {
			return Run{}, err
		}
		run.System = &sys
	}
	return run, nil
}

// UpdateRun renames a run and bumps UpdatedAt. ErrNotFound if missing.
func (p *Postgres) UpdateRun(ctx context.Context, id uuid.UUID, name string) (Run, error) {
	var (
		run   Run
		sysID *uuid.UUID
	)
	err := p.pool.QueryRow(ctx,
		`UPDATE redata_runs
		 SET name = $2, updated_at = now()
		 WHERE run_id = $1
		 RETURNING run_id, name, system_id, created_at, updated_at`,
		id, name).
		Scan(&run.ID, &run.Name, &sysID, &run.CreatedAt, &run.UpdatedAt)
	if err != nil {
		return Run{}, mapErr(err)
	}
	if sysID != nil {
		sys, err := p.loadSystem(ctx, *sysID)
		if err != nil {
			return Run{}, err
		}
		run.System = &sys
	}
	return run, nil
}

// DeleteRun removes a run; its properties go with it (ON DELETE CASCADE).
// ErrNotFound if missing.
func (p *Postgres) DeleteRun(ctx context.Context, id uuid.UUID) error {
	tag, err := p.pool.Exec(ctx, `DELETE FROM redata_runs WHERE run_id = $1`, id)
	if err != nil {
		return mapErr(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// GetRun returns one fully loaded run (system + properties). ErrNotFound if
// missing.
func (p *Postgres) GetRun(ctx context.Context, id uuid.UUID) (Run, error) {
	row := p.pool.QueryRow(ctx, runSelect+` WHERE r.run_id = $1`, id)
	run, err := scanRunRow(row.Scan)
	if err != nil {
		return Run{}, err
	}
	// attachProperties mutates the slice elements, so the run must be
	// read back out of the slice — returning `run` directly would drop
	// the attached properties (the slice holds a copy).
	runs := []Run{run}
	if err := p.attachProperties(ctx, runs); err != nil {
		return Run{}, err
	}
	return runs[0], nil
}

// ListRuns returns runs newest first (created_at DESC, then run_id DESC for
// a deterministic tiebreak), fully loaded. limit and offset are assumed to
// be clamped by the caller.
func (p *Postgres) ListRuns(ctx context.Context, limit, offset int) ([]Run, error) {
	rows, err := p.pool.Query(ctx,
		runSelect+` ORDER BY r.created_at DESC, r.run_id DESC LIMIT $1 OFFSET $2`,
		limit, offset)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var runs []Run
	for rows.Next() {
		run, err := scanRunRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	if err := p.attachProperties(ctx, runs); err != nil {
		return nil, err
	}
	return runs, nil
}

// attachProperties batch-loads properties for the given runs in one query
// and attaches them, keeping list endpoints free of N+1 queries.
func (p *Postgres) attachProperties(ctx context.Context, runs []Run) error {
	if len(runs) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, len(runs))
	for i := range runs {
		ids[i] = runs[i].ID
	}

	rows, err := p.pool.Query(ctx,
		`SELECT property_id, run_id, name, value
		 FROM redata_run_properties
		 WHERE run_id = ANY($1)
		 ORDER BY run_id, name`, ids)
	if err != nil {
		return mapErr(err)
	}
	defer rows.Close()

	byRun := make(map[uuid.UUID][]RunProperty)
	for rows.Next() {
		var pr RunProperty
		if err := rows.Scan(&pr.ID, &pr.RunID, &pr.Name, &pr.Value); err != nil {
			return mapErr(err)
		}
		byRun[pr.RunID] = append(byRun[pr.RunID], pr)
	}
	if err := rows.Err(); err != nil {
		return mapErr(err)
	}
	for i := range runs {
		runs[i].Properties = byRun[runs[i].ID]
	}
	return nil
}
