package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// parquetMagic is the file signature every Parquet file starts with (and
// ends with — the footer check happens later, at discovery).
const parquetMagic = "PAR1"

// maxFieldBytes bounds the read of scalar form fields (they are tiny; the
// cap just keeps a hostile part from being buffered whole).
const maxFieldBytes = 4096

// Bounds on the non-file multipart fields: the per-part cap keeps one part
// small, but part count and total bytes are what bound the fields map's
// memory (REQ-perf.bounded-memory).
const (
	maxFieldParts      = 64
	maxTotalFieldBytes = 64 << 10
)

// maxFilenameRunes matches the varchar(255) filename column.
const maxFilenameRunes = 255

// errUploadTooLarge aborts the streaming copy when the size cap is hit.
var errUploadTooLarge = errors.New("upload exceeds limit")

// uploadLimitError marks the 413 path distinctly from other upload errors.
type uploadLimitError struct{}

func (*uploadLimitError) Error() string { return "upload exceeds the configured limit" }

// RunLookup is the run-existence check the upload handler needs.
type RunLookup interface {
	GetRun(ctx context.Context, id uuid.UUID) (store.Run, error)
}

// CapabilityResolver is the RBAC seam the upload handler needs (v5
// design.md: "Enforcement"): the union resolution — the subject's roles
// meet the object's tags' tier grants. The PostgreSQL store's RbacStore
// satisfies it.
type CapabilityResolver interface {
	ResolveCapabilities(ctx context.Context, subject string, ref store.ObjectRef) (store.Resolution, error)
}

// JobWrites is the job-store slice the upload handler needs.
type JobWrites interface {
	CreateIngestJob(ctx context.Context, in store.IngestJobCreate) (store.IngestJob, bool, error)
	GetIngestJobByChunkID(ctx context.Context, chunkID uuid.UUID) (store.IngestJob, error)
	DeleteIngestJob(ctx context.Context, id uuid.UUID) error
}

// UploadSink stores a received upload at its staging key.
type UploadSink interface {
	PutUpload(ctx context.Context, key string, r io.Reader, size int64) error
}

// JobQueue receives enqueued jobs, routed by run (design D14: a run's jobs
// serialize on one worker).
type JobQueue interface {
	Enqueue(runID, jobID uuid.UUID)
}

// UploadHandler serves POST /api/v1/runs/{runId}/timeseries (REQ-api.upload).
//
// The file part is streamed to a server temp file under the size cap
// (bounded memory — REQ-perf.bounded-memory) with a PAR1 magic check, then staged to object
// storage, then the job is created and enqueued; 202 answers a new job.
//
// Idempotency (design D11): a repeated chunkId returns the existing job
// (200) instead of ingesting twice — checked early when clients send scalar
// fields before the file part (the documented convention), and at job
// creation otherwise. A chunk whose previous job FAILED revives in place,
// so store-and-forward retries can succeed after transient failures.
type UploadHandler struct {
	runs           RunLookup
	jobs           JobWrites
	caps           CapabilityResolver
	sink           UploadSink
	queue          JobQueue
	maxUploadBytes int64
	tempDir        string // "" = os.TempDir()
}

// NewUploadHandler builds the handler; maxUploadBytes <= 0 disables the cap
// (not recommended).
func NewUploadHandler(runs RunLookup, jobs JobWrites, caps CapabilityResolver, sink UploadSink, queue JobQueue, maxUploadBytes int64) *UploadHandler {
	return &UploadHandler{
		runs:           runs,
		jobs:           jobs,
		caps:           caps,
		sink:           sink,
		queue:          queue,
		maxUploadBytes: maxUploadBytes,
	}
}

// uploadResponse is the JSON body for 202 (new job) and 200 (deduped).
type uploadResponse struct {
	ID     uuid.UUID `json:"id"`
	Status string    `json:"status"`
}

