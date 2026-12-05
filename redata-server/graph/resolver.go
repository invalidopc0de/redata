package graph

import (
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
	SystemStore   store.SystemStore
	RunStore      store.RunStore
	PropertyStore store.PropertyStore
}
