package ingest

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/invalidopc0de/redata-server/internal/config"
)

func TestSplitEndpoint(t *testing.T) {
	tests := []struct {
		name     string
		endpoint string
		wantHost string
		wantTLS  bool
		wantErr  bool
	}{
		{name: "http scheme", endpoint: "http://seaweedfs:8333", wantHost: "seaweedfs:8333"},
		{name: "https scheme", endpoint: "https://s3.example.com", wantHost: "s3.example.com", wantTLS: true},
		{name: "bare host port", endpoint: "seaweedfs:8333", wantHost: "seaweedfs:8333"},
		{name: "trailing slash", endpoint: "http://seaweedfs:8333/", wantHost: "seaweedfs:8333"},
		{name: "empty", endpoint: "", wantErr: true},
		{name: "scheme only", endpoint: "http://", wantErr: true},
		{name: "unsupported scheme", endpoint: "ftp://seaweedfs:21", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			host, secure, err := splitEndpoint(tt.endpoint)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("splitEndpoint(%q) = %q, want error", tt.endpoint, host)
				}
				return
			}
			if err != nil {
				t.Fatalf("splitEndpoint(%q): %v", tt.endpoint, err)
			}
			if host != tt.wantHost || secure != tt.wantTLS {
				t.Errorf("splitEndpoint(%q) = (%q, %v), want (%q, %v)",
					tt.endpoint, host, secure, tt.wantHost, tt.wantTLS)
			}
		})
	}
}

// TestEnsureBucketsIdempotent runs against a real S3-compatible store
// (the compose stack's SeaweedFS):
//
//	REDATA_TEST_S3_ENDPOINT=http://localhost:8333 \
//	REDATA_TEST_S3_ACCESS_KEY=redata REDATA_TEST_S3_SECRET_KEY=redata-dev-secret \
//	  go test ./internal/ingest/ -run TestEnsureBuckets -v
//
// Buckets are uniquely named per run and intentionally left behind: the
// dev store is disposable (compose/k8s dev environments only).
func TestEnsureBucketsIdempotent(t *testing.T) {
	endpoint := os.Getenv("REDATA_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("REDATA_TEST_S3_ENDPOINT not set; skipping object-store integration test")
	}
	suffix := time.Now().UnixNano()
	pathStyle := true
	cfg := config.S3{
		Endpoint:        endpoint,
		Region:          "us-east-1",
		AccessKey:       os.Getenv("REDATA_TEST_S3_ACCESS_KEY"),
		SecretKey:       os.Getenv("REDATA_TEST_S3_SECRET_KEY"),
		PathStyle:       &pathStyle,
		StagingBucket:   fmt.Sprintf("redata-ts-staging-test-%d", suffix),
		WarehouseBucket: fmt.Sprintf("redata-ts-warehouse-test-%d", suffix),
	}
	store, err := NewObjectStore(cfg)
	if err != nil {
		t.Fatalf("NewObjectStore: %v", err)
	}

	ctx := context.Background()
	if err := store.EnsureBuckets(ctx); err != nil {
		t.Fatalf("first EnsureBuckets: %v", err)
	}
	if err := store.EnsureBuckets(ctx); err != nil {
		t.Fatalf("second EnsureBuckets (must be idempotent): %v", err)
	}

	buckets, err := store.client.ListBuckets(ctx)
	if err != nil {
		t.Fatalf("ListBuckets: %v", err)
	}
	present := map[string]bool{}
	for _, b := range buckets {
		present[b.Name] = true
	}
	for _, name := range []string{cfg.StagingBucket, cfg.WarehouseBucket} {
		if !present[name] {
			t.Errorf("bucket %q missing after EnsureBuckets", name)
		}
	}
}
