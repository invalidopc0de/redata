package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

// GetAuthState returns the subject's state bundle (auth design: "Per-user
// state"). A missing row is the empty bundle, not an error — every
// signed-in user has a state, even before the first write.
func (p *Postgres) GetAuthState(ctx context.Context, subject string) (AuthState, error) {
	var raw []byte
	err := p.pool.QueryRow(ctx,
		`SELECT state FROM redata_auth_state WHERE subject = $1`, subject).Scan(&raw)
	if err != nil {
		// A missing row is the empty bundle, not an error — every
		// signed-in user has a state, even before the first write.
		mapped := mapErr(err)
		if errors.Is(mapped, ErrNotFound) {
			return AuthState{}, nil
		}
		return AuthState{}, mapped
	}
	var st AuthState
	if err := json.Unmarshal(raw, &st); err != nil {
		return AuthState{}, fmt.Errorf("decoding auth state: %w", err)
	}
	return st, nil
}

// PutAuthState upserts the subject's whole bundle — the write replaces,
// it does not merge (single writer per user; the client owns the bundle).
func (p *Postgres) PutAuthState(ctx context.Context, subject string, st AuthState) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return fmt.Errorf("encoding auth state: %w", err)
	}
	_, err = p.pool.Exec(ctx,
		`INSERT INTO redata_auth_state (subject, state)
		 VALUES ($1, $2)
		 ON CONFLICT (subject) DO UPDATE
		 SET state = EXCLUDED.state, updated_at = now()`,
		subject, raw)
	return mapErr(err)
}
