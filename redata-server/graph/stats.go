package graph

import (
	"context"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/stats"
)

// channelStats resolves one channel's stats through the stats service —
// the shared path behind RunChannel's four lazy stats fields (the resolvers
// live in schema.resolvers.go; gqlgen regenerates that file around them and
// quarantines helpers defined there, so the helper lives here). A server
// without a timeseries backend (Stats nil) reports null: the fields are
// additive decoration on channel listings, and a metadata-only server has
// nothing to sample.
func (r *Resolver) channelStats(ctx context.Context, obj *model.RunChannel) (stats.Stats, error) {
	if r.Stats == nil {
		return stats.Stats{}, nil
	}
	// The model's ID comes from the catalog row, so an unparseable one is
	// a server bug, not a client error.
	id, err := uuid.Parse(obj.ID)
	if err != nil {
		return stats.Stats{}, internalError("runChannelStats", err)
	}
	st, err := r.Stats.Ensure(ctx, id)
	if err != nil {
		return stats.Stats{}, internalError("runChannelStats", err)
	}
	return st, nil
}
