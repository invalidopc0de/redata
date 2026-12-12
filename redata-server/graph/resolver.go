package graph

import (
	"github.com/invalidopc0de/redata-server/internal/series"
	"github.com/invalidopc0de/redata-server/internal/stats"
	"github.com/invalidopc0de/redata-server/internal/store"
)

//go:generate go run github.com/99designs/gqlgen generate

// Resolver is the dependency-injection root for the GraphQL resolvers. It is
// not regenerated automatically; gqlgen fills in the generated resolvers
// around it. Resolvers depend on the store interfaces, never on concrete
// storage, so they can be tested with fakes.
//
// Field names deliberately avoid colliding with query/mutation resolver
// method names (e.g. a field named Systems would be shadowed by the
// queryResolver.Systems method inside that method).
type Resolver struct {
	SystemStore     store.SystemStore
	GroupStore      store.GroupStore
	RunStore        store.RunStore
	PropertyStore   store.PropertyStore
	ChannelStore    store.TsChannelStore
	StreamStore     store.StreamStore
	IngestStore     store.IngestStore
	SnapshotStore   store.PlotSnapshotStore
	AnnotationStore store.AnnotationStore
	ReviewStore     store.ReviewStore
	ArtifactStore   store.ArtifactStore
	TokenStore      store.AuthTokenStore
	RoleStore       store.RoleStore
	RbacStore       store.RbacStore
	AuthStateStore  store.AuthStateStore

	// Plot is nil when the server has no timeseries configuration; the
	// series query then reports that plainly instead of failing obscurely.
	// (Named Plot, not Series, because gqlgen generates a Series() resolver
	// method on Resolver that would shadow a same-named field.)
	Plot *series.Service

	// Stats is nil alongside Plot: without a timeseries backend there is
	// nothing to sample, and the channel stats fields report null rather
	// than failing every channel listing.
	Stats *stats.Service
}
