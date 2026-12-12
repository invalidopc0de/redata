package ingest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// ---- fakes ----

type fakeRuns struct {
	known map[uuid.UUID]bool
	err   error
}

func (f *fakeRuns) GetRun(_ context.Context, id uuid.UUID) (store.Run, error) {
	if f.err != nil {
		return store.Run{}, f.err
	}
	if f.known[id] {
		return store.Run{ID: id, Name: "run"}, nil
	}
	return store.Run{}, store.ErrNotFound
}

type fakeJobWrites struct {
	mu      sync.Mutex
	jobs    map[uuid.UUID]store.IngestJob
	byChunk map[uuid.UUID]uuid.UUID
	created []store.IngestJobCreate
	deleted []uuid.UUID
}

func newFakeJobWrites() *fakeJobWrites {
	return &fakeJobWrites{jobs: map[uuid.UUID]store.IngestJob{}, byChunk: map[uuid.UUID]uuid.UUID{}}
}

func (f *fakeJobWrites) CreateIngestJob(_ context.Context, in store.IngestJobCreate) (store.IngestJob, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = append(f.created, in)
	if in.ChunkID != nil {
		if jid, ok := f.byChunk[*in.ChunkID]; ok {
			return f.jobs[jid], false, nil
		}
	}
	job := store.IngestJob{
		ID: uuid.New(), RunID: in.RunID, Filename: in.Filename, SizeBytes: in.SizeBytes,
		Status: store.IngestStatusReceived, TimeColumn: in.TimeColumn,
		ChunkID: in.ChunkID, SessionID: in.SessionID,
	}
	f.jobs[job.ID] = job
	if in.ChunkID != nil {
		f.byChunk[*in.ChunkID] = job.ID
	}
	return job, true, nil
}

func (f *fakeJobWrites) GetIngestJobByChunkID(_ context.Context, chunkID uuid.UUID) (store.IngestJob, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if jid, ok := f.byChunk[chunkID]; ok {
		return f.jobs[jid], nil
	}
	return store.IngestJob{}, store.ErrNotFound
}

func (f *fakeJobWrites) DeleteIngestJob(_ context.Context, id uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.jobs[id]; !ok {
		return store.ErrNotFound
	}
	delete(f.jobs, id)
	f.deleted = append(f.deleted, id)
	return nil
}

// seed registers a job as if it already existed (dedup tests).
func (f *fakeJobWrites) seed(job store.IngestJob) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.jobs[job.ID] = job
	if job.ChunkID != nil {
		f.byChunk[*job.ChunkID] = job.ID
	}
}

func (f *fakeJobWrites) createCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.created)
}

func (f *fakeJobWrites) lastCreate() store.IngestJobCreate {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.created[len(f.created)-1]
}

type fakeSink struct {
	mu      sync.Mutex
	uploads map[string][]byte // key -> content
	err     error
}

func newFakeSink() *fakeSink {
	return &fakeSink{uploads: map[string][]byte{}}
}

func (f *fakeSink) PutUpload(_ context.Context, key string, r io.Reader, _ int64) error {
	if f.err != nil {
		return f.err
	}
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.uploads[key] = data
	return nil
}

func (f *fakeSink) content(key string) []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.uploads[key]
}

type fakeQueue struct {
	mu  sync.Mutex
	ids []uuid.UUID
}

func (f *fakeQueue) Enqueue(runID, jobID uuid.UUID) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ids = append(f.ids, jobID)
}

func (f *fakeQueue) drained() []uuid.UUID {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]uuid.UUID(nil), f.ids...)
}

// ---- harness ----

type uploadHarness struct {
	runs   *fakeRuns
	jobs   *fakeJobWrites
	caps   *fakeCaps
	sink   *fakeSink
	queue  *fakeQueue
	server *httptest.Server
}

// fakeCaps is the CapabilityResolver seam's test double: one canned
// resolution for every call (design.md: "Enforcement").
type fakeCaps struct {
	res store.Resolution
	err error
}

func (f *fakeCaps) ResolveCapabilities(_ context.Context, _ string, _ store.ObjectRef) (store.Resolution, error) {
	return f.res, f.err
}

