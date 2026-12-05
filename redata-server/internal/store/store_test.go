package store

import (
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestMapErrNil(t *testing.T) {
	if err := mapErr(nil); err != nil {
		t.Errorf("mapErr(nil) = %v, want nil", err)
	}
}

func TestMapErrNoRows(t *testing.T) {
	for _, err := range []error{sql.ErrNoRows, pgx.ErrNoRows} {
		if !errors.Is(mapErr(err), ErrNotFound) {
			t.Errorf("mapErr(%v) = %v, want ErrNotFound", err, mapErr(err))
		}
	}
}

func TestMapErrConstraintViolations(t *testing.T) {
	fk := mapErr(&pgconn.PgError{Code: "23503", ConstraintName: "runs_system_fkey"})
	if !errors.Is(fk, ErrNotFound) {
		t.Errorf("foreign key violation = %v, want ErrNotFound", fk)
	}
	if !strings.Contains(fk.Error(), "runs_system_fkey") {
		t.Errorf("foreign key error %q should keep the constraint name for logs", fk)
	}

	uq := mapErr(&pgconn.PgError{Code: "23505", ConstraintName: "systems_name_key"})
	if !errors.Is(uq, ErrAlreadyExists) {
		t.Errorf("unique violation = %v, want ErrAlreadyExists", uq)
	}
	if !strings.Contains(uq.Error(), "systems_name_key") {
		t.Errorf("unique error %q should keep the constraint name for logs", uq)
	}
}

func TestMapErrPassesThroughOthers(t *testing.T) {
	other := errors.New("connection reset by peer")
	if got := mapErr(other); !errors.Is(got, other) {
		t.Errorf("mapErr(other) = %v, want the original error", got)
	}

	// A PgError with an unrelated SQLSTATE must pass through untouched.
	otherPg := &pgconn.PgError{Code: "42P01"} // undefined_table
	if got := mapErr(otherPg); !errors.Is(got, otherPg) {
		t.Errorf("mapErr(otherPg) = %v, want the original error", got)
	}
}
