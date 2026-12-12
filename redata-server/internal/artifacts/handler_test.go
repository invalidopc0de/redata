package artifacts

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// ---- fakes ----

// fakeRuns is the run-existence seam's test double: one known run, with
// or without a system (the scope phrase's input).
type fakeRuns struct {
	id     uuid.UUID
	system *store.System
}

func (f *fakeRuns) GetRun(_ context.Context, id uuid.UUID) (store.Run, error) {
	if id != f.id {
		return store.Run{}, store.ErrNotFound
	}
	return store.Run{ID: id, Name: "run", System: f.system}, nil
}

// fakeCaps is the RBAC seam's test double: a canned resolution per
// subject — the gates consume the union (design.md: "Enforcement").
type fakeCaps struct {
	res map[string]store.Resolution
	err error
}

func (f *fakeCaps) ResolveCapabilities(_ context.Context, subject string, _ store.ObjectRef) (store.Resolution, error) {
	if f.err != nil {
		return store.Resolution{}, f.err
	}
	return f.res[subject], nil
}

// capsFor builds the canned resolution: the subject holds the given
// capabilities and tiers.
func capsFor(subject string, caps []store.Capability, tiers []store.Tier) store.Resolution {
	res := store.Resolution{
		Subject:      subject,
		Tiers:        map[store.Tier]bool{},
		Capabilities: map[store.Capability]bool{},
	}
	for _, c := range caps {
		res.Capabilities[c] = true
	}
	for _, t := range tiers {
		res.Tiers[t] = true
	}
	return res
}

type fakeArtifactWrites struct {
	mu      sync.Mutex
	rows    map[uuid.UUID]store.Artifact
	deleted []uuid.UUID
	fail    bool
}

func newFakeArtifactWrites() *fakeArtifactWrites {
	return &fakeArtifactWrites{rows: map[uuid.UUID]store.Artifact{}}
}

func (f *fakeArtifactWrites) CreateArtifact(_ context.Context, in store.ArtifactCreate) (store.Artifact, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail {
		return store.Artifact{}, io.ErrUnexpectedEOF
	}
	row := store.Artifact{
		ID:          in.ID,
		RunID:       in.RunID,
		Name:        in.Name,
		SizeBytes:   in.SizeBytes,
		SHA256:      in.SHA256,
		ContentType: in.ContentType,
		UploadedBy:  in.UploadedBy,
		StorageKey:  in.StorageKey,
	}
	f.rows[row.ID] = row
	return row, nil
}

func (f *fakeArtifactWrites) GetArtifact(_ context.Context, id uuid.UUID) (store.Artifact, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	row, ok := f.rows[id]
	if !ok {
		return store.Artifact{}, store.ErrNotFound
	}
	return row, nil
}

func (f *fakeArtifactWrites) DeleteArtifact(_ context.Context, id uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, id)
	delete(f.rows, id)
	return nil
}

type fakeSink struct {
	mu      sync.Mutex
	content map[string][]byte
	types   map[string]string
	putErr  error
	getErr  error
}

func newFakeSink() *fakeSink {
	return &fakeSink{content: map[string][]byte{}, types: map[string]string{}}
}

func (f *fakeSink) PutArtifact(_ context.Context, key string, r io.Reader, _ int64, contentType *string) error {
	if f.putErr != nil {
		return f.putErr
	}
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	f.content[key] = data
	if contentType != nil {
		f.types[key] = *contentType
	}
	return nil
}

