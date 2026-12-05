package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	_ "github.com/jackc/pgx/v5/stdlib" // registers the "pgx" database/sql driver
	"github.com/pressly/goose/v3"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

// migrationTimeout bounds schema migration at startup.
const migrationTimeout = 60 * time.Second

// Postgres is the PostgreSQL implementation of the store interfaces.
//
// Queries run through a pgx connection pool. goose (the migration library)
// requires database/sql, so Open briefly stands up a stdlib connection to
// apply the embedded migrations and closes it again.
type Postgres struct {
	pool *pgxpool.Pool
}

// Open connects to dsn, brings the schema up to date with the embedded
// migrations, and returns a ready store. Any error is fatal for the caller:
// the server fails fast at startup rather than running half-connected.
func Open(ctx context.Context, dsn string) (*Postgres, error) {
	if err := migrate(ctx, dsn); err != nil {
		return nil, err
	}

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("creating postgres pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connecting to postgres: %w", err)
	}
	return &Postgres{pool: pool}, nil
}

// Close releases the connection pool.
func (p *Postgres) Close() {
	p.pool.Close()
}

// migrate applies the embedded migrations over a short-lived database/sql
// connection (goose's required interface). Migrations are serial; one
// connection is all they need.
func migrate(ctx context.Context, dsn string) error {
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return fmt.Errorf("opening postgres for migrations: %w", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	migCtx, cancel := context.WithTimeout(ctx, migrationTimeout)
	defer cancel()

	if err := db.PingContext(migCtx); err != nil {
		return fmt.Errorf("connecting to postgres for migrations: %w", err)
	}

	migrations, err := fs.Sub(migrationFS, "migrations")
	if err != nil {
		return fmt.Errorf("preparing embedded migrations: %w", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations)
	if err != nil {
		return fmt.Errorf("initializing migrator: %w", err)
	}
	defer provider.Close()

	if _, err := provider.Up(migCtx); err != nil {
		return fmt.Errorf("applying migrations: %w", err)
	}
	return nil
}

// mapErr translates driver and constraint errors into the package's sentinel
// errors so resolvers can map them to user-facing GraphQL messages.
// Constraint violations keep the constraint name for server-side logs.
func mapErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23503": // foreign_key_violation
			return fmt.Errorf("%w: %s", ErrNotFound, pgErr.ConstraintName)
		case "23505": // unique_violation
			return fmt.Errorf("%w: %s", ErrAlreadyExists, pgErr.ConstraintName)
		}
	}
	return err
}
