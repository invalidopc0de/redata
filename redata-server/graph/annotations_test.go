package graph

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The annotation resolvers (annotations design D2): the REQ-ann.create
// rejection set with verbatim reasons, the update/delete surface, and the
// list query's loud unknown-run convention.

type fakeAnnotationStore struct {
	annotations []store.Annotation
	err         error
	// gotCreate records the last CreateAnnotation input (order-preservation
	// pins read it).
	gotCreate store.AnnotationCreate
}

func (f *fakeAnnotationStore) CreateAnnotation(_ context.Context, in store.AnnotationCreate) (store.Annotation, error) {
	if f.err != nil {
		return store.Annotation{}, f.err
	}
	f.gotCreate = in
	a := store.Annotation{
		ID:        uuid.New(),
		RunID:     in.RunID,
		ChannelID: in.ChannelID,
		TStart:    in.TStart,
		TEnd:      in.TEnd,
		Name:      in.Name,
		Metadata:  in.Metadata,
	}
	f.annotations = append(f.annotations, a)
	return a, nil
}

func (f *fakeAnnotationStore) UpdateAnnotation(_ context.Context, id uuid.UUID, up store.AnnotationUpdate) (store.Annotation, error) {
	if f.err != nil {
		return store.Annotation{}, f.err
	}
	for i := range f.annotations {
		if f.annotations[i].ID != id {
			continue
		}
		if up.Name != nil {
			f.annotations[i].Name = *up.Name
		}
		if up.Metadata != nil {
			f.annotations[i].Metadata = *up.Metadata
		}
		return f.annotations[i], nil
	}
	return store.Annotation{}, store.ErrNotFound
}

func (f *fakeAnnotationStore) DeleteAnnotation(_ context.Context, id uuid.UUID) error {
	if f.err != nil {
		return f.err
	}
	for i := range f.annotations {
		if f.annotations[i].ID == id {
			f.annotations = append(f.annotations[:i], f.annotations[i+1:]...)
			return nil
		}
	}
	return store.ErrNotFound
}

func (f *fakeAnnotationStore) ListAnnotations(_ context.Context, runID uuid.UUID) ([]store.Annotation, error) {
	if f.err != nil {
		return nil, f.err
	}
	var out []store.Annotation
	for _, a := range f.annotations {
		if a.RunID == runID {
			out = append(out, a)
		}
	}
	return out, nil
}

// annotationFixture wires a resolver with one run, one channel in it, and
// one channel in a second run (the cross-run rejection's subject).
func annotationFixture(t *testing.T) (*Resolver, *fakeRuns, *fakeChannelStore, *fakeAnnotationStore, uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	runs := &fakeRuns{}
	run, err := runs.CreateRun(context.Background(), "annot run", nil)
	if err != nil {
		t.Fatal(err)
	}
	other, err := runs.CreateRun(context.Background(), "other run", nil)
	if err != nil {
		t.Fatal(err)
	}
	channels := &fakeChannelStore{byRun: map[uuid.UUID][]store.TsChannel{}}
	inRun := store.TsChannel{ID: uuid.New(), RunID: run.ID, Name: "if_i"}
	otherRun := store.TsChannel{ID: uuid.New(), RunID: other.ID, Name: "elsewhere"}
	channels.byRun[run.ID] = []store.TsChannel{inRun}
	channels.byRun[other.ID] = []store.TsChannel{otherRun}
	ann := &fakeAnnotationStore{}
	r := &Resolver{
		RunStore:        runs,
		ChannelStore:    channels,
		AnnotationStore: ann,
	}
	return r, runs, channels, ann, run.ID, inRun.ID, otherRun.ID
}

