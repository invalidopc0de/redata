package store

import (
	"context"

	"github.com/google/uuid"
)

// roleKey identifies a role row's scope. The instance scope carries no id,
// so it keys on the zero uuid.
type roleKey struct {
	scopeType RoleScopeType
	scopeID   uuid.UUID
}

func newRoleKey(scopeType RoleScopeType, scopeID *uuid.UUID) roleKey {
	if scopeID == nil {
		return roleKey{scopeType: scopeType}
	}
	return roleKey{scopeType: scopeType, scopeID: *scopeID}
}

// indexRoles indexes a subject's rows by scope for O(1) lookups.
func indexRoles(rows []RoleRow) map[roleKey]Role {
	byScope := make(map[roleKey]Role, len(rows))
	for _, r := range rows {
		byScope[newRoleKey(r.ScopeType, r.ScopeID)] = r.Role
	}
	return byScope
}

// resolveScope is the resolution order (auth design: "Roles"): the system's
// own row wins; else the nearest ancestor group with a row, walking up from
// the system's group; else the instance row; else none. It reports the
// effective role and where it comes from — the zero scope type when the
// role is set directly at the queried scope, the zero role when there is
// none. Pure: the store loads the rows and the group tree, this decides
// (the resolution-order pins live in roles_test.go).
func resolveScope(
	byScope map[roleKey]Role,
	systemID, systemGroupID *uuid.UUID,
	parentOf map[uuid.UUID]uuid.UUID,
) (Role, RoleScopeType, *uuid.UUID) {
	if systemID != nil {
		if role, ok := byScope[newRoleKey(RoleScopeSystem, systemID)]; ok {
			return role, "", nil
		}
	}
	for g := systemGroupID; g != nil; {
		if role, ok := byScope[newRoleKey(RoleScopeGroup, g)]; ok {
			return role, RoleScopeGroup, g
		}
		parent, ok := parentOf[*g]
		if !ok {
			break
		}
		g = &parent
	}
	if role, ok := byScope[newRoleKey(RoleScopeInstance, nil)]; ok {
		return role, RoleScopeInstance, nil
	}
	return RoleNone, "", nil
}

// SetRole upserts the subject's role at one scope.
func (p *Postgres) SetRole(ctx context.Context, subject string, scopeType RoleScopeType, scopeID *uuid.UUID, role Role) error {
	if scopeID == nil {
		// The instance scope's conflict target is the partial unique
		// index: PG 14's UNIQUE treats NULL scope_ids as distinct, so the
		// (subject, scope_type, scope_id) triple does not cover it.
		_, err := p.pool.Exec(ctx,
			`INSERT INTO redata_auth_roles (subject, role, scope_type, scope_id)
			 VALUES ($1, $2, $3, NULL)
			 ON CONFLICT (subject) WHERE scope_type = 'instance'
			 DO UPDATE SET role = EXCLUDED.role`,
			subject, role, scopeType)
		return mapErr(err)
	}
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_roles (subject, role, scope_type, scope_id)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (subject, scope_type, scope_id)
		 DO UPDATE SET role = EXCLUDED.role`,
		subject, role, scopeType, *scopeID)
	return mapErr(err)
}

// ClearRole removes the role row at one scope. Idempotent: clearing a
// scope that carries no row deletes nothing and is not an error.
func (p *Postgres) ClearRole(ctx context.Context, subject string, scopeType RoleScopeType, scopeID *uuid.UUID) error {
	var err error
	if scopeID == nil {
		_, err = p.pool.Exec(ctx,
			`DELETE FROM redata_auth_roles
			 WHERE subject = $1 AND scope_type = $2 AND scope_id IS NULL`,
			subject, scopeType)
	} else {
		_, err = p.pool.Exec(ctx,
			`DELETE FROM redata_auth_roles
			 WHERE subject = $1 AND scope_type = $2 AND scope_id = $3`,
			subject, scopeType, *scopeID)
	}
	return mapErr(err)
}

// ListSubjectRoles returns every role row of one subject.
func (p *Postgres) ListSubjectRoles(ctx context.Context, subject string) ([]RoleRow, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT role, scope_type, scope_id FROM redata_auth_roles WHERE subject = $1`,
		subject)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RoleRow
	for rows.Next() {
		var (
			r   RoleRow
			id  *uuid.UUID
			rol Role
			st  RoleScopeType
		)
		if err := rows.Scan(&rol, &st, &id); err != nil {
			return nil, mapErr(err)
		}
		r.Subject = subject
		r.Role = rol
		r.ScopeType = st
		r.ScopeID = id
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// ListAuthUsers returns the signed-in users ordered by display name.
func (p *Postgres) ListAuthUsers(ctx context.Context) ([]AuthUser, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT subject, email, name FROM redata_auth_users ORDER BY name, email`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []AuthUser
	for rows.Next() {
		var u AuthUser
		if err := rows.Scan(&u.Subject, &u.Email, &u.Name); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// IsInstanceAdmin reports whether the subject holds the instance-tier
// admin role — the role-management gate (the matrix's admin).
func (p *Postgres) IsInstanceAdmin(ctx context.Context, subject string) (bool, error) {
	var ok bool
	err := p.pool.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1 FROM redata_auth_roles
			WHERE subject = $1 AND scope_type = 'instance' AND role = 'admin')`,
		subject).Scan(&ok)
	if err != nil {
		return false, mapErr(err)
	}
	return ok, nil
}