func (f *fakeSink) GetArtifact(_ context.Context, key string) (io.ReadCloser, error) {
	if f.getErr != nil {
		return nil, f.getErr
	}
	data, ok := f.content[key]
	if !ok {
		return nil, io.ErrUnexpectedEOF
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (f *fakeSink) RemoveArtifact(_ context.Context, key string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.content, key)
	return nil
}

// ---- harness ----

type harness struct {
	runs     *fakeRuns
	caps     *fakeCaps
	writes   *fakeArtifactWrites
	sink     *fakeSink
	server   *httptest.Server
	mux      *http.ServeMux
	handler  *Handler
	runID    uuid.UUID
	maxBytes int64
}

const systemName = "pathfinder"

// newHarness serves the handler behind the three REST patterns with the
// wall's subject injection in front (the harness has no wall).
func newHarness(t *testing.T, subject string, maxBytes int64) *harness {
	t.Helper()
	runID := uuid.New()
	h := &harness{
		runs: &fakeRuns{
			id:     runID,
			system: &store.System{ID: uuid.New(), Name: systemName},
		},
		caps:     &fakeCaps{res: map[string]store.Resolution{}},
		writes:   newFakeArtifactWrites(),
		sink:     newFakeSink(),
		runID:    runID,
		maxBytes: maxBytes,
	}
	h.handler = NewHandler(h.runs, h.caps, h.writes, h.sink, maxBytes)
	handler := h.handler
	mux := http.NewServeMux()
	h.mux = mux
	wrapped := withTestSubject(subject, handler)
	mux.Handle("POST /api/v1/artifacts/{runId}", wrapped)
	mux.Handle("GET /api/v1/artifacts/{id}", wrapped)
	mux.Handle("DELETE /api/v1/artifacts/{id}", wrapped)
	h.server = httptest.NewServer(mux)
	t.Cleanup(h.server.Close)
	return h
}

func withTestSubject(subject string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r.WithContext(auth.WithSubject(r.Context(), subject)))
	})
}

// multipartBody builds a one-file multipart body the way a browser's
// upload input sends it, with an explicit part content type (the stored
// type is the part's, and the pin needs a deterministic one).
func multipartBody(t *testing.T, filename string, contentType string, content []byte) (*bytes.Buffer, string) {
	t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreatePart(map[string][]string{
		"Content-Disposition": {`form-data; name="file"; filename="` + filename + `"`},
		"Content-Type":        {contentType},
	})
	if err != nil {
		t.Fatalf("creating file part: %v", err)
	}
	if _, err := part.Write(content); err != nil {
		t.Fatalf("writing file part: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("closing multipart writer: %v", err)
	}
	return &buf, writer.FormDataContentType()
}

func sha256Hex(t *testing.T, content []byte) string {
	t.Helper()
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:])
}

// ---- upload ----

func TestUploadStoresBytesThenRow(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)
	content := []byte("flight report, rev 6\n")
	buf, contentType := multipartBody(t, "report.txt", "text/plain", content)

	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusCreated {
		t.Fatalf("POST upload = %d %s, want 201", w.Code, w.Body.String())
	}
	var body artifactResponse
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decoding response: %v", err)
	}
	if body.Name != "report.txt" || body.SizeBytes != int64(len(content)) {
		t.Errorf("response row = %+v, want name report.txt size %d", body, len(content))
	}
	if body.SHA256 != sha256Hex(t, content) {
		t.Errorf("sha256 = %s, want %s", body.SHA256, sha256Hex(t, content))
	}
	if body.ContentType == nil || *body.ContentType != "text/plain" {
		t.Errorf("stored content type = %v, want the part's text/plain", body.ContentType)
	}

	id, err := uuid.Parse(body.ID)
	if err != nil {
		t.Fatalf("parsing artifact id: %v", err)
	}
	if got := h.sink.content[ingest.ArtifactKey(id)]; !bytes.Equal(got, content) {
		t.Errorf("stored bytes = %q, want %q", got, content)
	}
	row, err := h.writes.GetArtifact(context.Background(), id)
	if err != nil {
		t.Fatalf("loading row: %v", err)
	}
	if row.RunID != h.runID || row.UploadedBy != auth.BootstrapSubject {
		t.Errorf("row = %+v, want run %v uploaded by %s", row, h.runID, auth.BootstrapSubject)
	}
}

func TestUploadRefusesOverCapBeforeBuffering(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 16)
	// The body is over the cap AND declared over it: the Content-Length
	// check must refuse before a byte is read (D5).
	buf, contentType := multipartBody(t, "big.bin", "application/octet-stream", bytes.Repeat([]byte("x"), 4096))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("POST over cap = %d, want 413", w.Code)
	}
	var body jsonError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decoding error: %v", err)
	}
	if want := "upload exceeds 16 bytes"; body.Error != want {
		t.Errorf("reason = %q, want %q", body.Error, want)
	}
	if len(h.writes.rows) != 0 || len(h.sink.content) != 0 {
		t.Errorf("over-cap upload left state behind: rows %d, bytes %d",
			len(h.writes.rows), len(h.sink.content))
	}
}

