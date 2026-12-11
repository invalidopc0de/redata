package graph

import (
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// Artifact read-side helper (artifacts design D1): the store→model
// converter. It lives out of schema.resolvers.go because gqlgen rewrites
// that file. Uploaded time renders at the shared six-digit microsecond
// layout (store.TsBoundLayout) — the same shape the catalog bounds and
// tag anchors carry, so the UI's epoch parser is one function.
func toModelArtifact(a store.Artifact) *model.Artifact {
	m := &model.Artifact{
		ID:         a.ID.String(),
		RunID:      a.RunID.String(),
		Name:       a.Name,
		SizeBytes:  int(a.SizeBytes),
		Sha256:     a.SHA256,
		UploadedBy: a.UploadedBy,
		UploadedAt: a.UploadedAt.UTC().Format(store.TsBoundLayout),
	}
	if a.ContentType != nil {
		contentType := *a.ContentType
		m.ContentType = &contentType
	}
	return m
}