// withTestSubject injects the subject the wall would have put on the
// request — the harness serves the handler directly, with no wall in
// front. The bootstrap subject keeps the RBAC check exempt, so the
// upload-journey tests stay about the upload journey.
func withTestSubject(subject string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(auth.WithSubject(r.Context(), subject)))
	})
}

func newUploadHarness(t *testing.T, maxBytes int64) *uploadHarness {
	t.Helper()
	h := &uploadHarness{
		runs:  &fakeRuns{known: map[uuid.UUID]bool{}},
		jobs:  newFakeJobWrites(),
		caps:  &fakeCaps{res: store.Resolution{FullAccess: true}},
		sink:  newFakeSink(),
		queue: &fakeQueue{},
	}
	handler := NewUploadHandler(h.runs, h.jobs, h.caps, h.sink, h.queue, maxBytes)
	mux := http.NewServeMux()
	mux.Handle("POST /api/v1/runs/{runId}/timeseries", withTestSubject(auth.BootstrapSubject, handler))
	h.server = httptest.NewServer(mux)
	t.Cleanup(h.server.Close)
	return h
}

func (h *uploadHarness) addRun() uuid.UUID {
	id := uuid.New()
	h.runs.known[id] = true
	return id
}

// upload sends a multipart request; fields are written before the file part
// (the documented client convention) unless fieldsLast is true.
func (h *uploadHarness) upload(t *testing.T, runID uuid.UUID, fields [][2]string, filename string, content []byte, fieldsLast bool) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	writeFields := func() {
		for _, f := range fields {
			if err := mw.WriteField(f[0], f[1]); err != nil {
				t.Fatalf("WriteField(%s): %v", f[0], err)
			}
		}
	}
	writeFile := func() {
		if filename == noFile {
			return
		}
		part, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatalf("CreateFormFile: %v", err)
		}
		if _, err := part.Write(content); err != nil {
			t.Fatalf("writing file part: %v", err)
		}
	}
	if fieldsLast {
		writeFile()
		writeFields()
	} else {
		writeFields()
		writeFile()
	}
	if err := mw.Close(); err != nil {
		t.Fatalf("closing multipart writer: %v", err)
	}

	req, err := http.NewRequest(http.MethodPost,
		h.server.URL+"/api/v1/runs/"+runID.String()+"/timeseries", &buf)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decoding response %q: %v", body, err)
	}
	return resp.StatusCode, decoded
}

// noFile is the filename sentinel for "no file part at all".
const noFile = "\x00no-file"

// parquetish is a fake parquet payload: right magic, arbitrary body. The
// pipeline never parses it in these tests (the sink is fake).
func parquetish(n int) []byte {
	content := append([]byte(parquetMagic), bytes.Repeat([]byte("x"), n)...)
	return content
}

// ---- tests ----

func TestUploadAccepted(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	chunkID, sessionID := uuid.New(), uuid.New()
	content := parquetish(64)

	status, body := h.upload(t, runID, [][2]string{
		{"timeColumn", "ts"},
		{"chunkId", chunkID.String()},
		{"sessionId", sessionID.String()},
	}, "chunk-0001.parquet", content, false)

	if status != http.StatusAccepted {
		t.Fatalf("status = %d, want 202 (body %v)", status, body)
	}
	if body["status"] != "received" {
		t.Errorf("status field = %v, want received", body["status"])
	}
	jobID, err := uuid.Parse(body["id"].(string))
	if err != nil {
		t.Fatalf("response id %v: %v", body["id"], err)
	}

	in := h.jobs.lastCreate()
	if in.RunID != runID || in.Filename != "chunk-0001.parquet" || in.SizeBytes != int64(len(content)) {
		t.Errorf("CreateIngestJob input = %+v", in)
	}
	if in.TimeColumn == nil || *in.TimeColumn != "ts" {
		t.Errorf("timeColumn = %v, want ts", in.TimeColumn)
	}
	if in.ChunkID == nil || *in.ChunkID != chunkID {
		t.Errorf("chunkId = %v, want %v", in.ChunkID, chunkID)
	}
	if in.SessionID == nil || *in.SessionID != sessionID {
		t.Errorf("sessionId = %v, want %v", in.SessionID, sessionID)
	}

	if got := h.sink.content(UploadKey(jobID)); !bytes.Equal(got, content) {
		t.Errorf("staged content = %q, want the uploaded bytes (magic intact)", got)
	}
	if ids := h.queue.drained(); len(ids) != 1 || ids[0] != jobID {
		t.Errorf("enqueued = %v, want [%v]", ids, jobID)
	}
}

