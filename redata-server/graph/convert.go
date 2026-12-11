package graph

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// Shared resolver helpers live here — not in schema.resolvers.go — because
// gqlgen rewrites that file and comments out any non-resolver code it finds.

// Run list bounds: unbounded lists are a footgun, so clamp instead of
// failing. Callers paging past the end get an empty list. The cap is the
// run browser's bounded metadata fetch (run-browser D3: 5000 rows ≈ a few
// hundred KB — the client-side facet universe); existing callers pass
// smaller limits and are untouched.
const (
	defaultRunLimit = 50
	maxRunLimit     = 5000
)

// Plot-snapshot bounds (design D10). The channel cap is the series query's
// own MaxChannels (review round 1, CR-1-1): a snapshot with more channels
// than one series query can replay could be created but never opened, so
// capture and replay share one bound. (The name cap went with naming —
// round 6 removed it; snapshots are fully immutable.)

// internalError logs the underlying cause server-side and returns a generic
// client-facing error, so internals never leak into GraphQL responses.
func internalError(op string, err error) error {
	log.Printf("%s: %v", op, err)
	return errors.New("internal server error")
}

// parseID parses a GraphQL ID as a UUID with a user-facing message.
func parseID(id, field string) (uuid.UUID, error) {
	parsed, err := uuid.Parse(id)
	if err != nil {
		return uuid.Nil, fmt.Errorf("invalid %s: must be a UUID", field)
	}
	return parsed, nil
}

// parseTime parses an RFC3339 timestamp field with a user-facing message.
// Timestamps are RFC3339 strings throughout the schema (the slice-1
// createdAt/updatedAt convention), not a dedicated scalar.
func parseTime(value, field string) (time.Time, error) {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid %s: must be an RFC3339 timestamp", field)
	}
	return parsed, nil
}

// parentRunModel fetches a nested type's parent run (RunChannel,
// IngestJob, RunProperty) as a model, for stamping its non-null `run`
// field. The schema has always promised `run: Run!`, but the resolvers
// deliberately left it nil ("the client already holds the run") — which
// turned every selection of the field into a non-null violation, a
// schema/implementation contract break (python-client register S-1). The
// fetch is one run row plus one batched-properties query, and the
// run-scoped list endpoints (runChannels, ingestJobs) already pay it for
// their existence check; a child row's run always exists (FK cascade), so
// a not-found here means data corruption and the caller surfaces it.
func (r *Resolver) parentRunModel(ctx context.Context, runID uuid.UUID) (*model.Run, error) {
	run, err := r.RunStore.GetRun(ctx, runID)
	if err != nil {
		return nil, err
	}
	return toModelRun(run), nil
}

// frozenRunTags collects the tags of every run the snapshot's frozen
// channels carry (annotations design D3): the embedded set is ALL of the
// captured runs' tags as of capture, ordered by start then name — the
// list query's contract — so the frozen set is deterministic even when a
// capture spans several runs. One list per distinct run: captures span one
// run in practice, and the distinct-run count is small even when it
// doesn't.
func (r *Resolver) frozenRunTags(ctx context.Context, channels []store.PlotSnapshotChannel) ([]store.PlotSnapshotTag, error) {
	seen := make(map[uuid.UUID]bool, len(channels))
	var runIDs []uuid.UUID
	for _, ch := range channels {
		if !seen[ch.RunID] {
			seen[ch.RunID] = true
			runIDs = append(runIDs, ch.RunID)
		}
	}
	var tags []store.PlotSnapshotTag
	for _, runID := range runIDs {
		annotations, err := r.AnnotationStore.ListAnnotations(ctx, runID)
		if err != nil {
			return nil, err
		}
		for _, a := range annotations {
			tags = append(tags, store.PlotSnapshotTag{
				ID:        a.ID,
				RunID:     a.RunID,
				ChannelID: a.ChannelID,
				Start:     a.TStart,
				End:       a.TEnd,
				Name:      a.Name,
				Metadata:  a.Metadata,
				CreatedAt: a.CreatedAt,
				UpdatedAt: a.UpdatedAt,
			})
		}
	}
	sort.SliceStable(tags, func(i, j int) bool {
		if tags[i].Start.Equal(tags[j].Start) {
			return tags[i].Name < tags[j].Name
		}
		return tags[i].Start.Before(tags[j].Start)
	})
	return tags, nil
}

