// Package ingest implements reData's timeseries ingest pipeline: the
// object-store client for staged uploads and the Iceberg warehouse, Parquet
// schema discovery, channel registration, and the Trino loads that move
// data into Iceberg. Design: docs/design/timeseries-ingest/design.md.
package ingest

import (
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/google/uuid"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/invalidopc0de/redata-server/internal/config"
)

// ObjectStore is reData's view of the S3-compatible object store
// (SeaweedFS). The staging bucket holds raw uploads (retained for
// provenance/replay); the warehouse bucket holds Iceberg-managed data
// files — written by Trino, never directly by this server; the artifacts
// bucket holds the raw files kept with runs (artifacts design D1).
type ObjectStore struct {
	client          *minio.Client
	region          string
	stagingBucket   string
	warehouseBucket string
	artifactsBucket string
}

// NewObjectStore builds the client from config. The endpoint may carry a
// scheme ("http://seaweedfs:8333") or be bare ("seaweedfs:8333"); https
// selects TLS. Path-style addressing follows cfg.PathStyle — object stores
// like SeaweedFS have no virtual-host DNS.
func NewObjectStore(cfg config.S3) (*ObjectStore, error) {
	hostPort, secure, err := splitEndpoint(cfg.Endpoint)
	if err != nil {
		return nil, err
	}
	lookup := minio.BucketLookupAuto
	if cfg.PathStyle != nil && *cfg.PathStyle {
		lookup = minio.BucketLookupPath
	}
	client, err := minio.New(hostPort, &minio.Options{
		Creds:        credentials.NewStaticV4(cfg.AccessKey, cfg.SecretKey, ""),
		Secure:       secure,
		Region:       cfg.Region,
		BucketLookup: lookup,
	})
	if err != nil {
		return nil, fmt.Errorf("creating object store client: %w", err)
	}
	return &ObjectStore{
		client:          client,
		region:          cfg.Region,
		stagingBucket:   cfg.StagingBucket,
		warehouseBucket: cfg.WarehouseBucket,
		artifactsBucket: cfg.ArtifactsBucket,
	}, nil
}

// StagingBucket returns the bucket raw uploads are staged in.
func (s *ObjectStore) StagingBucket() string { return s.stagingBucket }

// WarehouseBucket returns the Iceberg warehouse bucket (Trino-managed).
func (s *ObjectStore) WarehouseBucket() string { return s.warehouseBucket }

// ArtifactsBucket returns the bucket raw files kept with runs live in.
func (s *ObjectStore) ArtifactsBucket() string { return s.artifactsBucket }

// EnsureBuckets idempotently creates every bucket the server writes to.
// Server-side provisioning is required because SeaweedFS does not
// auto-create buckets for Trino's S3 client, and the hive file-metastore
// dir lives in the staging bucket (spike findings; design "Deployment").
func (s *ObjectStore) EnsureBuckets(ctx context.Context) error {
	for _, bucket := range []string{
		s.stagingBucket,
		s.warehouseBucket,
		s.artifactsBucket,
	} {
		if err := s.ensureBucket(ctx, bucket); err != nil {
			return err
		}
	}
	return nil
}

func (s *ObjectStore) ensureBucket(ctx context.Context, name string) error {
	err := s.client.MakeBucket(ctx, name, minio.MakeBucketOptions{Region: s.region})
	if err == nil {
		return nil
	}
	// "Already exists" is success for our purposes; some S3-compatible
	// servers also just return 200 for a repeat MakeBucket.
	switch minio.ToErrorResponse(err).Code {
	case minio.BucketAlreadyOwnedByYou, minio.BucketAlreadyExists:
		return nil
	default:
		return fmt.Errorf("ensuring bucket %q: %w", name, err)
	}
}

// PutUpload stores a fully received upload at key in the staging bucket.
// size must be exact (the upload handler spills to a temp file first, so it
// is): with a known size minio-go can apply automatic multipart for very
// large files instead of betting on aws-chunked streaming support.
func (s *ObjectStore) PutUpload(ctx context.Context, key string, r io.Reader, size int64) error {
	_, err := s.client.PutObject(ctx, s.stagingBucket, key, r, size, minio.PutObjectOptions{
		ContentType: "application/octet-stream",
	})
	if err != nil {
		return fmt.Errorf("staging upload to s3://%s/%s: %w", s.stagingBucket, key, err)
	}
	return nil
}

// PutArtifact stores a fully received artifact at key in the artifacts
// bucket. Size must be exact (the handler spills to a temp file first) so
// minio-go can apply automatic multipart for very large files; the
// stored content type is the browser's (or nil → octet-stream at read).
func (s *ObjectStore) PutArtifact(
	ctx context.Context, key string, r io.Reader, size int64, contentType *string,
) error {
	opts := minio.PutObjectOptions{ContentType: "application/octet-stream"}
	if contentType != nil && *contentType != "" {
		opts.ContentType = *contentType
	}
	_, err := s.client.PutObject(ctx, s.artifactsBucket, key, r, size, opts)
	if err != nil {
		return fmt.Errorf("storing artifact at s3://%s/%s: %w", s.artifactsBucket, key, err)
	}
	return nil
}

// GetArtifact opens the artifact's bytes for streaming. The caller closes
// the reader; a missing object surfaces as the error the handler maps to
// a 502 (the row said the bytes exist).
func (s *ObjectStore) GetArtifact(ctx context.Context, key string) (io.ReadCloser, error) {
	obj, err := s.client.GetObject(ctx, s.artifactsBucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, fmt.Errorf("opening artifact at s3://%s/%s: %w", s.artifactsBucket, key, err)
	}
	return obj, nil
}

// RemoveArtifact deletes the artifact's bytes. A missing object is not an
// error: the delete gate still has to remove the row, and bytes that are
// already gone cannot block it.
func (s *ObjectStore) RemoveArtifact(ctx context.Context, key string) error {
	err := s.client.RemoveObject(ctx, s.artifactsBucket, key, minio.RemoveObjectOptions{})
	if err != nil {
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return nil
		}
		return fmt.Errorf("removing artifact at s3://%s/%s: %w", s.artifactsBucket, key, err)
	}
	return nil
}

// ArtifactKey is the object-store key an artifact's bytes live under: one
// directory per artifact id, a fixed leaf — the original filename rides
// the metadata row (the download's content-disposition), never the key.
func ArtifactKey(id uuid.UUID) string {
	return fmt.Sprintf("artifacts/%s/file", id)
}

// splitEndpoint parses the configured endpoint — "https://host:port",
// "http://host:port", or a bare "host:port" — into the host:port form
// minio-go expects plus the TLS flag.
func splitEndpoint(endpoint string) (hostPort string, secure bool, err error) {
	rest := endpoint
	switch {
	case strings.HasPrefix(rest, "https://"):
		secure = true
		rest = strings.TrimPrefix(rest, "https://")
	case strings.HasPrefix(rest, "http://"):
		rest = strings.TrimPrefix(rest, "http://")
	case strings.Contains(rest, "://"):
		return "", false, fmt.Errorf("unsupported endpoint scheme in %q", endpoint)
	}
	rest = strings.TrimSuffix(rest, "/")
	if rest == "" {
		return "", false, fmt.Errorf("empty endpoint host in %q", endpoint)
	}
	return rest, secure, nil
}
