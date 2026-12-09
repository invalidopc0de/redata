// Package trino is reData's query-engine client: a thin database/sql
// wrapper around the official Trino driver plus the metadata queries the
// ingest pipeline needs. Queries use fully-qualified names
// (catalog.schema.table); no default catalog or schema is configured.
package trino

import (
	"context"
	"database/sql"
	"fmt"
	url2 "net/url"
	"strings"
	"time"

	_ "github.com/trinodb/trino-go-client/trino" // registers the "trino" driver
)

// connectTimeout bounds a single startup reachability check.
const connectTimeout = 5 * time.Second

// retryInterval is the pause between startup reachability attempts.
const retryInterval = 3 * time.Second

// startupBudget bounds the startup retries: the server tolerates Trino
// arriving seconds late — a simultaneous stack restart was observed to
// exit(1) on "trino: server is still starting" — but still refuses to run
// against a genuinely dead engine (REQ-startup.fail-fast, now bounded
// rather than instant).
const startupBudget = 90 * time.Second

// queryTimeout bounds every statement against Trino. The driver honours
// context cancellation end-to-end (HTTP requests carry the ctx, the poll
// loop checks ctx.Done), so a dead or hung coordinator fails the statement
// instead of freezing the caller — an ingest worker can otherwise hang
// indefinitely on an established socket to a stopped Trino, and its run's
// queued jobs cannot drain until a server restart. The bound is generous
// on purpose: legitimate dense work (a 10^9-row plot window, a multi-GB
// load) must finish; a zombie must not last forever.
const queryTimeout = 15 * time.Minute

// Client executes statements against a Trino coordinator.
type Client struct {
	db *sql.DB
}

// New connects to url (e.g. http://trino:8080) as user and verifies
// reachability with bounded retries: up to startupBudget of pinging a
// still-starting engine, then failing fast — the server should not
// discover a dead engine mid-ingest (REQ-startup.fail-fast), and should
// not die merely because the engine starts a few seconds later.
//
// user becomes X-Trino-User via the DSN's userinfo — Trino deployments
// without anonymous statement submission reject requests that lack it (the
// driver omits the header when the DSN carries no user), and it gives
// reData an identifiable identity in Trino's audit log.
func New(url, user string) (*Client, error) {
	db, err := sql.Open("trino", buildDSN(url, user))
	if err != nil {
		return nil, fmt.Errorf("opening trino connection: %w", err)
	}
	deadline := time.Now().Add(startupBudget)
	var lastErr error
	for {
		ctx, cancel := context.WithTimeout(context.Background(), connectTimeout)
		lastErr = db.PingContext(ctx)
		cancel()
		if lastErr == nil {
			return &Client{db: db}, nil
		}
		next := time.Now().Add(retryInterval)
		if next.After(deadline) {
			break
		}
		time.Sleep(time.Until(next))
	}
	db.Close()
	return nil, fmt.Errorf("connecting to trino at %s after %s of retries: %w",
		url, startupBudget, lastErr)
}

// buildDSN injects user into the URL's userinfo when absent (a DSN that
// already carries a user wins; an empty user leaves the URL untouched).
func buildDSN(url, user string) string {
	if user == "" {
		return url
	}
	u, err := url2.Parse(url)
	if err != nil {
		return url // let sql.Open surface the parse error
	}
	if u.User != nil {
		return url
	}
	u.User = url2.User(user)
	return u.String()
}

// Close releases the connection pool.
func (c *Client) Close() { c.db.Close() }

// Exec runs a statement (DDL, INSERT) and waits for completion. Long loads
// are fine: the driver polls the query until it finishes. Every statement
// carries queryTimeout so a hung coordinator fails the job instead of
// freezing the worker.
func (c *Client) Exec(ctx context.Context, query string) error {
	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	_, err := c.db.ExecContext(ctx, query)
	return err
}

// ExecCount runs a DML statement and returns the number of rows it wrote.
// The Trino driver surfaces the statement's updateCount through
// database/sql's RowsAffected (verified in the vendored driver:
// driverRows.rowsAffected = queryResponse.UpdateCount), which is how the
// MERGE dedup load counts inserted rows (design D15).
func (c *Client) ExecCount(ctx context.Context, query string) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	res, err := c.db.ExecContext(ctx, query)
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("reading rows affected: %w", err)
	}
	return n, nil
}