func toModelSystem(s store.System) *model.System {
	m := &model.System{ID: s.ID.String(), Name: s.Name}
	if s.GroupID != nil {
		groupID := s.GroupID.String()
		m.GroupID = &groupID
	}
	return m
}

func toModelSystemGroup(g store.SystemGroup) *model.SystemGroup {
	m := &model.SystemGroup{
		GroupID:     g.ID.String(),
		Name:        g.Name,
		SystemCount: int32(g.SystemCount),
		RunCount:    int32(g.RunCount),
	}
	if g.ParentID != nil {
		parentID := g.ParentID.String()
		m.ParentID = &parentID
	}
	return m
}

func toModelProperty(p store.RunProperty) *model.RunProperty {
	return &model.RunProperty{
		ID:    p.ID.String(),
		Name:  p.Name,
		Value: p.Value,
	}
}

// toModelRun maps a fully loaded store run. Properties is always a non-nil
// slice because the schema field is a non-null list. Each property carries
// its parent run back (RunProperty.run is non-null, S-1/CR-4-1): the
// self-referential pointer is safe because gqlgen executes queries
// field-by-field — the traversal depth is bounded by the client's query,
// never by the object graph.
func toModelRun(run store.Run) *model.Run {
	m := &model.Run{
		ID:         run.ID.String(),
		Name:       run.Name,
		CreatedAt:  run.CreatedAt.Format(time.RFC3339),
		UpdatedAt:  run.UpdatedAt.Format(time.RFC3339),
		Properties: make([]*model.RunProperty, 0, len(run.Properties)),
	}
	if run.System != nil {
		m.System = toModelSystem(*run.System)
	}
	for _, p := range run.Properties {
		pm := toModelProperty(p)
		pm.Run = m
		m.Properties = append(m.Properties, pm)
	}
	return m
}

// orEmptyJSONObject upholds the metadata field's documented floor: the
// wire always carries a JSON object ("{}" for an undeclared channel). A
// real store read always does (the column is NOT NULL DEFAULT '{}'); the
// guard covers stores that hand an empty value.
func orEmptyJSONObject(s string) string {
	if s == "" {
		return "{}"
	}
	return s
}

func toModelRunChannel(ch store.TsChannel) *model.RunChannel {
	m := &model.RunChannel{
		ID:            ch.ID.String(),
		Name:          ch.Name,
		QualifiedName: ch.QualifiedName,
		SourceColumn:  ch.SourceColumn,
		// The declared metadata object rides as its raw JSON string;
		// the catalog column is NOT NULL DEFAULT '{}', so a store read
		// always carries one (the fake stores in tests may hand nil —
		// the wire then carries the empty object, the honest floor).
		Metadata:  orEmptyJSONObject(string(ch.Metadata)),
		CreatedAt: ch.CreatedAt.Format(time.RFC3339),
	}
	if ch.Unit != nil {
		unit := *ch.Unit
		m.Unit = &unit
	}
	if ch.ValueType != nil {
		// Null stays null on the wire: "not recorded" (legacy channels),
		// the same honesty the stats fields carry.
		valueType := *ch.ValueType
		m.ValueType = &valueType
	}
	if ch.RowCount != nil {
		// The Int64 scalar binds to Go int (64-bit); row counts fit.
		rowCount := int(*ch.RowCount)
		m.RowCount = &rowCount
	}
	if ch.TsMin != nil {
		tsMin := ch.TsMin.Format(store.TsBoundLayout)
		m.TsMin = &tsMin
	}
	if ch.TsMax != nil {
		tsMax := ch.TsMax.Format(store.TsBoundLayout)
		m.TsMax = &tsMax
	}
	return m
}

// toModelStream maps a store stream for the schema's Stream type
// (design D6). ChannelCount comes from ListStreams (the grouped count;
// ResolveStream leaves it zero, so stream reads go through ListStreams).
// The parent run is stamped by the caller — the schema promises
// `run: Run!` (the S-1 convention).
func toModelStream(s store.Stream, run *model.Run) *model.Stream {
	return &model.Stream{
		ID:           s.ID.String(),
		Run:          run,
		Label:        s.Label,
		ChannelCount: int32(s.ChannelCount),
		CreatedAt:    s.CreatedAt.Format(time.RFC3339),
	}
}

