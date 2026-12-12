// Package artifacts implements the artifacts slice (design D1-D5): the
// REST surface over the object store — multipart upload, streaming
// download, delete — and the role gates (D3). The metadata row lives in
// Postgres (the store's ArtifactStore); the bytes live in the object
// store's artifacts bucket. Upload is REST because binary does not belong
// in the GraphQL body (D2, the timeseries precedent); the list query is
// GraphQL (graph/artifacts.go).
package artifacts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/ingest"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// maxFieldBytes bounds the drain of non-file multipart parts (they are
// tiny; the cap just keeps a hostile part from being buffered whole).
const maxFieldBytes = 4096

// maxFilenameRunes matches the varchar(255) filename column.
const maxFilenameRunes = 255

// errUploadTooLarge aborts the streaming copy when the size cap is hit
// (D5's streaming guard; the Content-Length check is the loud-and-early
// half).
var errUploadTooLarge = errors.New("upload exceeds limit")

// RunLookup is the run-existence check the upload handler needs.
type RunLookup interface {
	GetRun(ctx context.Context, id uuid.UUID) (store.Run, error)
}

// CapabilityResolver is the RBAC seam the gates need (v5 design.md:
// "Enforcement"): the union resolution — the subject's roles meet the
// object's tags' tier grants. The store's RbacStore satisfies it.
type CapabilityResolver interface {
	ResolveCapabilities(ctx context.Context, subject string, ref store.ObjectRef) (store.Resolution, error)
}

// ArtifactWrites is the metadata-store slice the handlers need.
type ArtifactWrites interface {
	CreateArtifact(ctx context.Context, in store.ArtifactCreate) (store.Artifact, error)
	GetArtifact(ctx context.Context, id uuid.UUID) (store.Artifact, error)
	DeleteArtifact(ctx context.Context, id uuid.UUID) error
}

// ArtifactSink stores, streams, and removes the bytes.
type ArtifactSink interface {
	PutArtifact(ctx context.Context, key string, r io.Reader, size int64, contentType *string) error
	GetArtifact(ctx context.Context, key string) (io.ReadCloser, error)
	RemoveArtifact(ctx context.Context, key string) error
}

// resolveArtifactCapabilities is the single seam the gates enforce
// through: the caller's union on the run, via the store's
// ResolveCapabilities — the v5 resolution (design.md: "Enforcement")
// behind one method. The run is the resolution object: its own tags,
// then its system's, then its group ancestors'. The RBAC redesign
// swapped THIS function and only this function; the upload and delete
// gates below name their action and tier and never touch resolution
// themselves.
func resolveArtifactCapabilities(
	ctx context.Context,
	caps CapabilityResolver,
	subject string,
	run store.Run,
) (store.Resolution, error) {
	return caps.ResolveCapabilities(ctx, subject, store.ObjectRef{Type: store.ObjectRun, ID: run.ID})
}

// scopePhrase names the scope a rejection is about, the same shape the
// GraphQL surface's reasons carry (the UI surfaces reasons verbatim).
func scopePhrase(run store.Run) string {
	if run.System == nil {
		return " instance-wide"
	}
	return fmt.Sprintf(" on system %q", run.System.Name)
}

// Handler serves the artifacts REST surface (D2/D3):
//
//	POST   /api/v1/artifacts/{runId}  multipart upload (one file)
//	GET    /api/v1/artifacts/{id}     streaming download
//	DELETE /api/v1/artifacts/{id}     delete (uploader or admin)
//
// The wall guarantees a subject on these paths; the gates re-check it so
// the handler stays testable without the middleware. Upload writes the
// metadata row only after the bytes are in the object store, so a row
// never exists without bytes (D1/D2).
type Handler struct {
	runs      RunLookup
	caps      CapabilityResolver
	artifacts ArtifactWrites
	sink      ArtifactSink
	maxBytes  int64
	tempDir   string // "" = os.TempDir()
}