// authorizeUpload checks the caller's union on the run (the wall
// guarantees a subject on the API paths): the ingest push belongs to the
// uploader tier (the confirmed capability mapping — ingest lineage starts
// at upload). It reports the HTTP status and reason for a denial, or 0
// when the write is granted. The bootstrap subject is exempt by
// construction — the dev stack's headless credential (the GraphQL
// surface's requireCapability carries the same rule).
func (h *UploadHandler) authorizeUpload(r *http.Request, run store.Run) (int, string) {
	subject, ok := auth.SubjectFromContext(r.Context())
	if !ok {
		return http.StatusUnauthorized, "unauthenticated"
	}
	if subject == auth.BootstrapSubject {
		return 0, ""
	}
	res, err := h.caps.ResolveCapabilities(r.Context(), subject,
		store.ObjectRef{Type: store.ObjectRun, ID: run.ID})
	if err != nil {
		log.Printf("redata-server: resolving capabilities for %v: %v", subject, err)
		return http.StatusInternalServerError, "role lookup failed"
	}
	if !res.Has(store.CapIngestPush) {
		scope := " instance-wide"
		if run.System != nil {
			scope = fmt.Sprintf(" on system %q", run.System.Name)
		}
		return http.StatusForbidden, fmt.Sprintf("uploading to a run requires the uploader tier%s", scope)
	}
	return 0, ""
}

func (h *UploadHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed; use POST")
		return
	}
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
			// R-6 (review round 1): internal error detail goes to the log,
			// not the client — the GraphQL surface's discipline (log +
			// generic message) applies here too.
			log.Printf("redata-server: checking run %v: %v", runID, err)
			writeJSONError(w, http.StatusInternalServerError, "run lookup failed")
		}
		return
	}
	// RBAC (v5 design.md): an upload is a write — the uploader tier on
	// the run (the confirmed mapping: ingest lineage starts at upload).
	// The REST surface answers 403 where the GraphQL surface answers an
	// error; the reason rides the body verbatim either way.
	if status, reason := h.authorizeUpload(r, run); status != 0 {
		writeJSONError(w, status, reason)
		return
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		writeJSONError(w, http.StatusBadRequest, "expected multipart/form-data with a 'file' part")
		return
	}

	up, dup, err := h.readUpload(r, runID)
	if dup != nil {
		// Early dedup: the chunk was already accepted (and not failed).
		writeUploadResponse(w, http.StatusOK, *dup)
		return
	}
	if err != nil {
		var limitErr *uploadLimitError
		switch {
		case errors.As(err, &limitErr):
			writeJSONError(w, http.StatusRequestEntityTooLarge,
				fmt.Sprintf("upload exceeds %d bytes", h.maxUploadBytes))
		case errors.Is(err, store.ErrChunkConflict):
			writeJSONError(w, http.StatusConflict, "chunkId already used by a different run")
		default:
			writeJSONError(w, http.StatusBadRequest, err.Error())
		}
		return
	}
	defer up.cleanup()

	ctx := r.Context()
	job, created, err := h.jobs.CreateIngestJob(ctx, store.IngestJobCreate{
		RunID:      runID,
		Filename:   up.filename,
		SizeBytes:  up.size,
		TimeColumn: up.timeColumn,
		ChunkID:    up.chunkID,
		SessionID:  up.sessionID,
	})
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSONError(w, http.StatusNotFound, "run not found")
		case errors.Is(err, store.ErrChunkConflict):
			writeJSONError(w, http.StatusConflict, "chunkId already used by a different run")
		default:
			log.Printf("redata-server: creating ingest job for run %v: %v", runID, err)
			writeJSONError(w, http.StatusInternalServerError, "could not create ingest job")
		}
		return
	}
	if !created {
		// Race path: a concurrent retry won the insert; the fields arrived
		// after the file part, so early dedup did not fire.
		writeUploadResponse(w, http.StatusOK, job)
		return
	}

	// Stage the file, then hand the job to a worker. A staging failure
	// removes the job row: nothing references it, and the client's chunk
	// retry (same chunkId) starts clean.
	f, err := os.Open(up.tempPath)
	if err != nil {
		log.Printf("redata-server: reopening upload for job %v: %v", job.ID, err)
		writeJSONError(w, http.StatusInternalServerError, "could not reopen upload")
		return
	}
	defer f.Close()
	if err := h.sink.PutUpload(ctx, UploadKey(job.ID), f, up.size); err != nil {
		if derr := h.jobs.DeleteIngestJob(ctx, job.ID); derr != nil {
			log.Printf("redata-server: rolling back job %v after staging failure failed: %v", job.ID, derr)
		}
		writeJSONError(w, http.StatusBadGateway, err.Error())
		return
	}

	h.queue.Enqueue(job.RunID, job.ID)
	writeUploadResponse(w, http.StatusAccepted, job)
}