// streamModelMap fetches a run's streams once and maps each stream id to
// its model, for stamping RunChannel.stream (the schema promises it
// non-null — the S-1 convention). ListStreams hides channel-less streams;
// a channel's own stream always carries at least the channel itself, so a
// channel's stream is always in the map — a miss is data corruption and
// the caller surfaces it.
func (r *Resolver) streamModelMap(ctx context.Context, runID uuid.UUID, run *model.Run) (map[uuid.UUID]*model.Stream, error) {
	streams, err := r.StreamStore.ListStreams(ctx, runID)
	if err != nil {
		return nil, err
	}
	out := make(map[uuid.UUID]*model.Stream, len(streams))
	for _, s := range streams {
		out[s.ID] = toModelStream(s, run)
	}
	return out, nil
}

// toModelIngestJobStatus maps the store's lowercase status onto the schema
// enum. The store's set is closed; an unknown value is a server-side
// invariant break, not a client error.
func toModelIngestJobStatus(status store.IngestJobStatus) (model.IngestJobStatus, error) {
	switch status {
	case store.IngestStatusReceived:
		return model.IngestJobStatusReceived, nil
	case store.IngestStatusIngesting:
		return model.IngestJobStatusIngesting, nil
	case store.IngestStatusComplete:
		return model.IngestJobStatusComplete, nil
	case store.IngestStatusFailed:
		return model.IngestJobStatusFailed, nil
	default:
		return "", fmt.Errorf("unknown ingest job status %q", string(status))
	}
}

func toModelIngestJob(job store.IngestJob) (*model.IngestJob, error) {
	status, err := toModelIngestJobStatus(job.Status)
	if err != nil {
		return nil, err
	}
	m := &model.IngestJob{
		ID:        job.ID.String(),
		Filename:  job.Filename,
		SizeBytes: int(job.SizeBytes), // Int64 binds to Go int (64-bit)
		Status:    status,
		CreatedAt: job.CreatedAt.Format(time.RFC3339),
		UpdatedAt: job.UpdatedAt.Format(time.RFC3339),
	}
	if job.Error != nil {
		msg := *job.Error
		m.Error = &msg
	}
	if job.ChannelCount != nil {
		count := int32(*job.ChannelCount)
		m.ChannelCount = &count
	}
	if job.DeduplicatedRows != nil {
		deduped := int(*job.DeduplicatedRows) // Int64 binds to Go int (64-bit)
		m.DeduplicatedRows = &deduped
	}
	if job.TimeColumn != nil {
		column := *job.TimeColumn
		m.TimeColumn = &column
	}
	if job.ChunkID != nil {
		chunkID := job.ChunkID.String()
		m.ChunkID = &chunkID
	}
	if job.SessionID != nil {
		sessionID := job.SessionID.String()
		m.SessionID = &sessionID
	}
	return m, nil
}

// snapshotTimeLayout renders the snapshot's replay-boundary timestamps
// (from/to, zoomFrom/zoomTo) at SIX fractional digits — the microsecond
// precision the plot queries at now that deep zoom reaches below the
// millisecond: a captured boundary is a query parameter (the recipient's
// re-query and seeded viewport replay it), and a coarser rendering would
// truncate sub-ms bounds away on the round trip. Storage keeps full
// timestamptz precision; the echo is lossless for the six-digit strings
// the frontend sends (toRFC3339 renders exactly six fractional digits, so
// the round trip is byte-identical). Fixed width keeps the wire shape
// uniform and spec-safe for JS date parsing — RFC3339Nano's trailing-zero
// trimming would make the string shape variable. It also matches the
// shared microsecond-bound layout (store.TsBoundLayout) the channel bounds
// render at. createdAt stays at the second-precision display convention
// (it is a label, not a replay parameter — the repo-wide convention for
// display timestamps).
const snapshotTimeLayout = "2006-01-02T15:04:05.000000Z07:00"