func TestUploadRefusesOverCapWhileStreaming(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 16)
	buf, contentType := multipartBody(t, "big.bin", "application/octet-stream", bytes.Repeat([]byte("x"), 4096))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	// Chunked framing: no Content-Length, so the Content-Length check
	// cannot fire and the streaming guard must (D5).
	req.ContentLength = -1
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("POST chunked over cap = %d, want 413", w.Code)
	}
	if len(h.writes.rows) != 0 {
		t.Errorf("over-cap streaming upload left a row behind")
	}
}

func TestUploadRequiresUploaderTier(t *testing.T) {
	h := newHarness(t, "viewer-subject", 1<<20)
	// A viewer-tier subject: reads past the wall, no upload capability.
	h.caps.res["viewer-subject"] = capsFor("viewer-subject", nil, []store.Tier{store.TierViewer})
	buf, contentType := multipartBody(t, "report.txt", "text/plain", []byte("hi"))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusForbidden {
		t.Fatalf("POST as viewer = %d, want 403", w.Code)
	}
	var body jsonError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decoding error: %v", err)
	}
	if !strings.Contains(body.Error, "uploader tier") || !strings.Contains(body.Error, systemName) {
		t.Errorf("reason = %q, want the uploader tier and the system name", body.Error)
	}
}

func TestUploadUnknownRunIsNotFound(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)
	buf, contentType := multipartBody(t, "report.txt", "text/plain", []byte("hi"))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+uuid.New().String(), buf)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Fatalf("POST to unknown run = %d, want 404", w.Code)
	}
}

func TestUploadRejectsMissingAndMultipleFileParts(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)

	var single bytes.Buffer
	writer := multipart.NewWriter(&single)
	_ = writer.WriteField("note", "no file here")
	_ = writer.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), &single)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("POST without a file part = %d, want 400", w.Code)
	}

	var dual bytes.Buffer
	writer = multipart.NewWriter(&dual)
	p1, _ := writer.CreateFormFile("file", "a.txt")
	_, _ = p1.Write([]byte("a"))
	p2, _ := writer.CreateFormFile("file", "b.txt")
	_, _ = p2.Write([]byte("b"))
	_ = writer.Close()
	req = httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), &dual)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	w = httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("POST with two file parts = %d, want 400", w.Code)
	}
}

func TestUploadStagingFailureLeavesNoRow(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)
	h.sink.putErr = io.ErrUnexpectedEOF
	buf, contentType := multipartBody(t, "report.txt", "text/plain", []byte("hi"))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusBadGateway {
		t.Fatalf("POST with failing sink = %d, want 502", w.Code)
	}
	if len(h.writes.rows) != 0 {
		t.Errorf("a staging failure must not leave a row behind")
	}
}

// ---- download ----

func TestDownloadStreamsBytesWithTheOriginalName(t *testing.T) {
	h := newHarness(t, "author-subject", 1<<20)
	h.caps.res["author-subject"] = capsFor("author-subject", []store.Capability{store.CapUploadArtifact}, nil)
	content := []byte("a,b,c\n1,2,3\n")

	// Upload as the bootstrap subject, then download as a plain viewer:
	// reads are open past the wall (D3).
	buf, contentType := multipartBody(t, "hitl-window.csv", "text/csv", content)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	up := httptest.NewRecorder()
	h.mux.ServeHTTP(up, req)
	if up.Code != http.StatusCreated {
		t.Fatalf("setup upload = %d %s", up.Code, up.Body.String())
	}
	var row artifactResponse
	_ = json.Unmarshal(up.Body.Bytes(), &row)

	req = httptest.NewRequest(http.MethodGet, "/api/v1/artifacts/"+row.ID, nil)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("GET download = %d, want 200", w.Code)
	}
	if !bytes.Equal(w.Body.Bytes(), content) {
		t.Errorf("downloaded bytes = %q, want %q", w.Body.Bytes(), content)
	}
	if cd := w.Header().Get("Content-Disposition"); !strings.Contains(cd, "hitl-window.csv") {
		t.Errorf("content-disposition = %q, want the original filename", cd)
	}
	if ct := w.Header().Get("Content-Type"); ct != "text/csv" {
		t.Errorf("content-type = %q, want the stored text/csv", ct)
	}
	if w.Header().Get("Content-Length") != "12" {
		t.Errorf("content-length = %q, want 12", w.Header().Get("Content-Length"))
	}
}

