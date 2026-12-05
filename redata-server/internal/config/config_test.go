package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const validYAML = `
postgres:
  host: postgres
  port: 5432
  database: redata
  user: redata
  password: s3cret
  sslmode: disable
static_dir: /www/static
# Timeseries sections (typed since the timeseries slice). Unknown keys
# inside any section are still ignored (yaml.v3 default).
trino:
  url: http://trino:8080
  catalog: iceberg
  namespace: telemetry
  staging_catalog: staging
s3:
  endpoint: http://seaweedfs:8333
  region: us-east-1
  access_key: dev-key
  secret_key: dev-secret
  path_style: true
  staging_bucket: redata-timeseries-staging
  warehouse_bucket: redata-timeseries-storage
ingest:
  workers: 3
  max_upload_bytes: 1073741824
`

const minimalYAML = `
postgres:
  host: h
  database: d
  user: u
`

func writeFile(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "redata.yaml")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadParsesFile(t *testing.T) {
	cfg, err := Load(writeFile(t, validYAML))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Postgres.Host != "postgres" || cfg.Postgres.Port != 5432 ||
		cfg.Postgres.Database != "redata" || cfg.Postgres.User != "redata" ||
		cfg.Postgres.Password != "s3cret" || cfg.Postgres.SSLMode != "disable" {
		t.Errorf("unexpected postgres config: %+v", cfg.Postgres)
	}
	if cfg.StaticDir != "/www/static" {
		t.Errorf("StaticDir = %q, want /www/static", cfg.StaticDir)
	}
}

func TestLoadAppliesDefaults(t *testing.T) {
	cfg, err := Load(writeFile(t, `
postgres:
  host: postgres
  database: redata
  user: redata
`))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Postgres.Port != 5432 {
		t.Errorf("default port = %d, want 5432", cfg.Postgres.Port)
	}
	if cfg.Postgres.SSLMode != "disable" {
		t.Errorf("default sslmode = %q, want disable", cfg.Postgres.SSLMode)
	}
}

func TestLoadEnvOverridesFile(t *testing.T) {
	t.Setenv("REDATA_POSTGRES_HOST", "db.internal")
	t.Setenv("REDATA_POSTGRES_PORT", "6543")
	t.Setenv("REDATA_POSTGRES_PASSWORD", "env-pass")
	t.Setenv("REDATA_STATIC_DIR", "/opt/static")

	cfg, err := Load(writeFile(t, validYAML))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Postgres.Host != "db.internal" {
		t.Errorf("host = %q, want env override", cfg.Postgres.Host)
	}
	if cfg.Postgres.Port != 6543 {
		t.Errorf("port = %d, want 6543", cfg.Postgres.Port)
	}
	if cfg.Postgres.Password != "env-pass" {
		t.Errorf("password = %q, want env override", cfg.Postgres.Password)
	}
	if cfg.StaticDir != "/opt/static" {
		t.Errorf("StaticDir = %q, want env override", cfg.StaticDir)
	}
	// File values survive when no override exists.
	if cfg.Postgres.User != "redata" {
		t.Errorf("user = %q, want redata", cfg.Postgres.User)
	}
}

func TestLoadRejectsBadPortEnv(t *testing.T) {
	t.Setenv("REDATA_POSTGRES_PORT", "not-a-number")
	_, err := Load(writeFile(t, validYAML))
	if err == nil || !strings.Contains(err.Error(), "REDATA_POSTGRES_PORT") {
		t.Fatalf("err = %v, want REDATA_POSTGRES_PORT error", err)
	}
}

func TestLoadValidation(t *testing.T) {
	tests := []struct {
		name    string
		yaml    string
		wantErr string
	}{
		{"missing host", "postgres:\n  database: d\n  user: u\n", "postgres.host"},
		{"missing database", "postgres:\n  host: h\n  user: u\n", "postgres.database"},
		{"missing user", "postgres:\n  host: h\n  database: d\n", "postgres.user"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Load(writeFile(t, tt.yaml))
			if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
				t.Fatalf("err = %v, want mention of %s", err, tt.wantErr)
			}
		})
	}
}

func TestLoadMissingFile(t *testing.T) {
	_, err := Load(filepath.Join(t.TempDir(), "nope.yaml"))
	if err == nil {
		t.Fatal("err = nil, want error for missing file")
	}
}

func TestLoadWithoutDefaultFileUsesEnv(t *testing.T) {
	orig := DefaultConfigPath
	DefaultConfigPath = filepath.Join(t.TempDir(), "missing.yaml")
	t.Cleanup(func() { DefaultConfigPath = orig })

	t.Setenv("REDATA_POSTGRES_HOST", "db.example")
	t.Setenv("REDATA_POSTGRES_DATABASE", "redata")
	t.Setenv("REDATA_POSTGRES_USER", "redata")
	t.Setenv("REDATA_POSTGRES_PASSWORD", "pw")

	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Postgres.Host != "db.example" || cfg.Postgres.Port != 5432 {
		t.Errorf("cfg = %+v, want env-supplied settings with defaults", cfg.Postgres)
	}
}

