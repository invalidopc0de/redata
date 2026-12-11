// Package config loads reData server configuration from a YAML file with
// environment-variable overrides.
//
// The canonical location is /etc/redata/redata.yaml (mounted by the k8s
// deployment), overridable with $REDATA_CONFIG or by passing an explicit path
// to Load. The trino/s3/ingest sections configure the timeseries slice; a
// server without them still starts (metadata features are unaffected) and
// reports timeseries endpoints as unavailable until they are supplied
// (ValidateTimeseries).
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// DefaultConfigPath is where the Kubernetes deployment mounts the config.
// It is a variable (not a constant) so tests can point it elsewhere.
var DefaultConfigPath = "/etc/redata/redata.yaml"

// Postgres holds the connection settings for the metadata database.
type Postgres struct {
	Host     string `yaml:"host"`
	Port     int    `yaml:"port"`
	Database string `yaml:"database"`
	User     string `yaml:"user"`
	Password string `yaml:"password"`
	SSLMode  string `yaml:"sslmode"`
}

// Trino configures the query engine that owns the Iceberg writes and serves
// downsampled plot queries.
type Trino struct {
	URL            string `yaml:"url"`
	User           string `yaml:"user"`
	Catalog        string `yaml:"catalog"`
	Namespace      string `yaml:"namespace"`
	StagingCatalog string `yaml:"staging_catalog"`
}

// S3 configures the object store (SeaweedFS) holding staged Parquet uploads
// and the Iceberg warehouse.
type S3 struct {
	Endpoint  string `yaml:"endpoint"`
	Region    string `yaml:"region"`
	AccessKey string `yaml:"access_key"`
	SecretKey string `yaml:"secret_key"`
	// PathStyle is a pointer so "unset" is distinguishable from false:
	// object stores like SeaweedFS have no virtual-host DNS, so the default
	// is true.
	PathStyle       *bool  `yaml:"path_style"`
	StagingBucket   string `yaml:"staging_bucket"`
	WarehouseBucket string `yaml:"warehouse_bucket"`
	// ArtifactsBucket holds the raw files kept with runs (artifacts
	// design D1) — a bucket of its own: the staging bucket's lifecycle
	// belongs to telemetry provenance, user files to the runs.
	ArtifactsBucket string `yaml:"artifacts_bucket"`
}

// Ingest configures the asynchronous ingest worker pool and upload limits.
type Ingest struct {
	Workers        int   `yaml:"workers"`
	MaxUploadBytes int64 `yaml:"max_upload_bytes"`
}

// Artifacts configures the artifacts slice (artifacts design D4/D5).
type Artifacts struct {
	// MaxBytes is the per-file upload cap. Over-cap uploads are refused
	// before the body is buffered (D5): a Content-Length check up front
	// plus a streaming guard during the multipart copy.
	MaxBytes int64 `yaml:"max_bytes"`
}

// Auth configures the identity edge (auth design): the OIDC relying party
// against Keycloak and the login wall. The server refuses to start without
// it — the wall has no auth-off mode.
type Auth struct {
	// Issuer is the canonical OIDC issuer: the origin the browser reaches
	// (discovery's document, the authorization redirect, and every token's
	// iss all carry it).
	Issuer string `yaml:"issuer"`
	// InternalOrigin is the origin the server's own HTTP calls connect to
	// in place of the issuer's — the compose stack publishes Keycloak at
	// localhost:8082 while the server container reaches it at
	// keycloak:8082, and one issuer must serve both horizons. Empty: the
	// issuer is directly reachable from the server (no rewriting).
	InternalOrigin string `yaml:"internal_origin"`
	ClientID       string `yaml:"client_id"`
	// RedirectBase is the server's public origin; the callback URL is
	// RedirectBase + /auth/callback.
	RedirectBase string `yaml:"redirect_base"`
	// AdminEmail names the first admin; unset, the first login becomes
	// admin.
	AdminEmail string `yaml:"admin_email"`
	// BootstrapToken is the dev stack's headless credential (a bearer
	// token equal to it authenticates as the bootstrap subject). A static
	// shared secret by design — dev-stack only; empty disables it.
	BootstrapToken string `yaml:"bootstrap_token"`
}