// UnavailableHandler answers the timeseries REST surface with 503 and the
// config problem while the slice is unconfigured: the server boots without
// timeseries settings (metadata features are unaffected), and the endpoint
// says exactly why it is off.
func UnavailableHandler(reason error) http.Handler {
	msg := "timeseries ingest not configured"
	if reason != nil {
		msg += ": " + reason.Error()
	}
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSONError(w, http.StatusServiceUnavailable, msg)
	})
}

// spilledUpload is a fully received multipart upload.
type spilledUpload struct {
	tempPath   string
	size       int64
	filename   string
	timeColumn *string
	chunkID    *uuid.UUID
	sessionID  *uuid.UUID

	cleanup func()
}

// readUpload streams the multipart body: scalar fields are read as they
// arrive (a known chunkId seen before the file part short-circuits the
// whole upload with the existing job), and the file part is copied to a
// temp file under the size cap with a magic check.
func (h *UploadHandler) readUpload(r *http.Request, runID uuid.UUID) (up *spilledUpload, dup *store.IngestJob, err error) {
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, nil, fmt.Errorf("reading multipart body: %w", err)
	}
	tmp, err := os.CreateTemp(h.tempDir, "redata-upload-*")
	if err != nil {
		return nil, nil, fmt.Errorf("creating temp file: %w", err)
	}
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}

	counter := &countingWriter{w: tmp, max: h.maxUploadBytes}
	var (
		sawFile    bool
		filename   string
		fields     = map[string]string{}
		fieldParts int
		fieldBytes int
	)
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("reading multipart part: %w", err)
		}
		if part.FormName() == "file" {
			if sawFile {
				_ = part.Close()
				cleanup()
				return nil, nil, errors.New("multiple file parts; send one file per upload")
			}
			sawFile = true
			filename = part.FileName()
			err = checkMagicAndCopy(part, counter)
			_ = part.Close()
			if err != nil {
				cleanup()
				if errors.Is(err, errUploadTooLarge) {
					return nil, nil, &uploadLimitError{}
				}
				return nil, nil, err
			}
			continue
		}

		data, readErr := io.ReadAll(io.LimitReader(part, maxFieldBytes))
		_ = part.Close()
		if readErr != nil {
			cleanup()
			return nil, nil, fmt.Errorf("reading field %q: %w", part.FormName(), readErr)
		}
		// Bound the fields map: the per-part cap keeps one part small, but
		// uniquely-named parts are unbounded in count — REQ-perf.bounded-
		// memory is absolute. Legitimate clients send a handful of small
		// fields (chunkId, sessionId, timeColumn).
		fieldParts++
		fieldBytes += len(data)
		if fieldParts > maxFieldParts || fieldBytes > maxTotalFieldBytes {
			cleanup()
			return nil, nil, fmt.Errorf("too many form fields: at most %d parts and %d bytes total", maxFieldParts, maxTotalFieldBytes)
		}
		value := strings.TrimSpace(string(data))
		fields[part.FormName()] = value

		// Early dedup: scalar fields conventionally arrive before the file
		// part, so a known chunkId can short-circuit before any bytes are
		// spilled. Failed jobs do not short-circuit — CreateIngestJob
		// revives them so the retry can proceed.
		if part.FormName() == "chunkId" && !sawFile && value != "" {
			chunkID, perr := uuid.Parse(value)
			if perr != nil {
				cleanup()
				return nil, nil, fmt.Errorf("invalid chunkId %q", value)
			}
			if existing, gerr := h.jobs.GetIngestJobByChunkID(r.Context(), chunkID); gerr == nil &&
				existing.Status != store.IngestStatusFailed {
				// A chunkId belonging to another run is a client error,
				// not a dedup hit — returning the other run's job would
				// silently drop this run's data.
				if existing.RunID != runID {
					cleanup()
					return nil, nil, fmt.Errorf("chunkId %s belongs to run %s: %w", chunkID, existing.RunID, store.ErrChunkConflict)
				}
				cleanup()
				return nil, &existing, nil
			}
		}
	}

	if !sawFile {
		cleanup()
		return nil, nil, errors.New("missing 'file' part")
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return nil, nil, fmt.Errorf("finishing temp file: %w", err)
	}

	up = &spilledUpload{
		tempPath: tmp.Name(),
		size:     counter.n,
		filename: safeFilename(filename),
		cleanup:  func() { _ = os.Remove(tmp.Name()) },
	}
	if v := fields["timeColumn"]; v != "" {
		up.timeColumn = &v
	}
	if v := fields["chunkId"]; v != "" {
		id, perr := uuid.Parse(v)
		if perr != nil {
			up.cleanup()
			return nil, nil, fmt.Errorf("invalid chunkId %q", v)
		}
		up.chunkID = &id
	}
	if v := fields["sessionId"]; v != "" {
		id, perr := uuid.Parse(v)
		if perr != nil {
			up.cleanup()
			return nil, nil, fmt.Errorf("invalid sessionId %q", v)
		}
		up.sessionID = &id
	}
	return up, nil, nil
}