func TestUploadEarlyChunkDedup(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	chunkID := uuid.New()
	existing := store.IngestJob{ID: uuid.New(), RunID: runID, ChunkID: &chunkID, Status: store.IngestStatusComplete}
	h.jobs.seed(existing)

	// Fields first (convention): the handler must short-circuit before
	// spilling or staging anything.
	status, body := h.upload(t, runID, [][2]string{{"chunkId", chunkID.String()}},
		"chunk.parquet", parquetish(32), false)

	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %v)", status, body)
	}
	if body["id"] != existing.ID.String() {
		t.Errorf("id = %v, want the existing job %v", body["id"], existing.ID)
	}
	if h.jobs.createCount() != 0 {
		t.Error("created a job despite a known chunkId")
	}
	if len(h.sink.uploads) != 0 {
		t.Error("staged bytes despite a known chunkId")
	}
	if len(h.queue.drained()) != 0 {
		t.Error("enqueued despite a known chunkId")
	}
}

func TestUploadDedupWhenFieldsFollowFile(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	chunkID := uuid.New()
	existing := store.IngestJob{ID: uuid.New(), RunID: runID, ChunkID: &chunkID, Status: store.IngestStatusComplete}
	h.jobs.seed(existing)

	// Non-conventional ordering: early dedup cannot fire, but CreateIngestJob
	// still dedups — the response is 200 with the existing job and nothing
	// is staged or enqueued.
	status, body := h.upload(t, runID, [][2]string{{"chunkId", chunkID.String()}},
		"chunk.parquet", parquetish(32), true)

	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body %v)", status, body)
	}
	if body["id"] != existing.ID.String() {
		t.Errorf("id = %v, want the existing job %v", body["id"], existing.ID)
	}
	if len(h.sink.uploads) != 0 || len(h.queue.drained()) != 0 {
		t.Error("staged/enqueued work for a deduped chunk")
	}
}

func TestUploadErrorPaths(t *testing.T) {
	t.Run("unknown run", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		status, body := h.upload(t, uuid.New(), nil, "f.parquet", parquetish(8), false)
		if status != http.StatusNotFound || body["error"] == nil {
			t.Errorf("status/body = %d/%v, want 404", status, body)
		}
	})
	t.Run("invalid run id", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		req, _ := http.NewRequest(http.MethodPost, h.server.URL+"/api/v1/runs/not-a-uuid/timeseries",
			strings.NewReader(""))
		req.Header.Set("Content-Type", "multipart/form-data; boundary=x")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", resp.StatusCode)
		}
	})
	t.Run("not parquet", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		runID := h.addRun()
		status, body := h.upload(t, runID, nil, "f.csv", []byte("timestamp,thrust\n1,2\n"), false)
		if status != http.StatusBadRequest ||
			!strings.Contains(body["error"].(string), parquetMagic) {
			t.Errorf("status/body = %d/%v, want 400 mentioning PAR1", status, body)
		}
		if h.jobs.createCount() != 0 {
			t.Error("created a job for a non-parquet file")
		}
	})
	t.Run("missing file part", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		runID := h.addRun()
		status, _ := h.upload(t, runID, [][2]string{{"chunkId", uuid.New().String()}}, noFile, nil, false)
		if status != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", status)
		}
	})
	t.Run("too large", func(t *testing.T) {
		h := newUploadHarness(t, 8) // cap: PAR1 + 4 bytes
		runID := h.addRun()
		status, body := h.upload(t, runID, nil, "big.parquet", parquetish(64), false)
		if status != http.StatusRequestEntityTooLarge || body["error"] == nil {
			t.Errorf("status/body = %d/%v, want 413", status, body)
		}
		if h.jobs.createCount() != 0 || len(h.sink.uploads) != 0 {
			t.Error("work happened for an oversized upload")
		}
	})
	t.Run("invalid chunkId", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		runID := h.addRun()
		status, _ := h.upload(t, runID, [][2]string{{"chunkId", "not-a-uuid"}}, "f.parquet", parquetish(8), false)
		if status != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", status)
		}
	})
	t.Run("non-multipart content type", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		runID := h.addRun()
		req, _ := http.NewRequest(http.MethodPost,
			h.server.URL+"/api/v1/runs/"+runID.String()+"/timeseries", strings.NewReader("x"))
		req.Header.Set("Content-Type", "text/plain")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", resp.StatusCode)
		}
	})
	t.Run("wrong method", func(t *testing.T) {
		h := newUploadHarness(t, 1<<20)
		req, _ := http.NewRequest(http.MethodGet,
			h.server.URL+"/api/v1/runs/"+uuid.New().String()+"/timeseries", nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("Do: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusMethodNotAllowed {
			t.Errorf("status = %d, want 405", resp.StatusCode)
		}
	})
}