// Config is the full server configuration.
type Config struct {
	Postgres  Postgres  `yaml:"postgres"`
	StaticDir string    `yaml:"static_dir"`
	DocsDir   string    `yaml:"docs_dir"`
	Trino     Trino     `yaml:"trino"`
	S3        S3        `yaml:"s3"`
	Ingest    Ingest    `yaml:"ingest"`
	Artifacts Artifacts `yaml:"artifacts"`
	Auth      Auth      `yaml:"auth"`
}

// Load reads configuration from path (or $REDATA_CONFIG, or
// DefaultConfigPath), applies environment overrides, fills defaults, and
// validates required fields. Environment overrides win over the file.
//
// An explicitly requested config file must exist. The *default* location is
// optional: when absent, environment overrides and defaults must supply the
// settings (this is how local `go run` works without a file), and
// Validate still enforces the required ones — a half-configured server
// fails fast either way.
func Load(path string) (*Config, error) {
	explicit := path != ""
	if !explicit {
		path = os.Getenv("REDATA_CONFIG")
		explicit = path != ""
	}
	if !explicit {
		path = DefaultConfigPath
	}

	var cfg Config
	data, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := yaml.Unmarshal(data, &cfg); err != nil {
			return nil, fmt.Errorf("parsing config %s: %w", path, err)
		}
	case errors.Is(err, fs.ErrNotExist) && !explicit:
		// No file at the default location: rely on env overrides + defaults.
	case err != nil:
		return nil, fmt.Errorf("reading config %s: %w", path, err)
	}

	if err := applyEnvOverrides(&cfg); err != nil {
		return nil, err
	}
	applyDefaults(&cfg)
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("invalid config %s: %w", path, err)
	}
	return &cfg, nil
}

// Validate checks required fields and ranges.
func (c *Config) Validate() error {
	var missing []string
	if c.Postgres.Host == "" {
		missing = append(missing, "postgres.host")
	}
	if c.Postgres.Database == "" {
		missing = append(missing, "postgres.database")
	}
	if c.Postgres.User == "" {
		missing = append(missing, "postgres.user")
	}
	if len(missing) > 0 {
		return fmt.Errorf("missing required settings: %v", missing)
	}
	if c.Postgres.Port < 1 || c.Postgres.Port > 65535 {
		return fmt.Errorf("postgres.port %d out of range 1-65535", c.Postgres.Port)
	}
	return nil
}

// ValidateAuth checks the settings the identity edge needs. The wall has
// no auth-off mode: a server that cannot authenticate anyone is not a
// server, so the caller fails fast on this error.
func (c *Config) ValidateAuth() error {
	var missing []string
	if c.Auth.Issuer == "" {
		missing = append(missing, "auth.issuer")
	}
	if c.Auth.ClientID == "" {
		missing = append(missing, "auth.client_id")
	}
	if c.Auth.RedirectBase == "" {
		missing = append(missing, "auth.redirect_base")
	}
	if len(missing) > 0 {
		return fmt.Errorf("auth not configured, missing: %s", strings.Join(missing, ", "))
	}
	return nil
}