// toModelPlotSnapshot maps a store snapshot. Channels is always a non-nil
// slice because the schema field is a non-null list; timestamps normalize
// to UTC — the replay boundaries at millisecond precision
// (snapshotTimeLayout) and the channel bounds at the shared six-digit
// microsecond layout (store.TsBoundLayout, matching the live RunChannel
// rendering).
func toModelPlotSnapshot(snap store.PlotSnapshot) *model.PlotSnapshot {
	m := &model.PlotSnapshot{
		Code:      snap.Code,
		CreatedAt: snap.CreatedAt.UTC().Format(time.RFC3339),
		From:      snap.RangeFrom.UTC().Format(snapshotTimeLayout),
		To:        snap.RangeTo.UTC().Format(snapshotTimeLayout),
		Buckets:   int32(snap.Buckets),
		Channels:  make([]*model.PlotSnapshotChannel, 0, len(snap.Channels)),
		Tags:      make([]*model.Annotation, 0, len(snap.Tags)),
	}
	// The zoom window rides alongside the queried range (D7's zoom
	// refinement): nil for an unzoomed capture — absent on the wire.
	if snap.ZoomFrom != nil {
		zoomFrom := snap.ZoomFrom.UTC().Format(snapshotTimeLayout)
		m.ZoomFrom = &zoomFrom
	}
	if snap.ZoomTo != nil {
		zoomTo := snap.ZoomTo.UTC().Format(snapshotTimeLayout)
		m.ZoomTo = &zoomTo
	}
	for _, ch := range snap.Channels {
		m.Channels = append(m.Channels, toModelPlotSnapshotChannel(ch))
	}
	for _, t := range snap.Tags {
		m.Tags = append(m.Tags, toModelPlotSnapshotTag(t))
	}
	return m
}

// toModelPlotSnapshotTag maps a frozen tag. The shape is the live
// Annotation's (design D3: the payload mirrors the GraphQL type), so the
// mapping reuses toModelAnnotation's renderings — the frozen set echoes
// the same six-digit anchor strings and ordered metadata the live query
// carries.
func toModelPlotSnapshotTag(t store.PlotSnapshotTag) *model.Annotation {
	return toModelAnnotation(store.Annotation{
		ID:        t.ID,
		RunID:     t.RunID,
		ChannelID: t.ChannelID,
		TStart:    t.Start,
		TEnd:      t.End,
		Name:      t.Name,
		Metadata:  t.Metadata,
		CreatedAt: t.CreatedAt,
		UpdatedAt: t.UpdatedAt,
	})
}

func toModelPlotSnapshotChannel(ch store.PlotSnapshotChannel) *model.PlotSnapshotChannel {
	m := &model.PlotSnapshotChannel{
		ID:           ch.ID.String(),
		Name:         ch.Name,
		SourceColumn: ch.SourceColumn,
		RunID:        ch.RunID.String(),
		RunName:      ch.RunName,
	}
	if ch.Unit != nil {
		unit := *ch.Unit
		m.Unit = &unit
	}
	if ch.RowCount != nil {
		// The Int64 scalar binds to Go int (64-bit); row counts fit.
		rowCount := int(*ch.RowCount)
		m.RowCount = &rowCount
	}
	if ch.TsMin != nil {
		tsMin := ch.TsMin.UTC().Format(store.TsBoundLayout)
		m.TsMin = &tsMin
	}
	if ch.TsMax != nil {
		tsMax := ch.TsMax.UTC().Format(store.TsBoundLayout)
		m.TsMax = &tsMax
	}
	return m
}

// toStoreKeyValues maps the wire's key/value pairs to the store shape.
// The result is always non-nil: an absent metadata list and an empty one
// both store as the empty JSONB array (the column's default).
func toStoreKeyValues(kvs []*model.KeyValueInput) []store.AnnotationKeyValue {
	out := make([]store.AnnotationKeyValue, 0, len(kvs))
	for _, kv := range kvs {
		out = append(out, store.AnnotationKeyValue{Key: kv.Key, Value: kv.Value})
	}
	return out
}