func TestUploadStagingFailureRollsBack(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	h.sink.err = errors.New("seaweedfs unavailable")
	runID := h.addRun()

	status, body := h.upload(t, runID, nil, "f.parquet", parquetish(16), false)
	if status != http.StatusBadGateway || body["error"] == nil {
		t.Fatalf("status/body = %d/%v, want 502", status, body)
	}
	if len(h.jobs.deleted) != 1 {
		t.Errorf("deleted = %v, want the rolled-back job", h.jobs.deleted)
	}
	if len(h.queue.drained()) != 0 {
		t.Error("enqueued a job whose file never staged")
	}
}

func TestUploadFilenameSanitized(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()

	if status, _ := h.upload(t, runID, nil, "../../etc/evil.parquet", parquetish(8), false); status != http.StatusAccepted {
		t.Fatalf("status = %d, want 202", status)
	}
	if got := h.jobs.lastCreate().Filename; got != "evil.parquet" {
		t.Errorf("filename = %q, want basename evil.parquet", got)
	}

	if status, _ := h.upload(t, runID, nil, "", parquetish(8), false); status != http.StatusAccepted {
		t.Fatalf("status = %d, want 202", status)
	}
	if got := h.jobs.lastCreate().Filename; got != "upload.parquet" {
		t.Errorf("empty filename = %q, want upload.parquet default", got)
	}
}

func TestSafeFilename(t *testing.T) {
	tests := []struct{ in, want string }{
		{"chunk-1.parquet", "chunk-1.parquet"},
		{"../../etc/passwd", "passwd"},
		{"", "upload.parquet"},
		{"   ", "upload.parquet"},
		{"/", "upload.parquet"},
	}
	for _, tt := range tests {
		if got := safeFilename(tt.in); got != tt.want {
			t.Errorf("safeFilename(%q) = %q, want %q", tt.in, got, tt.want)
		}
	}
	long := strings.Repeat("a", 300) + ".parquet"
	if got := safeFilename(long); len([]rune(got)) != maxFilenameRunes {
		t.Errorf("long filename = %d runes, want %d", len([]rune(got)), maxFilenameRunes)
	}
}

func TestUnavailableHandler(t *testing.T) {
	h := UnavailableHandler(errors.New("trino.url missing"))
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	resp, err := http.Get(srv.URL + "/api/v1/runs/x/timeseries")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503", resp.StatusCode)
	}
	var decoded map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&decoded)
	if !strings.Contains(decoded["error"].(string), "trino.url missing") {
		t.Errorf("error = %v, want the config reason", decoded["error"])
	}
}