// ValidateTimeseries checks the settings the timeseries ingest path needs.
// The server starts without them — metadata features are unaffected — but
// timeseries endpoints must report a clear "not configured" error until they
// are supplied: fail fast at the feature boundary rather than at boot.
func (c *Config) ValidateTimeseries() error {
	var missing []string
	if c.Trino.URL == "" {
		missing = append(missing, "trino.url")
	}
	if c.S3.Endpoint == "" {
		missing = append(missing, "s3.endpoint")
	}
	if c.S3.AccessKey == "" {
		missing = append(missing, "s3.access_key")
	}
	if c.S3.SecretKey == "" {
		missing = append(missing, "s3.secret_key")
	}
	if c.S3.StagingBucket == "" {
		missing = append(missing, "s3.staging_bucket")
	}
	if c.S3.WarehouseBucket == "" {
		missing = append(missing, "s3.warehouse_bucket")
	}
	if c.Ingest.Workers < 1 {
		missing = append(missing, "ingest.workers (>= 1)")
	}
	if c.Ingest.MaxUploadBytes < 1 {
		missing = append(missing, "ingest.max_upload_bytes (>= 1)")
	}
	if len(missing) > 0 {
		return fmt.Errorf("timeseries ingest not configured, missing: %s", strings.Join(missing, ", "))
	}
	return nil
}

// DSN builds a postgres:// connection string for the pgx driver, escaping the
// user and password as needed.
func (p Postgres) DSN() string {
	u := &url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(p.User, p.Password),
		Host:   net.JoinHostPort(p.Host, strconv.Itoa(p.Port)),
		Path:   "/" + p.Database,
	}
	q := u.Query()
	q.Set("sslmode", p.SSLMode)
	u.RawQuery = q.Encode()
	return u.String()
}

// applyEnvOverrides lets any setting be overridden (or supplied entirely) via
// environment variables, which is how local `go run` works without a config
// file. Empty values are ignored so the file (or defaults) still applies.
func applyEnvOverrides(cfg *Config) error {
	stringOverrides := []struct {
		env string
		dst *string
	}{
		{"REDATA_POSTGRES_HOST", &cfg.Postgres.Host},
		{"REDATA_POSTGRES_DATABASE", &cfg.Postgres.Database},
		{"REDATA_POSTGRES_USER", &cfg.Postgres.User},
		{"REDATA_POSTGRES_PASSWORD", &cfg.Postgres.Password},
		{"REDATA_POSTGRES_SSLMODE", &cfg.Postgres.SSLMode},
		{"REDATA_STATIC_DIR", &cfg.StaticDir},
		{"REDATA_DOCS_DIR", &cfg.DocsDir},
		{"REDATA_TRINO_URL", &cfg.Trino.URL},
		{"REDATA_TRINO_USER", &cfg.Trino.User},
		{"REDATA_TRINO_CATALOG", &cfg.Trino.Catalog},
		{"REDATA_TRINO_NAMESPACE", &cfg.Trino.Namespace},
		{"REDATA_TRINO_STAGING_CATALOG", &cfg.Trino.StagingCatalog},
		{"REDATA_S3_ENDPOINT", &cfg.S3.Endpoint},
		{"REDATA_S3_REGION", &cfg.S3.Region},
		{"REDATA_S3_ACCESS_KEY", &cfg.S3.AccessKey},
		{"REDATA_S3_SECRET_KEY", &cfg.S3.SecretKey},
		{"REDATA_S3_STAGING_BUCKET", &cfg.S3.StagingBucket},
		{"REDATA_S3_WAREHOUSE_BUCKET", &cfg.S3.WarehouseBucket},
		{"REDATA_S3_ARTIFACTS_BUCKET", &cfg.S3.ArtifactsBucket},
		{"REDATA_AUTH_ISSUER", &cfg.Auth.Issuer},
		{"REDATA_AUTH_INTERNAL_ORIGIN", &cfg.Auth.InternalOrigin},
		{"REDATA_AUTH_CLIENT_ID", &cfg.Auth.ClientID},
		{"REDATA_AUTH_REDIRECT_BASE", &cfg.Auth.RedirectBase},
		{"REDATA_ADMIN_EMAIL", &cfg.Auth.AdminEmail},
		{"REDATA_BOOTSTRAP_TOKEN", &cfg.Auth.BootstrapToken},
	}
	for _, o := range stringOverrides {
		if v, ok := os.LookupEnv(o.env); ok && v != "" {
			*o.dst = v
		}
	}

	if v, ok := os.LookupEnv("REDATA_POSTGRES_PORT"); ok && v != "" {
		port, err := strconv.Atoi(v)
		if err != nil {
			return fmt.Errorf("REDATA_POSTGRES_PORT %q is not a number", v)
		}
		cfg.Postgres.Port = port
	}
	if v, ok := os.LookupEnv("REDATA_S3_PATH_STYLE"); ok && v != "" {
		pathStyle, err := strconv.ParseBool(v)
		if err != nil {
			return fmt.Errorf("REDATA_S3_PATH_STYLE %q is not a boolean", v)
		}
		cfg.S3.PathStyle = &pathStyle
	}
	if v, ok := os.LookupEnv("REDATA_INGEST_WORKERS"); ok && v != "" {
		workers, err := strconv.Atoi(v)
		if err != nil {
			return fmt.Errorf("REDATA_INGEST_WORKERS %q is not a number", v)
		}
		cfg.Ingest.Workers = workers
	}
	if v, ok := os.LookupEnv("REDATA_INGEST_MAX_UPLOAD_BYTES"); ok && v != "" {
		maxBytes, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return fmt.Errorf("REDATA_INGEST_MAX_UPLOAD_BYTES %q is not a number", v)
		}
		cfg.Ingest.MaxUploadBytes = maxBytes
	}
	if v, ok := os.LookupEnv("REDATA_ARTIFACT_MAX_BYTES"); ok && v != "" {
		maxBytes, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return fmt.Errorf("REDATA_ARTIFACT_MAX_BYTES %q is not a number", v)
		}
		cfg.Artifacts.MaxBytes = maxBytes
	}
	return nil
}