func TestCreateAnnotationPointAndSpan(t *testing.T) {
	r, _, _, ann, runID, channelID, _ := annotationFixture(t)
	ctx := context.Background()

	// A point: no end, run-level (no channel).
	point, err := r.Mutation().CreateAnnotation(ctx, model.AnnotationInput{
		RunID: runID.String(),
		Start: "2026-12-10T08:00:00.123456Z",
		Name:  "max Q",
		Metadata: []*model.KeyValueInput{
			{Key: "phase", Value: "climb"},
			{Key: "note", Value: "pitch program"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if point.End != nil {
		t.Errorf("point end = %v, want nil", *point.End)
	}
	if point.ChannelID != nil {
		t.Errorf("run-level tag channel = %v, want nil", *point.ChannelID)
	}
	if len(point.Metadata) != 2 || point.Metadata[0].Key != "phase" || point.Metadata[1].Value != "pitch program" {
		t.Errorf("metadata = %+v, want insertion order preserved", point.Metadata)
	}
	// The anchor renders at the shared six-digit microsecond layout.
	if point.Start != "2026-12-10T08:00:00.123456Z" {
		t.Errorf("start = %q, want the six-digit UTC layout echo", point.Start)
	}

	// A span with a channel link: end set, channel echoed.
	end := "2026-12-10T08:05:00Z"
	span, err := r.Mutation().CreateAnnotation(ctx, model.AnnotationInput{
		RunID:     runID.String(),
		Start:     "2026-12-10T08:00:00Z",
		End:       &end,
		ChannelID: strPtr(channelID.String()),
		Name:      "maneuver window",
	})
	if err != nil {
		t.Fatal(err)
	}
	if span.End == nil || *span.End != "2026-12-10T08:05:00.000000Z" {
		t.Errorf("span end = %v, want the six-digit echo", span.End)
	}
	if span.ChannelID == nil || *span.ChannelID != channelID.String() {
		t.Errorf("span channel = %v, want %s", span.ChannelID, channelID)
	}
	if len(span.Metadata) != 0 {
		t.Errorf("absent metadata = %+v, want the empty list", span.Metadata)
	}
	if len(ann.annotations) != 2 {
		t.Errorf("stored %d tags, want 2", len(ann.annotations))
	}
}

func TestCreateAnnotationRejections(t *testing.T) {
	r, _, _, ann, runID, channelID, otherChannelID := annotationFixture(t)
	ctx := context.Background()

	cases := []struct {
		name  string
		input model.AnnotationInput
		want  string
	}{
		{
			name: "empty name",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "2026-12-10T08:00:00Z", Name: "   ",
			},
			want: "tag name must not be empty",
		},
		{
			name: "unparseable start",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "yesterday", Name: "x",
			},
			want: "invalid start: must be an RFC3339 timestamp",
		},
		{
			name: "unparseable end",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "2026-12-10T08:00:00Z",
				End: strPtr("not-a-time"), Name: "x",
			},
			want: "invalid end: must be an RFC3339 timestamp",
		},
		{
			name: "end before start",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "2026-12-10T09:00:00Z",
				End: strPtr("2026-12-10T08:00:00Z"), Name: "x",
			},
			want: "end must not be before start",
		},
		{
			name: "unknown run",
			input: model.AnnotationInput{
				RunID: uuid.New().String(), Start: "2026-12-10T08:00:00Z", Name: "x",
			},
			want: "run not found",
		},
		{
			name: "unknown channel",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "2026-12-10T08:00:00Z",
				ChannelID: strPtr(uuid.New().String()), Name: "x",
			},
			want: "channel not found",
		},
		{
			name: "channel from another run",
			input: model.AnnotationInput{
				RunID: runID.String(), Start: "2026-12-10T08:00:00Z",
				ChannelID: strPtr(otherChannelID.String()), Name: "x",
			},
			want: "channel not found",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := r.Mutation().CreateAnnotation(ctx, tc.input)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want %q", err, tc.want)
			}
		})
	}
	if len(ann.annotations) != 0 {
		t.Errorf("rejections stored %d tags, want 0", len(ann.annotations))
	}
	// The in-run channel is still linkable (the rejections above did not
	// poison it).
	if _, err := r.Mutation().CreateAnnotation(ctx, model.AnnotationInput{
		RunID: runID.String(), Start: "2026-12-10T08:00:00Z",
		ChannelID: strPtr(channelID.String()), Name: "ok",
	}); err != nil {
		t.Fatalf("valid create after rejections: %v", err)
	}
}