func TestLoadWithoutDefaultFileStillValidates(t *testing.T) {
	orig := DefaultConfigPath
	DefaultConfigPath = filepath.Join(t.TempDir(), "missing.yaml")
	t.Cleanup(func() { DefaultConfigPath = orig })

	// A missing default file must not turn into a half-configured server.
	_, err := Load("")
	if err == nil || !strings.Contains(err.Error(), "missing required settings") {
		t.Fatalf("err = %v, want missing-required-settings error", err)
	}
}

func TestLoadInvalidYAML(t *testing.T) {
	_, err := Load(writeFile(t, "postgres: [unclosed"))
	if err == nil || !strings.Contains(err.Error(), "parsing config") {
		t.Fatalf("err = %v, want parse error", err)
	}
}

func TestLoadUsesRedataConfigEnv(t *testing.T) {
	path := writeFile(t, validYAML)
	t.Setenv("REDATA_CONFIG", path)
	cfg, err := Load("")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Postgres.Database != "redata" {
		t.Errorf("database = %q, want redata", cfg.Postgres.Database)
	}
}

func TestDSN(t *testing.T) {
	p := Postgres{
		Host:     "postgres",
		Port:     5432,
		Database: "redata",
		User:     "redata",
		Password: "p@ss/w:ord?",
		SSLMode:  "disable",
	}
	dsn := p.DSN()
	// Password special characters must be percent-escaped so the DSN parses.
	if !strings.HasPrefix(dsn, "postgres://redata:") {
		t.Errorf("dsn = %q, want postgres scheme", dsn)
	}
	if strings.Contains(dsn, "p@ss/w:ord?") {
		t.Errorf("dsn = %q, password not escaped", dsn)
	}
	if !strings.Contains(dsn, "@postgres:5432/redata") {
		t.Errorf("dsn = %q, want host/port/db", dsn)
	}
	if !strings.Contains(dsn, "sslmode=disable") {
		t.Errorf("dsn = %q, want sslmode", dsn)
	}
}

func TestLoadParsesTimeseriesSections(t *testing.T) {
	cfg, err := Load(writeFile(t, validYAML))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Trino.URL != "http://trino:8080" || cfg.Trino.Catalog != "iceberg" ||
		cfg.Trino.Namespace != "telemetry" || cfg.Trino.StagingCatalog != "staging" {
		t.Errorf("unexpected trino config: %+v", cfg.Trino)
	}
	if cfg.S3.Endpoint != "http://seaweedfs:8333" || cfg.S3.Region != "us-east-1" ||
		cfg.S3.AccessKey != "dev-key" || cfg.S3.SecretKey != "dev-secret" ||
		cfg.S3.StagingBucket != "redata-timeseries-staging" ||
		cfg.S3.WarehouseBucket != "redata-timeseries-storage" {
		t.Errorf("unexpected s3 config: %+v", cfg.S3)
	}
	if cfg.S3.PathStyle == nil || !*cfg.S3.PathStyle {
		t.Errorf("path_style = %v, want true", cfg.S3.PathStyle)
	}
	if cfg.Ingest.Workers != 3 || cfg.Ingest.MaxUploadBytes != 1073741824 {
		t.Errorf("unexpected ingest config: %+v", cfg.Ingest)
	}
	if err := cfg.ValidateTimeseries(); err != nil {
		t.Errorf("ValidateTimeseries = %v, want nil for the full fixture", err)
	}
}

func TestTimeseriesDefaults(t *testing.T) {
	cfg, err := Load(writeFile(t, minimalYAML))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Trino.Catalog != "iceberg" || cfg.Trino.Namespace != "telemetry" ||
		cfg.Trino.StagingCatalog != "staging" {
		t.Errorf("trino defaults wrong: %+v", cfg.Trino)
	}
	if cfg.S3.Region != "us-east-1" {
		t.Errorf("s3.region default = %q, want us-east-1", cfg.S3.Region)
	}
	if cfg.S3.PathStyle == nil || !*cfg.S3.PathStyle {
		t.Errorf("s3.path_style default = %v, want true", cfg.S3.PathStyle)
	}
	if cfg.S3.StagingBucket != "redata-timeseries-staging" ||
		cfg.S3.WarehouseBucket != "redata-timeseries-storage" {
		t.Errorf("bucket defaults wrong: %+v", cfg.S3)
	}
	if cfg.Ingest.Workers != 2 || cfg.Ingest.MaxUploadBytes != 8<<30 {
		t.Errorf("ingest defaults = %+v, want workers 2 / 8 GiB", cfg.Ingest)
	}
	// Defaults alone are not a configured timeseries: url/endpoint/keys are
	// still required.
	if err := cfg.ValidateTimeseries(); err == nil {
		t.Error("ValidateTimeseries = nil, want error for unset url/endpoint/keys")
	}
}

