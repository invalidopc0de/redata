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
# Unknown sections (trino, s3) must be ignored gracefully.
trino:
  host: http://trino
  port: 8080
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
