package graph

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The RBAC enforcement (auth design: "Roles"). The design places
// enforcement in the resolvers, and that is where it lives: the wall's
// middleware answers authentication (the 401), but authorization depends
// on the write's target — the run's system, the tag's run, the tag's
// author — which only the resolver knows after loading the entity. Reads
// stay open to any signed-in user (the wall is the read gate); these
// helpers gate the writes and management operations the matrix lists.

// writeTarget is the scope a write lands on: the system it belongs to, or
// the zero target for a write with no system (an unassigned run), which
// resolves against the instance tier alone. SystemName rides along for the
// rejection reason: the UI surfaces reasons verbatim (the announcement
// idiom), so the reason names the system the caller is missing the role on.
type writeTarget struct {
	SystemID   *uuid.UUID
	GroupID    *uuid.UUID
	SystemName string
}

// instanceWide is the target of a write with no system.
var instanceWide = writeTarget{}

func (t writeTarget) phrase() string {
	if t.SystemID == nil {
		return " instance-wide"
	}
	return fmt.Sprintf(" on system %q", t.SystemName)
}

// targetForRun derives the write target from a loaded run.
func targetForRun(run store.Run) writeTarget {
	if run.System == nil {
		return instanceWide
	}
	return writeTarget{
		SystemID:   &run.System.ID,
		GroupID:    run.System.GroupID,
		SystemName: run.System.Name,
	}
}

// requireRole resolves the caller's effective role on the target and
// rejects writes the matrix does not grant. The reason rides the error for
// the UI to surface verbatim.
//
// The bootstrap subject is the dev stack's headless credential
// (REDATA_BOOTSTRAP_TOKEN): exempt by construction. Granting it a role row
// instead would collide with the first-admin seeding, which counts instance
// admins before granting one.
func (r *Resolver) requireRole(ctx context.Context, target writeTarget, need store.Role, action string) error {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return errors.New("unauthenticated")
	}
	if subject == auth.BootstrapSubject {
		return nil
	}
	role, err := r.RoleStore.ResolveRole(ctx, subject, target.SystemID, target.GroupID)
	if err != nil {
		return internalError("resolveRole", err)
	}
	if role.Rank() >= need.Rank() {
		return nil
	}
	return fmt.Errorf("%s requires the %s role%s", action, need, target.phrase())
}

// requireInstanceAdmin gates the role-management surface: the roles query,
// the users list, setRole, and system creation. The matrix's admin is the
// instance tier (migration 00013) — the panel is a global surface, and
// scoped role management is a deferred refinement.
func (r *Resolver) requireInstanceAdmin(ctx context.Context, action string) error {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return errors.New("unauthenticated")
	}
	if subject == auth.BootstrapSubject {
		return nil
	}
	isAdmin, err := r.RoleStore.IsInstanceAdmin(ctx, subject)
	if err != nil {
		return internalError("isInstanceAdmin", err)
	}
	if !isAdmin {
		return fmt.Errorf("%s requires the instance admin role", action)
	}
	return nil
}

// authorizeTagManagement enforces the REQ-ann.manage amendment (auth
// design: "Roles"): the author may always manage their own tag; admins
// manage tags on the tag's run's system; nobody else. Tags with no author
// (created before RBAC) are admin-manageable only.
func (r *Resolver) authorizeTagManagement(ctx context.Context, ann store.Annotation, action string) error {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return errors.New("unauthenticated")
	}
	if ann.CreatedBy != nil && *ann.CreatedBy == subject {
		return nil
	}
	if subject == auth.BootstrapSubject {
		return nil
	}
	run, err := r.RunStore.GetRun(ctx, ann.RunID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			// The tag's run cannot disappear under it (ON DELETE CASCADE);
			// a not-found here means the tag was deleted in the race.
			return errors.New("tag not found")
		}
		return internalError("getRun", err)
	}
	target := targetForRun(run)
	role, err := r.RoleStore.ResolveRole(ctx, subject, target.SystemID, target.GroupID)
	if err != nil {
		return internalError("resolveRole", err)
	}
	if role.Rank() < store.RoleAdmin.Rank() {
		return fmt.Errorf("%s requires being its author or the admin role%s", action, target.phrase())
	}
	return nil
}

// authorizeReviewDeletion enforces the reviews design A5 gate: the
// creator may always delete their own review; admins delete reviews on
// the review's run's system; nobody else. Reviews with no creator (created
// before authorship existed) are admin-deletable only — the safe reading
// of a missing author.
func (r *Resolver) authorizeReviewDeletion(ctx context.Context, review store.Review, action string) error {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return errors.New("unauthenticated")
	}
	if review.CreatedBy != nil && *review.CreatedBy == subject {
		return nil
	}
	if subject == auth.BootstrapSubject {
		return nil
	}
	run, err := r.RunStore.GetRun(ctx, review.RunID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			// The review's run cannot disappear under it (ON DELETE CASCADE);
			// a not-found here means the review was deleted in the race.
			return errors.New("review not found")
		}
		return internalError("getRun", err)
	}
	target := targetForRun(run)
	role, err := r.RoleStore.ResolveRole(ctx, subject, target.SystemID, target.GroupID)
	if err != nil {
		return internalError("resolveRole", err)
	}
	if role.Rank() < store.RoleAdmin.Rank() {
		return fmt.Errorf("%s requires being its creator or the admin role%s", action, target.phrase())
	}
	return nil
}

// userExists reports whether the subject has signed in at least once (the
// loud-reference convention for setRole and the roles query).
func (r *Resolver) userExists(ctx context.Context, subject string) (bool, error) {
	users, err := r.RoleStore.ListAuthUsers(ctx)
	if err != nil {
		return false, internalError("listAuthUsers", err)
	}
	for _, u := range users {
		if u.Subject == subject {
			return true, nil
		}
	}
	return false, nil
}