func TestTimeseriesEnvOverrides(t *testing.T) {
	t.Setenv("REDATA_TRINO_URL", "http://trino.env:9999")
	t.Setenv("REDATA_TRINO_NAMESPACE", "ts_ns")
	t.Setenv("REDATA_S3_ENDPOINT", "http://s3.env:9000")
	t.Setenv("REDATA_S3_ACCESS_KEY", "env-key")
	t.Setenv("REDATA_S3_SECRET_KEY", "env-secret")
	t.Setenv("REDATA_S3_WAREHOUSE_BUCKET", "env-warehouse")
	t.Setenv("REDATA_S3_PATH_STYLE", "false")
	t.Setenv("REDATA_INGEST_WORKERS", "7")
	t.Setenv("REDATA_INGEST_MAX_UPLOAD_BYTES", "4096")

	cfg, err := Load(writeFile(t, minimalYAML))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Trino.URL != "http://trino.env:9999" || cfg.Trino.Namespace != "ts_ns" {
		t.Errorf("trino env overrides wrong: %+v", cfg.Trino)
	}
	if cfg.S3.Endpoint != "http://s3.env:9000" || cfg.S3.AccessKey != "env-key" ||
		cfg.S3.SecretKey != "env-secret" || cfg.S3.WarehouseBucket != "env-warehouse" {
		t.Errorf("s3 env overrides wrong: %+v", cfg.S3)
	}
	if cfg.S3.PathStyle == nil || *cfg.S3.PathStyle {
		t.Errorf("path_style = %v, want false (explicit env override)", cfg.S3.PathStyle)
	}
	if cfg.Ingest.Workers != 7 || cfg.Ingest.MaxUploadBytes != 4096 {
		t.Errorf("ingest env overrides wrong: %+v", cfg.Ingest)
	}
	// File/default values survive where no override exists.
	if cfg.S3.StagingBucket != "redata-timeseries-staging" {
		t.Errorf("staging_bucket = %q, want the default", cfg.S3.StagingBucket)
	}
}

func TestLoadRejectsBadTimeseriesEnv(t *testing.T) {
	// Subtests scope each t.Setenv so the cases stay independent.
	t.Run("path style", func(t *testing.T) {
		t.Setenv("REDATA_S3_PATH_STYLE", "maybe")
		_, err := Load(writeFile(t, minimalYAML))
		if err == nil || !strings.Contains(err.Error(), "REDATA_S3_PATH_STYLE") {
			t.Fatalf("err = %v, want REDATA_S3_PATH_STYLE error", err)
		}
	})
	t.Run("workers", func(t *testing.T) {
		t.Setenv("REDATA_INGEST_WORKERS", "many")
		_, err := Load(writeFile(t, minimalYAML))
		if err == nil || !strings.Contains(err.Error(), "REDATA_INGEST_WORKERS") {
			t.Fatalf("err = %v, want REDATA_INGEST_WORKERS error", err)
		}
	})
}

func TestValidateTimeseries(t *testing.T) {
	pathStyle := true
	full := Config{
		Trino:  Trino{URL: "http://trino:8080"},
		S3:     S3{Endpoint: "http://s3:8333", AccessKey: "k", SecretKey: "s", StagingBucket: "stg", WarehouseBucket: "wh", PathStyle: &pathStyle},
		Ingest: Ingest{Workers: 2, MaxUploadBytes: 1024},
	}
	if err := full.ValidateTimeseries(); err != nil {
		t.Errorf("ValidateTimeseries(full) = %v, want nil", err)
	}

	cases := []struct {
		name string
		mut  func(c *Config)
		want string
	}{
		{"trino url", func(c *Config) { c.Trino.URL = "" }, "trino.url"},
		{"s3 endpoint", func(c *Config) { c.S3.Endpoint = "" }, "s3.endpoint"},
		{"access key", func(c *Config) { c.S3.AccessKey = "" }, "s3.access_key"},
		{"secret key", func(c *Config) { c.S3.SecretKey = "" }, "s3.secret_key"},
		{"staging bucket", func(c *Config) { c.S3.StagingBucket = "" }, "s3.staging_bucket"},
		{"warehouse bucket", func(c *Config) { c.S3.WarehouseBucket = "" }, "s3.warehouse_bucket"},
		{"workers", func(c *Config) { c.Ingest.Workers = 0 }, "ingest.workers"},
		{"max upload", func(c *Config) { c.Ingest.MaxUploadBytes = 0 }, "ingest.max_upload_bytes"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := full
			tc.mut(&c)
			err := c.ValidateTimeseries()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("ValidateTimeseries = %v, want mention of %s", err, tc.want)
			}
		})
	}
}