// ResolveRole returns the subject's effective role on a system (the
// resolution order documented on the interface). A subject with no rows
// short-circuits to none without touching the group tree.
func (p *Postgres) ResolveRole(ctx context.Context, subject string, systemID, groupID *uuid.UUID) (Role, error) {
	rows, err := p.ListSubjectRoles(ctx, subject)
	if err != nil {
		return RoleNone, err
	}
	if len(rows) == 0 {
		return RoleNone, nil
	}
	byScope := indexRoles(rows)
	if systemID == nil {
		return byScope[newRoleKey(RoleScopeInstance, nil)], nil
	}
	parentOf, err := p.groupParentMap(ctx)
	if err != nil {
		return RoleNone, err
	}
	role, _, _ := resolveScope(byScope, systemID, groupID, parentOf)
	return role, nil
}

// RoleStates returns the subject's state for every scope: the instance row,
// then each group, then each system (ordered by name within each tier).
// A scope's Role is what is set directly there; Effective is the resolved
// role, and FromType/FromID name where it comes from when it is not set
// here.
func (p *Postgres) RoleStates(ctx context.Context, subject string) ([]RoleState, error) {
	rows, err := p.ListSubjectRoles(ctx, subject)
	if err != nil {
		return nil, err
	}
	byScope := indexRoles(rows)
	instance := byScope[newRoleKey(RoleScopeInstance, nil)]

	type groupRow struct {
		id     uuid.UUID
		parent *uuid.UUID
	}
	groupRows, err := p.pool.Query(ctx,
		`SELECT group_id, parent_id FROM redata_system_groups ORDER BY name`)
	if err != nil {
		return nil, mapErr(err)
	}
	var groups []groupRow
	parentOf := make(map[uuid.UUID]uuid.UUID)
	for groupRows.Next() {
		var g groupRow
		if err := groupRows.Scan(&g.id, &g.parent); err != nil {
			groupRows.Close()
			return nil, mapErr(err)
		}
		if g.parent != nil {
			parentOf[g.id] = *g.parent
		}
		groups = append(groups, g)
	}
	if err := groupRows.Err(); err != nil {
		groupRows.Close()
		return nil, mapErr(err)
	}
	groupRows.Close()

	type systemRow struct {
		id      uuid.UUID
		groupID *uuid.UUID
	}
	systemRows, err := p.pool.Query(ctx,
		`SELECT system_id, group_id FROM redata_systems ORDER BY name`)
	if err != nil {
		return nil, mapErr(err)
	}
	var systems []systemRow
	for systemRows.Next() {
		var s systemRow
		if err := systemRows.Scan(&s.id, &s.groupID); err != nil {
			systemRows.Close()
			return nil, mapErr(err)
		}
		systems = append(systems, s)
	}
	if err := systemRows.Err(); err != nil {
		systemRows.Close()
		return nil, mapErr(err)
	}
	systemRows.Close()

	out := make([]RoleState, 0, 1+len(groups)+len(systems))
	out = append(out, RoleState{ScopeType: RoleScopeInstance, Role: instance, Effective: instance})
	for _, g := range groups {
		st := RoleState{ScopeType: RoleScopeGroup, ScopeID: &g.id}
		if role, ok := byScope[newRoleKey(RoleScopeGroup, &g.id)]; ok {
			st.Role, st.Effective = role, role
		} else {
			st.Effective, st.FromType, st.FromID =
				resolveScope(byScope, nil, &g.id, parentOf)
		}
		out = append(out, st)
	}
	for _, s := range systems {
		st := RoleState{ScopeType: RoleScopeSystem, ScopeID: &s.id}
		if role, ok := byScope[newRoleKey(RoleScopeSystem, &s.id)]; ok {
			st.Role, st.Effective = role, role
		} else {
			st.Effective, st.FromType, st.FromID =
				resolveScope(byScope, &s.id, s.groupID, parentOf)
		}
		out = append(out, st)
	}
	return out, nil
}

// groupParentMap loads the group tree's parent links (the tree is small —
// deploy data, no management CRUD in v1 — so one flat load beats a
// recursive walk per resolution).
func (p *Postgres) groupParentMap(ctx context.Context) (map[uuid.UUID]uuid.UUID, error) {
	rows, err := p.pool.Query(ctx, `SELECT group_id, parent_id FROM redata_system_groups`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	parentOf := make(map[uuid.UUID]uuid.UUID)
	for rows.Next() {
		var id uuid.UUID
		var parent *uuid.UUID
		if err := rows.Scan(&id, &parent); err != nil {
			return nil, mapErr(err)
		}
		if parent != nil {
			parentOf[id] = *parent
		}
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return parentOf, nil
}