// NewHandler builds the handler; maxBytes <= 0 disables the cap (not
// recommended).
func NewHandler(runs RunLookup, caps CapabilityResolver, artifacts ArtifactWrites, sink ArtifactSink, maxBytes int64) *Handler {
	return &Handler{
		runs:      runs,
		caps:      caps,
		artifacts: artifacts,
		sink:      sink,
		maxBytes:  maxBytes,
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		h.upload(w, r)
	case http.MethodGet:
		h.download(w, r)
	case http.MethodDelete:
		h.delete(w, r)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// upload receives one multipart file: streamed to a temp file under the
// cap while hashing, staged to the object store, then the row. 201 answers
// with the artifact's metadata.
func (h *Handler) upload(w http.ResponseWriter, r *http.Request) {
	runID, err := uuid.Parse(r.PathValue("runId"))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid run id")
		return
	}
	run, err := h.runs.GetRun(r.Context(), runID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "run not found")
		} else {
			log.Printf("redata-server: checking run %v: %v", runID, err)
			writeJSONError(w, http.StatusInternalServerError, "run lookup failed")
		}
		return
	}
	subject, ok := auth.SubjectFromContext(r.Context())
	if !ok {
		writeJSONError(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	// The artifact upload gate (the confirmed mapping: upload artifacts
	// belongs to the uploader tier). The bootstrap subject is exempt by
	// construction (the dev stack's headless credential).
	if subject != auth.BootstrapSubject {
		if status, reason := h.authorizeUpload(r.Context(), subject, run); status != 0 {
			writeJSONError(w, status, reason)
			return
		}
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		writeJSONError(w, http.StatusBadRequest, "expected multipart/form-data with a 'file' part")
		return
	}
	// D5, the loud-and-early half: refuse before the body is buffered.
	if h.maxBytes > 0 && r.ContentLength > h.maxBytes {
		writeJSONError(w, http.StatusRequestEntityTooLarge,
			fmt.Sprintf("upload exceeds %d bytes", h.maxBytes))
		return
	}

	up, err := h.readUpload(r)
	if err != nil {
		var limitErr *uploadLimitError
		switch {
		case errors.As(err, &limitErr):
			writeJSONError(w, http.StatusRequestEntityTooLarge,
				fmt.Sprintf("upload exceeds %d bytes", h.maxBytes))
		default:
			writeJSONError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	defer up.cleanup()

	id := uuid.New()
	key := ingest.ArtifactKey(id)
	f, err := os.Open(up.tempPath)
	if err != nil {
		log.Printf("redata-server: reopening artifact upload: %v", err)
		writeJSONError(w, http.StatusInternalServerError, "could not reopen upload")
		return
	}
	defer f.Close()
	if err := h.sink.PutArtifact(r.Context(), key, f, up.size, up.contentType); err != nil {
		// No row: the bytes never landed, so nothing references them.
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}
	artifact, err := h.artifacts.CreateArtifact(r.Context(), store.ArtifactCreate{
		ID:          id,
		RunID:       runID,
		Name:        up.filename,
		SizeBytes:   up.size,
		SHA256:      up.sha256,
		ContentType: up.contentType,
		UploadedBy:  subject,
		StorageKey:  key,
	})
	if err != nil {
		if derr := h.sink.RemoveArtifact(r.Context(), key); derr != nil {
			log.Printf("redata-server: rolling back artifact %v after row failure failed: %v", id, derr)
		}
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "run not found")
			return
		}
		log.Printf("redata-server: creating artifact row for run %v: %v", runID, err)
		writeJSONError(w, http.StatusInternalServerError, "could not create artifact")
		return
	}
	writeArtifactResponse(w, http.StatusCreated, artifact)
}

// authorizeUpload enforces the upload gate: the uploader tier on the run
// (the confirmed mapping: upload artifacts belongs to uploader). The
// reason names the tier and the scope the way the timeseries upload's
// does — the UI surfaces reasons verbatim.
func (h *Handler) authorizeUpload(ctx context.Context, subject string, run store.Run) (int, string) {
	res, err := resolveArtifactCapabilities(ctx, h.caps, subject, run)
	if err != nil {
		log.Printf("redata-server: resolving capabilities for %v: %v", subject, err)
		return http.StatusInternalServerError, "role lookup failed"
	}
	if !res.Has(store.CapUploadArtifact) {
		return http.StatusForbidden, fmt.Sprintf(
			"uploading an artifact requires the uploader tier%s", scopePhrase(run))
	}
	return 0, ""
}

// authorizeDelete enforces the delete gate on the authorship axis (the
// idiom the annotations amendment set, kept consistent across both
// objects): the uploader always; the admin tier (or an instance admin) on
// the artifact's run; nobody else. The reason names both paths the way
// the tag-management gate does.
func (h *Handler) authorizeDelete(
	ctx context.Context,
	subject string,
	run store.Run,
	artifact store.Artifact,
) (int, string) {
	if artifact.UploadedBy == subject {
		return 0, ""
	}
	res, err := resolveArtifactCapabilities(ctx, h.caps, subject, run)
	if err != nil {
		log.Printf("redata-server: resolving capabilities for %v: %v", subject, err)
		return http.StatusInternalServerError, "role lookup failed"
	}
	if !res.HoldsTier(store.TierAdmin) {
		return http.StatusForbidden, fmt.Sprintf(
			"deleting an artifact requires being its uploader or the admin tier%s",
			scopePhrase(run))
	}
	return 0, ""
}

// download streams the artifact's bytes: any authenticated user (D3 —
// reads are open past the wall), the original filename in the
// content-disposition, the stored size and content type.
func (h *Handler) download(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid artifact id")
		return
	}
	artifact, err := h.artifacts.GetArtifact(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "artifact not found")
		} else {
			log.Printf("redata-server: loading artifact %v: %v", id, err)
			writeJSONError(w, http.StatusInternalServerError, "artifact lookup failed")
		}
		return
	}
	body, err := h.sink.GetArtifact(r.Context(), artifact.StorageKey)
	if err != nil {
		log.Printf("redata-server: opening artifact bytes %v: %v", id, err)
		writeJSONError(w, http.StatusBadGateway, "artifact bytes unavailable")
		return
	}
	defer body.Close()

	w.Header().Set("Content-Disposition", contentDisposition(artifact.Name))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", artifact.SizeBytes))
	if artifact.ContentType != nil && *artifact.ContentType != "" {
		w.Header().Set("Content-Type", *artifact.ContentType)
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	if _, err := io.Copy(w, body); err != nil {
		// The headers are already out; the client sees a truncated body.
		log.Printf("redata-server: streaming artifact %v: %v", id, err)
	}
}