// TableColumns returns a table's columns (name -> normalized type) via
// SHOW COLUMNS. present is false when the table does not exist — checked
// through the catalog's information_schema rather than sniffing error
// strings for TABLE_NOT_FOUND.
func (c *Client) TableColumns(ctx context.Context, catalog, schema, table string) (columns map[string]string, present bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	var count int
	existsSQL := fmt.Sprintf(
		"SELECT count(*) FROM %s.information_schema.tables WHERE table_schema = %s AND table_name = %s",
		catalog, SQLLiteral(schema), SQLLiteral(table))
	if err := c.db.QueryRowContext(ctx, existsSQL).Scan(&count); err != nil {
		return nil, false, fmt.Errorf("checking existence of %s.%s.%s: %w", catalog, schema, table, err)
	}
	if count == 0 {
		return nil, false, nil
	}

	rows, err := c.db.QueryContext(ctx,
		fmt.Sprintf("SHOW COLUMNS FROM %s.%s.%s", catalog, schema, table))
	if err != nil {
		return nil, false, fmt.Errorf("showing columns of %s.%s.%s: %w", catalog, schema, table, err)
	}
	defer rows.Close()

	columns = map[string]string{}
	for rows.Next() {
		// SHOW COLUMNS yields (Column, Type, Extra, Comment) on modern Trino.
		var name, typ, extra, comment string
		if err := rows.Scan(&name, &typ, &extra, &comment); err != nil {
			return nil, false, fmt.Errorf("scanning columns of %s.%s.%s: %w", catalog, schema, table, err)
		}
		columns[name] = NormalizeType(typ)
	}
	if err := rows.Err(); err != nil {
		return nil, false, fmt.Errorf("reading columns of %s.%s.%s: %w", catalog, schema, table, err)
	}
	return columns, true, nil
}

// QueryRows runs a SELECT and returns every row, each column decoded by the
// driver into its natural Go type (float64, string, time.Time, nil for NULL).
// The plot path scans into any-shaped rows because the column types are
// known by construction, not by the client.
func (c *Client) QueryRows(ctx context.Context, query string) ([][]any, error) {
	ctx, cancel := context.WithTimeout(ctx, queryTimeout)
	defer cancel()
	rows, err := c.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("querying: %w", err)
	}
	defer rows.Close()

	types, err := rows.ColumnTypes()
	if err != nil {
		return nil, fmt.Errorf("reading column types: %w", err)
	}

	var out [][]any
	for rows.Next() {
		vals := make([]any, len(types))
		ptrs := make([]any, len(types))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, fmt.Errorf("scanning row: %w", err)
		}
		out = append(out, vals)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading rows: %w", err)
	}
	return out, nil
}

// NormalizeType makes type strings comparable across sources: lowercase,
// spaces removed ("decimal(10, 2)" and "DECIMAL(10,2)" both normalize to
// "decimal(10,2)").
func NormalizeType(t string) string {
	return strings.ToLower(strings.ReplaceAll(t, " ", ""))
}

// SQLLiteral quotes a string as a single-quoted SQL literal.
func SQLLiteral(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// QuoteIdent quotes an identifier (column or table name) as a Trino
// double-quoted ident, doubling any embedded quote. Catalog-sourced names
// (channel columns, reserved columns) can contain anything a source header
// carried; quoting makes them inert inside the statement by construction.
func QuoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// TimestampLayout is Trino's TIMESTAMP literal format: fixed six fractional
// digits, so a rendered literal round-trips microsecond precision exactly
// (the storage floor; the digits also render losslessly over legacy
// millisecond-declared columns, whose stored values are microsecond-native).
const TimestampLayout = "2006-01-02 15:04:05.000000"

// TimestampLiteral renders a time as a Trino TIMESTAMP literal in UTC —
// the form every query's time bounds and window predicates use. The input
// is assumed to come from a parsed value (catalog bounds, request instants),
// never a client string.
func TimestampLiteral(t time.Time) string {
	return t.UTC().Format(TimestampLayout)
}