func TestDownloadUnknownIsNotFound(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/artifacts/"+uuid.New().String(), nil)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("GET unknown artifact = %d, want 404", w.Code)
	}
}

// ---- delete ----

func TestDeleteIsUploaderOrAdmin(t *testing.T) {
	// The harness's subject uploads, so it is the uploader.
	h := newHarness(t, "author-subject", 1<<20)
	h.caps.res["author-subject"] = capsFor("author-subject", []store.Capability{store.CapUploadArtifact}, nil)
	h.caps.res["admin-subject"] = capsFor("admin-subject", nil, []store.Tier{store.TierAdmin})
	h.caps.res["stranger-subject"] = capsFor("stranger-subject", nil, nil)
	buf, contentType := multipartBody(t, "report.txt", "text/plain", []byte("hi"))
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/"+h.runID.String(), buf)
	req.Header.Set("Content-Type", contentType)
	up := httptest.NewRecorder()
	h.mux.ServeHTTP(up, req)
	var row artifactResponse
	_ = json.Unmarshal(up.Body.Bytes(), &row)
	artifact := h.writes.rows[mustParse(t, row.ID)]
	run := store.Run{ID: h.runID, System: h.runs.system}

	// The gate: the uploader always; admins on the run's system; nobody
	// else — and the stranger's reason names both paths.
	if status, _ := h.handler.authorizeDelete(context.Background(), "author-subject", run, artifact); status != 0 {
		t.Errorf("author delete = %d, want granted", status)
	}
	if status, _ := h.handler.authorizeDelete(context.Background(), "admin-subject", run, artifact); status != 0 {
		t.Errorf("admin delete = %d, want granted", status)
	}
	status, reason := h.handler.authorizeDelete(context.Background(), "stranger-subject", run, artifact)
	if status != http.StatusForbidden {
		t.Errorf("stranger delete = %d, want 403", status)
	}
	if !strings.Contains(reason, "uploader") || !strings.Contains(reason, systemName) {
		t.Errorf("reason = %q, want the uploader-or-admin paths and the system", reason)
	}

	// The uploader's own DELETE succeeds end to end and takes the bytes
	// with the row.
	req = httptest.NewRequest(http.MethodDelete, "/api/v1/artifacts/"+row.ID, nil)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("DELETE as uploader = %d %s, want 204", w.Code, w.Body.String())
	}
	if len(h.sink.content) != 0 {
		t.Errorf("delete left the bytes behind")
	}
	if len(h.writes.rows) != 0 {
		t.Errorf("delete left the row behind")
	}
}

func mustParse(t *testing.T, s string) uuid.UUID {
	t.Helper()
	id, err := uuid.Parse(s)
	if err != nil {
		t.Fatalf("parsing uuid %q: %v", s, err)
	}
	return id
}

func TestDeleteUnknownIsNotFound(t *testing.T) {
	h := newHarness(t, auth.BootstrapSubject, 1<<20)
	req := httptest.NewRequest(http.MethodDelete, "/api/v1/artifacts/"+uuid.New().String(), nil)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != http.StatusNotFound {
		t.Fatalf("DELETE unknown artifact = %d, want 404", w.Code)
	}
}

func TestUnavailableHandlerSaysWhy(t *testing.T) {
	h := UnavailableHandler(io.ErrClosedPipe)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/artifacts/x", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("UnavailableHandler = %d, want 503", w.Code)
	}
	if !strings.Contains(w.Body.String(), "artifacts storage not configured") {
		t.Errorf("body = %s, want the not-configured reason", w.Body.String())
	}
}
