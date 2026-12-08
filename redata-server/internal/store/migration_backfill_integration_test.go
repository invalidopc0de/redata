package store

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
)

// migrateTo applies the embedded migrations to dsn's database, stopping after
// version target (target <= 0 applies everything pending). The backfill test
// uses it to stage a pre-00006 database, then migrate it forward.
func migrateTo(ctx context.Context, dsn string, target int64) error {
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return fmt.Errorf("opening postgres: %w", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	migrations, err := fs.Sub(migrationFS, "migrations")
	if err != nil {
		return fmt.Errorf("preparing embedded migrations: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations)
	if err != nil {
		return fmt.Errorf("initializing migrator: %w", err)
	}
	defer provider.Close()

	if target > 0 {
		if _, err := provider.UpTo(ctx, target); err != nil {
			return fmt.Errorf("applying migrations up to %d: %w", target, err)
		}
		return nil
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("applying migrations: %w", err)
	}
	return nil
}

// TestMigration00006BackfillsLegacyChannels exercises the upgrade path the
// fresh-database integration tests never see (review CR-1-6a): a database
// created before the streams slice carries channels with neither stream nor
// qualified name. Migration 00006 must give every such run its implicit ”
// stream, backfill its channels into it (qualified_name = name), and swap the
// per-run name uniqueness for per-run qualified-name uniqueness.
//
// The test builds a scratch database on the test server (the redata role is
// the container's superuser), migrates it to v5, seeds legacy-shaped rows,
// migrates it forward, and asserts the result. The shared test database is
// never touched; the scratch database is dropped on the way out.
func TestMigration00006BackfillsLegacyChannels(t *testing.T) {
	base := os.Getenv("REDATA_TEST_POSTGRES_URL")
	if base == "" {
		t.Skip("REDATA_TEST_POSTGRES_URL not set; skipping integration tests")
	}
	ctx := context.Background()

	baseURL, err := url.Parse(base)
	if err != nil {
		t.Fatalf("parsing REDATA_TEST_POSTGRES_URL: %v", err)
	}
	adminURL := *baseURL
	adminURL.Path = "/postgres" // maintenance connection: CREATE/DROP DATABASE
	scratchURL := *baseURL
	scratchURL.Path = "/redata_backfill_test"
	scratchDSN := scratchURL.String()

	admin, err := sql.Open("pgx", adminURL.String())
	if err != nil {
		t.Fatalf("opening admin connection: %v", err)
	}
	t.Cleanup(func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if _, err := admin.ExecContext(dropCtx, `DROP DATABASE IF EXISTS redata_backfill_test`); err != nil {
			t.Errorf("dropping scratch database: %v", err)
		}
		admin.Close()
	})
	// A fixed name is fine — the test owns it. Drop first so a crashed run
	// does not block the next one. CREATE DATABASE cannot run inside a
	// transaction; database/sql is autocommit.
	if _, err := admin.ExecContext(ctx, `DROP DATABASE IF EXISTS redata_backfill_test`); err != nil {
		t.Fatalf("dropping leftover scratch database: %v", err)
	}
	if _, err := admin.ExecContext(ctx, `CREATE DATABASE redata_backfill_test`); err != nil {
		t.Fatalf("creating scratch database: %v", err)
	}

	// Stage the pre-00006 state: migrations 1-5, then legacy-shaped rows.
	if err := migrateTo(ctx, scratchDSN, 5); err != nil {
		t.Fatalf("migrating scratch database to v5: %v", err)
	}
	db, err := sql.Open("pgx", scratchDSN)
	if err != nil {
		t.Fatalf("opening scratch connection: %v", err)
	}
	var staged int64
	if err := db.QueryRowContext(ctx, `SELECT max(version_id) FROM goose_db_version`).Scan(&staged); err != nil {
		db.Close()
		t.Fatalf("reading staged goose version: %v", err)
	}
	if staged != 5 {
		db.Close()
		t.Fatalf("staged goose version = %d, want 5 (00006 must not apply yet)", staged)
	}
	runID := uuid.New()
	if _, err := db.ExecContext(ctx,
		`INSERT INTO redata_runs (run_id, name) VALUES ($1, $2)`, runID, "legacy run"); err != nil {
		db.Close()
		t.Fatalf("seeding legacy run: %v", err)
	}
	for _, name := range []string{"altitude", "battery.voltage"} {
		if _, err := db.ExecContext(ctx,
			`INSERT INTO redata_ts_channels (run_id, name, source_column, iceberg_column, row_count)
			 VALUES ($1, $2, $2, $2, $3)`, runID, name, int64(10)); err != nil {
			db.Close()
			t.Fatalf("seeding legacy channel %q: %v", name, err)
		}
	}
	db.Close()

	// Migrate forward: 00006 applies the backfill + constraint swap.
	if err := migrateTo(ctx, scratchDSN, 0); err != nil {
		t.Fatalf("migrating scratch database forward: %v", err)
	}

	q, err := sql.Open("pgx", scratchDSN)
	if err != nil {
		t.Fatalf("opening scratch connection: %v", err)
	}
	defer q.Close()

	// The run's implicit stream exists, and it is the only one.
	var streamID uuid.UUID
	var label string
	if err := q.QueryRowContext(ctx,
		`SELECT stream_id, label FROM redata_streams WHERE run_id = $1`, runID).
		Scan(&streamID, &label); err != nil {
		t.Fatalf("reading backfilled stream: %v", err)
	}
	if label != "" {
		t.Errorf("backfilled stream label = %q, want the implicit '' stream", label)
	}
	var streamCount int
	if err := q.QueryRowContext(ctx,
		`SELECT count(*) FROM redata_streams WHERE run_id = $1`, runID).Scan(&streamCount); err != nil {
		t.Fatalf("counting streams: %v", err)
	}
	if streamCount != 1 {
		t.Errorf("stream count = %d, want 1", streamCount)
	}

	// Both legacy channels landed in it, with qualified_name = name.
	rows, err := q.QueryContext(ctx,
		`SELECT name, qualified_name, stream_id FROM redata_ts_channels
		 WHERE run_id = $1 ORDER BY name`, runID)
	if err != nil {
		t.Fatalf("reading backfilled channels: %v", err)
	}
	defer rows.Close()
	seen := 0
	for rows.Next() {
		var name, qualified string
		var chStream uuid.UUID
		if err := rows.Scan(&name, &qualified, &chStream); err != nil {
			t.Fatalf("scanning channel: %v", err)
		}
		seen++
		if qualified != name {
			t.Errorf("channel %q: qualified_name = %q, want the bare name", name, qualified)
		}
		if chStream != streamID {
			t.Errorf("channel %q: stream_id %v, want the implicit stream %v", name, chStream, streamID)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterating channels: %v", err)
	}
	if seen != 2 {
		t.Errorf("backfilled channel count = %d, want 2", seen)
	}

	// The constraint swap: per-run qualified-name uniqueness in, per-run
	// name uniqueness out.
	var hasNew, hasOld int
	if err := q.QueryRowContext(ctx,
		`SELECT count(*) FROM pg_constraint
		 WHERE conrelid = 'redata_ts_channels'::regclass
		   AND conname = 'redata_ts_channels_run_id_qualified_name_key'`).Scan(&hasNew); err != nil {
		t.Fatalf("checking new constraint: %v", err)
	}
	if err := q.QueryRowContext(ctx,
		`SELECT count(*) FROM pg_constraint
		 WHERE conrelid = 'redata_ts_channels'::regclass
		   AND conname = 'redata_ts_channels_run_id_name_key'`).Scan(&hasOld); err != nil {
		t.Fatalf("checking old constraint: %v", err)
	}
	if hasNew != 1 || hasOld != 0 {
		t.Errorf("constraint swap: new = %d (want 1), old = %d (want 0)", hasNew, hasOld)
	}

	// Functional proof of the new model: a second stream may carry a channel
	// whose BARE name equals the backfilled one (the old uniqueness would
	// reject it); the qualified-name uniqueness still bites on a true
	// collision.
	if _, err := q.ExecContext(ctx,
		`INSERT INTO redata_streams (run_id, label) VALUES ($1, 'fc1')`, runID); err != nil {
		t.Fatalf("creating fc1 stream on migrated database: %v", err)
	}
	const dupQualified = `INSERT INTO redata_ts_channels
	   (run_id, stream_id, name, qualified_name, source_column, iceberg_column)
	 VALUES ($1,
	         (SELECT stream_id FROM redata_streams WHERE run_id = $1 AND label = 'fc1'),
	         'altitude', 'fc1.altitude', 'altitude', 'fc1_altitude')`
	if _, err := q.ExecContext(ctx, dupQualified, runID); err != nil {
		t.Errorf("same bare name under a different stream rejected on the migrated database: %v", err)
	}
	if _, err := q.ExecContext(ctx, dupQualified, runID); err == nil {
		t.Error("duplicate qualified name accepted on the migrated database; want a unique violation")
	}
}