// TestUploadCrossRunChunkConflict covers R-3 (review round 1): a chunkId
// belonging to a different run is a client error (409), not a dedup hit —
// returning the other run's job would silently drop this run's data.
func TestUploadCrossRunChunkConflict(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	otherRun := h.addRun()
	chunkID := uuid.New()
	h.jobs.seed(store.IngestJob{
		ID: uuid.New(), RunID: otherRun, ChunkID: &chunkID,
		Status: store.IngestStatusComplete,
	})

	status, body := h.upload(t, runID, [][2]string{{"chunkId", chunkID.String()}},
		"chunk.parquet", parquetish(32), false)

	if status != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (body %v)", status, body)
	}
	if len(h.sink.uploads) != 0 {
		t.Error("staged bytes despite the chunkId conflict")
	}
	if len(h.queue.drained()) != 0 {
		t.Error("enqueued despite the chunkId conflict")
	}
}

// TestUploadTooManyFields covers R-7 (review round 1): field parts are
// capped in count and total bytes — the fields map must stay bounded
// (REQ-perf.bounded-memory).
func TestUploadTooManyFields(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	fields := make([][2]string, 0, maxFieldParts+1)
	for i := 0; i <= maxFieldParts; i++ {
		fields = append(fields, [2]string{fmt.Sprintf("field%d", i), "x"})
	}
	status, body := h.upload(t, runID, fields, "chunk.parquet", parquetish(32), false)
	if status != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (body %v)", status, body)
	}
}

// TestUploadFieldBytesCap covers the total-bytes half of R-7's cap
// (round-2 review gap): 17 fields of ~4 KiB each exceed the 64 KiB total
// while staying under the 64-part count — the byte bound must hold on its
// own.
func TestUploadFieldBytesCap(t *testing.T) {
	h := newUploadHarness(t, 1<<20)
	runID := h.addRun()
	value := strings.Repeat("x", 4000)
	fields := make([][2]string, 0, 17)
	for i := 0; i < 17; i++ {
		fields = append(fields, [2]string{fmt.Sprintf("field%d", i), value})
	}
	status, body := h.upload(t, runID, fields, "chunk.parquet", parquetish(32), false)
	if status != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 (body %v)", status, body)
	}
}

// TestAuthorizeUpload pins the REST surface's RBAC (v5 design.md): an
// upload is an uploader-tier write on the run (the confirmed mapping);
// the reason names the system; the bootstrap subject is exempt; a run
// with no system has no tags and resolves to nothing.
func TestAuthorizeUpload(t *testing.T) {
	sysID := uuid.New()
	run := store.Run{System: &store.System{ID: sysID, Name: "launch pad"}}
	ungrouped := store.Run{}

	cases := []struct {
		name       string
		res        store.Resolution
		subject    string
		target     store.Run
		wantStatus int
		wantReason string
	}{
		{
			name:       "a subject with no tiers is refused with the reason",
			res:        store.Resolution{Subject: "alice"},
			subject:    "alice",
			target:     run,
			wantStatus: http.StatusForbidden,
			wantReason: `uploading to a run requires the uploader tier on system "launch pad"`,
		},
		{
			name: "an uploader-tier subject passes",
			res: store.Resolution{
				Subject:      "alice",
				Tiers:        map[store.Tier]bool{store.TierUploader: true},
				Capabilities: map[store.Capability]bool{store.CapIngestPush: true},
			},
			subject:    "alice",
			target:     run,
			wantStatus: 0,
		},
		{
			name:       "the bootstrap subject is exempt",
			res:        store.Resolution{Subject: auth.BootstrapSubject},
			subject:    auth.BootstrapSubject,
			target:     run,
			wantStatus: 0,
		},
		{
			name:       "a system-less run has no tags and is refused",
			res:        store.Resolution{Subject: "alice"},
			subject:    "alice",
			target:     ungrouped,
			wantStatus: http.StatusForbidden,
			wantReason: "uploading to a run requires the uploader tier instance-wide",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &UploadHandler{caps: &fakeCaps{res: tc.res}}
			req := httptest.NewRequest("POST", "/api/v1/runs/x/timeseries", nil)
			req = req.WithContext(auth.WithSubject(req.Context(), tc.subject))
			status, reason := h.authorizeUpload(req, tc.target)
			if status != tc.wantStatus {
				t.Fatalf("status = %d, want %d (reason %q)", status, tc.wantStatus, reason)
			}
			if tc.wantReason != "" && reason != tc.wantReason {
				t.Errorf("reason = %q, want %q", reason, tc.wantReason)
			}
		})
	}
}
