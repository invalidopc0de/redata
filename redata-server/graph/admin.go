package graph

import (
	"context"
	"errors"
	"fmt"

	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The v5 RBAC surface (design.md): the /admin page's reads and writes,
// the probe, and the tag-application gate. The resolvers live in
// schema.resolvers.go (gqlgen's file); the helpers and converters live
// here because gqlgen rewrites that one.

// authorizeTagApplication enforces the owner-role rule (design.md: "The
// model"): the tag's owner role may apply or lift it, an instance admin
// may do either with any tag, nobody else. The reason names the owner
// role — the UI surfaces reasons verbatim.
func (r *Resolver) authorizeTagApplication(ctx context.Context, tag store.RbacTag, action string) error {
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
	if isAdmin {
		return nil
	}
	holds, err := r.RbacStore.HoldsRole(ctx, subject, tag.OwnerRoleID)
	if err != nil {
		return internalError("holdsRole", err)
	}
	if !holds {
		return fmt.Errorf("%s requires the %s role", action, tag.OwnerRoleName)
	}
	return nil
}

// toModelRbacRole converts a store role to the wire shape.
func toModelRbacRole(role store.RbacRole) *model.RbacRole {
	return &model.RbacRole{ID: role.ID.String(), Name: role.Name}
}

// toModelRbacTag converts a store tag to the wire shape.
func toModelRbacTag(tag store.RbacTag) *model.RbacTag {
	return &model.RbacTag{
		ID:    tag.ID.String(),
		Name:  tag.Name,
		Owner: toModelRbacRole(store.RbacRole{ID: tag.OwnerRoleID, Name: tag.OwnerRoleName}),
	}
}

// fromModelTier maps the wire tier to the store's. An unknown tier is a
// client error with the value named.
func fromModelTier(tier model.Tier) (store.Tier, error) {
	switch tier {
	case model.TierViewer:
		return store.TierViewer, nil
	case model.TierReviewer:
		return store.TierReviewer, nil
	case model.TierUploader:
		return store.TierUploader, nil
	case model.TierEditor:
		return store.TierEditor, nil
	case model.TierAdmin:
		return store.TierAdmin, nil
	default:
		return "", fmt.Errorf("unknown tier %q", tier)
	}
}

// fromModelMemberKind maps the wire member kind to the store's.
func fromModelMemberKind(kind model.MemberKind) (store.MemberKind, error) {
	switch kind {
	case model.MemberKindUser:
		return store.MemberUser, nil
	case model.MemberKindGroup:
		return store.MemberGroup, nil
	default:
		return "", fmt.Errorf("unknown member kind %q", kind)
	}
}

// toModelTier maps the store's tier to the wire's.
func toModelTier(tier store.Tier) model.Tier {
	switch tier {
	case store.TierViewer:
		return model.TierViewer
	case store.TierReviewer:
		return model.TierReviewer
	case store.TierUploader:
		return model.TierUploader
	case store.TierEditor:
		return model.TierEditor
	case store.TierAdmin:
		return model.TierAdmin
	default:
		return ""
	}
}

// toModelMemberKind maps the store's member kind to the wire's.
func toModelMemberKind(kind store.MemberKind) model.MemberKind {
	if kind == store.MemberGroup {
		return model.MemberKindGroup
	}
	return model.MemberKindUser
}

// fromModelTaggable maps the wire object kind to the store's.
func fromModelTaggable(kind model.TaggableObject) (store.ObjectType, error) {
	switch kind {
	case model.TaggableObjectRun:
		return store.ObjectRun, nil
	case model.TaggableObjectSystem:
		return store.ObjectSystem, nil
	case model.TaggableObjectGroup:
		return store.ObjectGroup, nil
	default:
		return "", fmt.Errorf("unknown object type %q", kind)
	}
}

// objectTypeName names the object type for the loud-reference reasons
// ("run not found").
func objectTypeName(t store.ObjectType) string {
	switch t {
	case store.ObjectRun:
		return "run"
	case store.ObjectSystem:
		return "system"
	case store.ObjectGroup:
		return "group"
	default:
		return "object"
	}
}