func TestUpdateAnnotationFields(t *testing.T) {
	r, _, _, ann, runID, _, _ := annotationFixture(t)
	ctx := context.Background()
	created, err := r.Mutation().CreateAnnotation(ctx, model.AnnotationInput{
		RunID: runID.String(), Start: "2026-12-10T08:00:00Z", Name: "old",
		Metadata: []*model.KeyValueInput{{Key: "a", Value: "1"}},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Name only: metadata keeps its value.
	renamed, err := r.Mutation().UpdateAnnotation(ctx, created.ID, strPtr("new"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if renamed.Name != "new" || len(renamed.Metadata) != 1 || renamed.Metadata[0].Value != "1" {
		t.Errorf("rename = %+v, want name changed, metadata kept", renamed)
	}

	// Metadata only: the name keeps its value; order is the input's.
	reMeta, err := r.Mutation().UpdateAnnotation(ctx, created.ID, nil,
		[]*model.KeyValueInput{{Key: "z", Value: "9"}, {Key: "a", Value: "2"}})
	if err != nil {
		t.Fatal(err)
	}
	if reMeta.Name != "new" || len(reMeta.Metadata) != 2 || reMeta.Metadata[0].Key != "z" {
		t.Errorf("metadata update = %+v, want name kept, order as given", reMeta)
	}

	// An empty name is rejected (the check constraint's twin).
	if _, err := r.Mutation().UpdateAnnotation(ctx, created.ID, strPtr("  "), nil); err == nil ||
		!strings.Contains(err.Error(), "must not be empty") {
		t.Errorf("empty-name update err = %v, want empty-name error", err)
	}

	// Unknown tag.
	if _, err := r.Mutation().UpdateAnnotation(ctx, uuid.New().String(), strPtr("x"), nil); err == nil ||
		!strings.Contains(err.Error(), "tag not found") {
		t.Errorf("unknown update err = %v, want tag-not-found", err)
	}
	if len(ann.annotations) != 1 {
		t.Errorf("stored %d tags, want 1", len(ann.annotations))
	}
}

func TestDeleteAnnotation(t *testing.T) {
	r, _, _, ann, runID, _, _ := annotationFixture(t)
	ctx := context.Background()
	created, err := r.Mutation().CreateAnnotation(ctx, model.AnnotationInput{
		RunID: runID.String(), Start: "2026-12-10T08:00:00Z", Name: "doomed",
	})
	if err != nil {
		t.Fatal(err)
	}
	ok, err := r.Mutation().DeleteAnnotation(ctx, created.ID)
	if err != nil || !ok {
		t.Fatalf("delete = (%v, %v), want (true, nil)", ok, err)
	}
	if len(ann.annotations) != 0 {
		t.Errorf("stored %d tags after delete, want 0", len(ann.annotations))
	}
	if _, err := r.Mutation().DeleteAnnotation(ctx, created.ID); err == nil ||
		!strings.Contains(err.Error(), "tag not found") {
		t.Errorf("second delete err = %v, want tag-not-found", err)
	}
}

func TestAnnotationsQueryOrderingAndUnknownRun(t *testing.T) {
	r, _, _, ann, runID, _, _ := annotationFixture(t)
	ctx := context.Background()
	// Seed out of order: the store's ORDER BY is pinned by the integration
	// test; the fake returns seed order, and the resolver passes it through.
	start := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	ann.annotations = []store.Annotation{
		{ID: uuid.New(), RunID: runID, TStart: start, Name: "b"},
		{ID: uuid.New(), RunID: runID, TStart: start.Add(-time.Hour), Name: "a"},
	}
	list, err := r.Query().Annotations(ctx, runID.String())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != ann.annotations[0].ID.String() {
		t.Errorf("list = %+v, want the store's order passed through", list)
	}

	if _, err := r.Query().Annotations(ctx, uuid.New().String()); err == nil ||
		!strings.Contains(err.Error(), "run not found") {
		t.Errorf("unknown-run err = %v, want run-not-found", err)
	}
	if _, err := r.Query().Annotations(ctx, "not-a-uuid"); err == nil ||
		!strings.Contains(err.Error(), "invalid runId") {
		t.Errorf("malformed err = %v, want invalid-runId", err)
	}
}

// TestAnnotationLifecycleOverGraphQL drives the real handler over the
// fakes: the wire shape (six-digit anchor echo, metadata as an ordered
// array of {key, value}, null end on a point) and the full
// create → list → update → delete cycle in one JSON round trip each.
func TestAnnotationLifecycleOverGraphQL(t *testing.T) {
	runs := &fakeRuns{}
	run, err := runs.CreateRun(context.Background(), "wire run", nil)
	if err != nil {
		t.Fatal(err)
	}
	ann := &fakeAnnotationStore{}
	r := &Resolver{RunStore: runs, AnnotationStore: ann}

	runID := run.ID.String()
	created := execGraphQL(t, r, `mutation {
		createAnnotation(input: {
			runId: "`+runID+`",
			start: "2026-12-10T08:00:00.500000Z",
			name: "wire tag",
			metadata: [{key: "phase", value: "climb"}, {key: "note", value: "x"}]
		}) {
			id runId start end name metadata { key value }
		}
	}`)["createAnnotation"].(map[string]any)

	if created["start"] != "2026-12-10T08:00:00.500000Z" {
		t.Errorf("wire start = %v, want the six-digit UTC echo", created["start"])
	}
	if created["end"] != nil {
		t.Errorf("wire end = %v, want null on a point", created["end"])
	}
	if created["runId"] != runID {
		t.Errorf("wire runId = %v, want %s", created["runId"], runID)
	}
	meta, ok := created["metadata"].([]any)
	if !ok || len(meta) != 2 {
		t.Fatalf("wire metadata = %v, want a 2-pair array", created["metadata"])
	}
	first := meta[0].(map[string]any)
	second := meta[1].(map[string]any)
	if first["key"] != "phase" || first["value"] != "climb" ||
		second["key"] != "note" || second["value"] != "x" {
		t.Errorf("wire metadata = %v, want insertion order", created["metadata"])
	}

	tagID := created["id"].(string)
	listed := execGraphQL(t, r, `query {
		annotations(runId: "`+runID+`") { id name }
	}`)["annotations"].([]any)
	if len(listed) != 1 {
		t.Fatalf("wire list = %v, want the created tag", listed)
	}

	updated := execGraphQL(t, r, `mutation {
		updateAnnotation(id: "`+tagID+`", name: "renamed") { name metadata { key } }
	}`)["updateAnnotation"].(map[string]any)
	if updated["name"] != "renamed" {
		t.Errorf("wire update name = %v, want renamed", updated["name"])
	}

	execGraphQL(t, r, `mutation { deleteAnnotation(id: "`+tagID+`") }`)
	emptied := execGraphQL(t, r, `query {
		annotations(runId: "`+runID+`") { id }
	}`)["annotations"].([]any)
	if len(emptied) != 0 {
		t.Errorf("wire list after delete = %v, want empty", emptied)
	}
}