// checkMagicAndCopy verifies the PAR1 magic and streams the remainder into
// the counting writer (bounded memory: a 4-byte read plus io.Copy's buffer).
func checkMagicAndCopy(part io.Reader, cw *countingWriter) error {
	magic := make([]byte, len(parquetMagic))
	if _, err := io.ReadFull(part, magic); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return fmt.Errorf("file is too small to be parquet (missing %s magic)", parquetMagic)
		}
		return fmt.Errorf("reading file header: %w", err)
	}
	if string(magic) != parquetMagic {
		return fmt.Errorf("not a parquet file (missing %s magic)", parquetMagic)
	}
	// The magic bytes were consumed from the part — put them into the
	// stream so the stored file keeps its PAR1 prefix.
	if _, err := cw.Write(magic); err != nil {
		return err
	}
	if _, err := io.Copy(cw, part); err != nil {
		return err
	}
	return nil
}

// countingWriter caps the streamed size and tracks the total.
type countingWriter struct {
	w   io.Writer
	n   int64
	max int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	if c.max > 0 && c.n+int64(len(p)) > c.max {
		return 0, errUploadTooLarge
	}
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// safeFilename normalizes the client's filename for storage: basename only
// (it is informational; never a path), rune-truncated to the column width,
// defaulted when empty.
func safeFilename(name string) string {
	name = filepath.Base(strings.TrimSpace(name))
	if name == "" || name == "." || name == string(filepath.Separator) {
		return "upload.parquet"
	}
	if r := []rune(name); len(r) > maxFilenameRunes {
		name = string(r[:maxFilenameRunes])
	}
	return name
}

type jsonError struct {
	Error string `json:"error"`
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(jsonError{Error: msg})
}

func writeUploadResponse(w http.ResponseWriter, status int, job store.IngestJob) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(uploadResponse{ID: job.ID, Status: string(job.Status)})
}