func applyDefaults(cfg *Config) {
	if cfg.Postgres.Port == 0 {
		cfg.Postgres.Port = 5432
	}
	if cfg.Postgres.SSLMode == "" {
		cfg.Postgres.SSLMode = "disable"
	}
	// Timeseries defaults: catalog/namespace naming matches deploy/trino;
	// bucket names match the compose/k8s warehouse layout. The Trino user
	// is sent as X-Trino-User (required by deployments without anonymous
	// statement submission) and identifies reData in query audit logs.
	if cfg.Trino.User == "" {
		cfg.Trino.User = "redata"
	}
	if cfg.Trino.Catalog == "" {
		cfg.Trino.Catalog = "iceberg"
	}
	if cfg.Trino.Namespace == "" {
		cfg.Trino.Namespace = "telemetry"
	}
	if cfg.Trino.StagingCatalog == "" {
		cfg.Trino.StagingCatalog = "staging"
	}
	if cfg.S3.Region == "" {
		cfg.S3.Region = "us-east-1"
	}
	if cfg.S3.PathStyle == nil {
		pathStyle := true
		cfg.S3.PathStyle = &pathStyle
	}
	if cfg.S3.StagingBucket == "" {
		cfg.S3.StagingBucket = "redata-timeseries-staging"
	}
	if cfg.S3.WarehouseBucket == "" {
		cfg.S3.WarehouseBucket = "redata-timeseries-storage"
	}
	if cfg.S3.ArtifactsBucket == "" {
		cfg.S3.ArtifactsBucket = "redata-artifacts"
	}
	if cfg.Ingest.Workers == 0 {
		cfg.Ingest.Workers = 2
	}
	if cfg.Ingest.MaxUploadBytes == 0 {
		cfg.Ingest.MaxUploadBytes = 8 << 30 // 8 GiB
	}
	if cfg.Artifacts.MaxBytes == 0 {
		// The mockup's 148 MB video passes; a gigabyte wants multipart
		// resumable uploads, which is v2 territory (artifacts design D4).
		cfg.Artifacts.MaxBytes = 512 << 20
	}
}