// toModelAnnotation maps a store tag (annotations design D2). The anchor
// times render at the shared six-digit microsecond layout (store.
// TsBoundLayout) in UTC — the same shape the catalog bounds and the
// snapshot payload carry, so the UI's epoch parser is one function.
// createdAt/updatedAt stay at the second-precision display convention
// (they are labels, not query parameters). Metadata is always a non-nil
// slice because the schema field is a non-null list.
func toModelAnnotation(a store.Annotation) *model.Annotation {
	m := &model.Annotation{
		ID:        a.ID.String(),
		RunID:     a.RunID.String(),
		Start:     a.TStart.UTC().Format(store.TsBoundLayout),
		Name:      a.Name,
		Metadata:  make([]*model.KeyValue, 0, len(a.Metadata)),
		CreatedAt: a.CreatedAt.Format(time.RFC3339),
		UpdatedAt: a.UpdatedAt.Format(time.RFC3339),
	}
	if a.ChannelID != nil {
		channelID := a.ChannelID.String()
		m.ChannelID = &channelID
	}
	if a.TEnd != nil {
		end := a.TEnd.UTC().Format(store.TsBoundLayout)
		m.End = &end
	}
	for _, kv := range a.Metadata {
		m.Metadata = append(m.Metadata, &model.KeyValue{Key: kv.Key, Value: kv.Value})
	}
	return m
}

// toModelAPIToken maps a store token row. Timestamps are RFC3339 strings
// (the createdAt/updatedAt convention); the row carries no plaintext —
// the database keeps only the hash.
func toModelAPIToken(tok store.AuthToken) *model.APIToken {
	return &model.APIToken{
		ID:        tok.ID.String(),
		Name:      tok.Name,
		CreatedAt: tok.CreatedAt.Format(time.RFC3339),
	}
}

// toModelRole maps a store role; the none role (the absence of one) maps
// to null — the schema's Role is only ever a granted role.
func toModelRole(r store.Role) *model.Role {
	switch r {
	case store.RoleViewer:
		v := model.RoleViewer
		return &v
	case store.RoleEditor:
		v := model.RoleEditor
		return &v
	case store.RoleAdmin:
		v := model.RoleAdmin
		return &v
	default:
		return nil
	}
}

// fromModelRole maps a wire role back to the store's; null is the none
// role (the clear signal on setRole).
func fromModelRole(r *model.Role) store.Role {
	if r == nil {
		return store.RoleNone
	}
	switch *r {
	case model.RoleViewer:
		return store.RoleViewer
	case model.RoleEditor:
		return store.RoleEditor
	case model.RoleAdmin:
		return store.RoleAdmin
	default:
		return store.RoleNone
	}
}

func modelRoleScope(t store.RoleScopeType) model.RoleScope {
	switch t {
	case store.RoleScopeGroup:
		return model.RoleScopeGroup
	case store.RoleScopeSystem:
		return model.RoleScopeSystem
	default:
		return model.RoleScopeInstance
	}
}

func toModelRoleScope(t store.RoleScopeType) *model.RoleScope {
	v := modelRoleScope(t)
	return &v
}

// toModelRoleState maps a store role state. The provenance fields ride
// null when the role is set at the scope itself or when there is none.
func toModelRoleState(s store.RoleState) *model.RoleState {
	m := &model.RoleState{
		ScopeType:     modelRoleScope(s.ScopeType),
		Role:          toModelRole(s.Role),
		EffectiveRole: toModelRole(s.Effective),
	}
	if s.ScopeID != nil {
		id := s.ScopeID.String()
		m.ScopeID = &id
	}
	if s.FromType != "" {
		m.InheritedFromType = toModelRoleScope(s.FromType)
		if s.FromID != nil {
			id := s.FromID.String()
			m.InheritedFromID = &id
		}
	}
	return m
}

// toModelUserState maps the per-user state bundle. The schema's lists are
// non-null: a never-written bundle (nil slices) reads back as empty
// lists, not nulls.
func toModelUserState(st store.AuthState) *model.UserState {
	m := &model.UserState{
		Favorites:     st.Favorites,
		Views:         make([]*model.SavedView, 0, len(st.Views)),
		HiddenPresets: st.HiddenPresets,
	}
	if m.Favorites == nil {
		m.Favorites = []string{}
	}
	if m.HiddenPresets == nil {
		m.HiddenPresets = []string{}
	}
	for _, v := range st.Views {
		m.Views = append(m.Views, &model.SavedView{
			Name:   v.Name,
			Params: v.Params,
		})
	}
	return m
}