// delete removes the bytes and then the row: uploader-or-admin (D3, the
// author-or-admin idiom the annotations amendment set). A missing object
// is not a failure — the row still has to go.
func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid artifact id")
		return
	}
	artifact, err := h.artifacts.GetArtifact(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "artifact not found")
		} else {
			log.Printf("redata-server: loading artifact %v: %v", id, err)
			writeJSONError(w, http.StatusInternalServerError, "artifact lookup failed")
		}
		return
	}
	run, err := h.runs.GetRun(r.Context(), artifact.RunID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "artifact not found")
		} else {
			log.Printf("redata-server: checking run %v: %v", artifact.RunID, err)
			writeJSONError(w, http.StatusInternalServerError, "run lookup failed")
		}
		return
	}
	subject, ok := auth.SubjectFromContext(r.Context())
	if !ok {
		writeJSONError(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	if subject != auth.BootstrapSubject {
		if status, reason := h.authorizeDelete(r.Context(), subject, run, artifact); status != 0 {
			writeJSONError(w, status, reason)
			return
		}
	}
	if err := h.sink.RemoveArtifact(r.Context(), artifact.StorageKey); err != nil {
		// The row stays so the delete is retryable; orphaned bytes are
		// the lesser evil to a row whose download 502s.
		log.Printf("redata-server: removing artifact bytes %v: %v", id, err)
		writeJSONError(w, http.StatusBadGateway, "could not remove artifact bytes")
		return
	}
	if err := h.artifacts.DeleteArtifact(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSONError(w, http.StatusNotFound, "artifact not found")
			return
		}
		log.Printf("redata-server: deleting artifact row %v: %v", id, err)
		writeJSONError(w, http.StatusInternalServerError, "could not delete artifact")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// spilledUpload is a fully received multipart upload, hashed and capped.
type spilledUpload struct {
	tempPath    string
	size        int64
	sha256      string
	filename    string
	contentType *string

	cleanup func()
}

// readUpload streams the multipart body: the single file part is copied
// to a temp file through the cap's streaming guard while hashing; other
// parts are drained and ignored (the client sends one file).
func (h *Handler) readUpload(r *http.Request) (up *spilledUpload, err error) {
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, fmt.Errorf("reading multipart body: %w", err)
	}
	tmp, err := os.CreateTemp(h.tempDir, "redata-artifact-*")
	if err != nil {
		return nil, fmt.Errorf("creating temp file: %w", err)
	}
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}

	hasher := sha256.New()
	counter := &hashingWriter{w: tmp, h: hasher, max: h.maxBytes}
	var (
		sawFile    bool
		filename   string
		contentTyp *string
	)
	for {
		part, perr := mr.NextPart()
		if errors.Is(perr, io.EOF) {
			break
		}
		if perr != nil {
			cleanup()
			return nil, fmt.Errorf("reading multipart part: %w", perr)
		}
		if part.FormName() != "file" {
			_, _ = io.Copy(io.Discard, io.LimitReader(part, maxFieldBytes))
			_ = part.Close()
			continue
		}
		if sawFile {
			_ = part.Close()
			cleanup()
			return nil, errors.New("multiple file parts; send one file per upload")
		}
		sawFile = true
		filename = part.FileName()
		if ct := strings.TrimSpace(part.Header.Get("Content-Type")); ct != "" {
			contentTyp = &ct
		}
		if _, cerr := io.Copy(counter, part); cerr != nil {
			_ = part.Close()
			cleanup()
			if errors.Is(cerr, errUploadTooLarge) {
				return nil, &uploadLimitError{}
			}
			return nil, fmt.Errorf("reading file part: %w", cerr)
		}
		_ = part.Close()
	}

	if !sawFile {
		cleanup()
		return nil, errors.New("missing 'file' part")
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return nil, fmt.Errorf("finishing temp file: %w", err)
	}

	up = &spilledUpload{
		tempPath:    tmp.Name(),
		size:        counter.n,
		sha256:      hex.EncodeToString(hasher.Sum(nil)),
		filename:    safeFilename(filename),
		contentType: contentTyp,
		cleanup:     func() { _ = os.Remove(tmp.Name()) },
	}
	return up, nil
}

