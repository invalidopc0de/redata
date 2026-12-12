package graph

import (
	"context"
	"errors"
	"fmt"

	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The RBAC enforcement (v5 design.md: "Enforcement"). The resolvers
// resolve: the user's roles (direct attachments + mirrored group claims)
// → the object's tags (inherited) → tier grants → the union of
// capabilities. One named seam per check, the way resolveArtifactRole is
// for artifacts: every gate below runs through resolveCapabilities, and
// the /admin probe runs the same resolution — what an admin sees is
// literally what enforcement does, not a second opinion about it.
//
// Enforcement lives in the resolvers: the wall's middleware answers
// authentication (the 401), but authorization depends on the write's
// target — the run's system, the tag's run, the tag's author — which only
// the resolver knows after loading the entity. Reads stay open to any
// signed-in user (the wall is the read gate).

// writeTarget is the scope a write lands on: the object the union
// resolves against — a run carries its own tags plus its system's and its
// group ancestors' — or the instance-wide flag for a write with no
// system, which has no tags to resolve and falls to the instance admin
// (the untagged admin-only rule). SystemName rides along for the
// rejection reason: the UI surfaces reasons verbatim (the announcement
// idiom), so the reason names the system the caller is missing the tier on.
type writeTarget struct {
	Object     store.ObjectRef
	Instance   bool
	SystemName string
}

// instanceWide is the target of a write with no system.
var instanceWide = writeTarget{Instance: true}

func (t writeTarget) phrase() string {
	if t.Instance {
		return " instance-wide"
	}
	return fmt.Sprintf(" on system %q", t.SystemName)
}

// targetForRun derives the write target from a loaded run: the run is the
// resolution object (its tags, then its system's, then its groups').
func targetForRun(run store.Run) writeTarget {
	if run.System == nil {
		return instanceWide
	}
	return writeTarget{
		Object:     store.ObjectRef{Type: store.ObjectRun, ID: run.ID},
		SystemName: run.System.Name,
	}
}

// targetForSystem derives the write target from a system (a run creation
// aimed at it — the run does not exist yet, so the system is the object).
func targetForSystem(sys store.System) writeTarget {
	return writeTarget{
		Object:     store.ObjectRef{Type: store.ObjectSystem, ID: sys.ID},
		SystemName: sys.Name,
	}
}

// resolveCapabilities is the union resolution every check runs through.
// The bootstrap subject is the dev stack's headless credential
// (REDATA_BOOTSTRAP_TOKEN): exempt by construction — granting it a grant
// instead would collide with the first-admin seeding, which counts
// instance admins before granting one. A write with no system has no
// tags: only the instance admin passes (the untagged admin-only rule).
// Otherwise the store resolves the subject's roles against the object's
// effective tags — and the instance-admin posture resolves inside the
// store (FullAccess).
func (r *Resolver) resolveCapabilities(ctx context.Context, target writeTarget) (store.Resolution, error) {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return store.Resolution{}, errors.New("unauthenticated")
	}
	if subject == auth.BootstrapSubject {
		return store.Resolution{Subject: subject, FullAccess: true}, nil
	}
	if target.Instance {
		isAdmin, err := r.RoleStore.IsInstanceAdmin(ctx, subject)
		if err != nil {
			return store.Resolution{}, internalError("isInstanceAdmin", err)
		}
		if isAdmin {
			return store.Resolution{Subject: subject, FullAccess: true}, nil
		}
		return store.Resolution{Subject: subject}, nil
	}
	res, err := r.RbacStore.ResolveCapabilities(ctx, subject, target.Object)
	if err != nil {
		return store.Resolution{}, internalError("resolveCapabilities", err)
	}
	return res, nil
}

// requireCapability is the named seam the write gates enforce through:
// the caller's union on the target must grant the capability, or the
// write is rejected. The reason names the capability's home tier and the
// scope — the UI surfaces it verbatim.
func (r *Resolver) requireCapability(ctx context.Context, target writeTarget, need store.Capability, action string) error {
	res, err := r.resolveCapabilities(ctx, target)
	if err != nil {
		return err
	}
	if res.Has(need) {
		return nil
	}
	return fmt.Errorf("%s requires the %s tier%s", action, capabilityTier(need), target.phrase())
}

// requireAdminTier gates the writes the confirmed mapping lists under no
// tier's additions but the shipped surface gates at admin: snapshot
// capture. A capture can span runs — every captured run's system must
// hold the admin tier (the shipped conservative reading).
func (r *Resolver) requireAdminTier(ctx context.Context, target writeTarget, action string) error {
	res, err := r.resolveCapabilities(ctx, target)
	if err != nil {
		return err
	}
	if res.HoldsTier(store.TierAdmin) {
		return nil
	}
	return fmt.Errorf("%s requires the admin tier%s", action, target.phrase())
}

// requireInstanceAdmin gates the role-management surface: the roles
// query, the users list, and system creation. The matrix's admin is the
// instance tier (migration 00013) — the panel is a global surface.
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

// capabilityTier names the tier a capability's reason cites — the
// mapping's home for it: annotations and reviews belong to reviewer, the
// upload chain to uploader, the run writes to editor, the deletions and
// management to admin.
func capabilityTier(need store.Capability) store.Tier {
	switch need {
	case store.CapCreateAnnotation, store.CapReviewLifecycle:
		return store.TierReviewer
	case store.CapIngestPush, store.CapUploadArtifact, store.CapCreateRun:
		return store.TierUploader
	case store.CapRenameRun, store.CapRunProperties:
		return store.TierEditor
	default:
		return store.TierAdmin
	}
}

// authorizeTagManagement enforces the authorship axis (design.md: the
// REQ-ann.manage amendment): the author may always manage their own tag;
// the admin tier (or an instance admin) manages tags on the tag's run's
// system; nobody else. Tags with no author (created before RBAC) are
// admin-manageable only.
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
	res, err := r.resolveCapabilities(ctx, target)
	if err != nil {
		return err
	}
	if !res.HoldsTier(store.TierAdmin) {
		return fmt.Errorf("%s requires being its author or the admin tier%s", action, target.phrase())
	}
	return nil
}

// authorizeReviewDeletion enforces the reviews design A5 gate: the
// creator may always delete their own review; the admin tier (or an
// instance admin) deletes reviews on the review's run's system; nobody
// else. Reviews with no creator (created before authorship existed) are
// admin-deletable only — the safe reading of a missing author.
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
	res, err := r.resolveCapabilities(ctx, target)
	if err != nil {
		return err
	}
	if !res.HoldsTier(store.TierAdmin) {
		return fmt.Errorf("%s requires being its creator or the admin tier%s", action, target.phrase())
	}
	return nil
}

// userExists reports whether the subject has signed in at least once (the
// loud-reference convention for the role-member writes and the users
// list).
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
