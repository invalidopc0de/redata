// Package config loads reData server configuration from a YAML file with
// environment-variable overrides.
//
// The canonical location is /etc/redata/redata.yaml (mounted by the k8s
// deployment), overridable with $REDATA_CONFIG or by passing an explicit path
// to Load. Sections for future roadmap items (trino, s3) may appear in the
// file; they are ignored until those slices land.
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"strconv"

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

// Config is the full server configuration.
type Config struct {
	Postgres  Postgres `yaml:"postgres"`
	StaticDir string   `yaml:"static_dir"`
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
	return nil
}

func applyDefaults(cfg *Config) {
	if cfg.Postgres.Port == 0 {
		cfg.Postgres.Port = 5432
	}
	if cfg.Postgres.SSLMode == "" {
		cfg.Postgres.SSLMode = "disable"
	}
}