// hashingWriter caps the streamed size (D5's streaming guard) and feeds
// the sha256 the row stores (D4).
type hashingWriter struct {
	w   io.Writer
	h   hash.Hash
	n   int64
	max int64
}

func (c *hashingWriter) Write(p []byte) (int, error) {
	if c.max > 0 && c.n+int64(len(p)) > c.max {
		return 0, errUploadTooLarge
	}
	n, err := c.w.Write(p)
	if n > 0 {
		_, _ = c.h.Write(p[:n])
	}
	c.n += int64(n)
	return n, err
}

// uploadLimitError marks the 413 path distinctly from other upload errors.
type uploadLimitError struct{}

func (*uploadLimitError) Error() string { return "upload exceeds the configured limit" }

// safeFilename normalizes the client's filename for storage and for the
// download's content-disposition: basename only (it is informational;
// never a path), rune-truncated to the column width, defaulted when empty.
func safeFilename(name string) string {
	name = filepath.Base(strings.TrimSpace(name))
	if name == "" || name == "." || name == string(filepath.Separator) {
		return "artifact"
	}
	if r := []rune(name); len(r) > maxFilenameRunes {
		name = string(r[:maxFilenameRunes])
	}
	return name
}

// contentDisposition builds the download's header: an ASCII fallback
// filename plus the RFC 5987 UTF-8 form, so names with spaces or
// non-ASCII survive both old and new clients.
func contentDisposition(name string) string {
	fallback := strings.Map(func(r rune) rune {
		if r < 0x20 || r > 0x7e || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	return fmt.Sprintf("attachment; filename=\"%s\"; filename*=UTF-8''%s",
		fallback, url.PathEscape(name))
}

type jsonError struct {
	Error string `json:"error"`
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(jsonError{Error: msg})
}

// artifactResponse is the JSON body of a successful upload: the row the
// GraphQL artifacts query will list.
type artifactResponse struct {
	ID          string  `json:"id"`
	RunID       string  `json:"runId"`
	Name        string  `json:"name"`
	SizeBytes   int64   `json:"sizeBytes"`
	SHA256      string  `json:"sha256"`
	ContentType *string `json:"contentType"`
	UploadedBy  string  `json:"uploadedBy"`
	UploadedAt  string  `json:"uploadedAt"`
}

func writeArtifactResponse(w http.ResponseWriter, status int, a store.Artifact) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(artifactResponse{
		ID:          a.ID.String(),
		RunID:       a.RunID.String(),
		Name:        a.Name,
		SizeBytes:   a.SizeBytes,
		SHA256:      a.SHA256,
		ContentType: a.ContentType,
		UploadedBy:  a.UploadedBy,
		UploadedAt:  a.UploadedAt.UTC().Format(store.TsBoundLayout),
	})
}

// UnavailableHandler answers the artifacts REST surface with 503 and the
// config problem while the object store is unconfigured: the server boots
// without S3 settings (the metadata features are unaffected), and the
// endpoints say exactly why they are off.
func UnavailableHandler(reason error) http.Handler {
	msg := "artifacts storage not configured"
	if reason != nil {
		msg += ": " + reason.Error()
	}
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSONError(w, http.StatusServiceUnavailable, msg)
	})
}
