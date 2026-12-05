package ingest

import "strings"

// SanitizeColumn maps a parquet column name to a safe, unquoted Trino/Iceberg
// identifier (design: "Identifier sanitization & name mapping").
//
// Rules: lowercase; every character outside [a-z0-9_] becomes an underscore
// (runs collapse to one); leading and trailing underscores are trimmed; a
// leading digit gets an underscore prefix; a trailing underscore is appended
// when the result is a keyword we refuse to use as a bare identifier. Two
// source columns that sanitize to the same identifier are rejected by the
// caller with a clear error — silent suffixing would decouple channel names
// from column names.
//
// The reserved-word list is best effort: if Trino still rejects an
// identifier, the DDL error surfaces on the ingest job.
func SanitizeColumn(name string) string {
	var b strings.Builder
	prevUnderscore := false
	for _, r := range strings.ToLower(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevUnderscore = false
		default:
			if !prevUnderscore && b.Len() > 0 {
				b.WriteByte('_')
				prevUnderscore = true
			}
		}
	}
	s := strings.Trim(b.String(), "_")
	if s == "" {
		return "col"
	}
	if s[0] >= '0' && s[0] <= '9' {
		s = "_" + s
	}
	if reservedIdentifiers[s] {
		s += "_"
	}
	return s
}

// reservedIdentifiers is a best-effort set of SQL keywords and type names we
// never emit as bare column identifiers.
var reservedIdentifiers = map[string]bool{
	// SQL keywords
	"all": true, "alter": true, "and": true, "any": true, "as": true,
	"asc": true, "begin": true, "between": true, "by": true, "case": true,
	"check": true, "commit": true, "constraint": true, "create": true,
	"cross": true, "current": true, "default": true, "delete": true,
	"desc": true, "distinct": true, "drop": true, "else": true, "end": true,
	"exists": true, "fetch": true, "filter": true, "for": true,
	"foreign": true, "from": true, "full": true, "grant": true, "group": true,
	"in": true, "inner": true, "insert": true, "intersect": true,
	"into": true, "is": true, "join": true, "key": true, "left": true,
	"like": true, "limit": true, "not": true, "null": true, "nulls": true,
	"offset": true, "on": true, "or": true, "order": true, "outer": true,
	"primary": true, "references": true, "right": true, "rollback": true,
	"select": true, "set": true, "some": true, "table": true, "then": true,
	"transaction": true, "union": true, "unique": true, "update": true,
	"using": true, "values": true, "when": true, "where": true, "with": true,
	// Type names and time keywords (cheap insurance; Trino accepts some of
	// these bare, but a trailing underscore costs nothing).
	"array": true, "bigint": true, "boolean": true, "char": true, "date": true,
	"decimal": true, "double": true, "float": true, "hour": true,
	"integer": true, "interval": true, "json": true, "map": true, "minute": true,
	"month": true, "numeric": true, "real": true, "row": true, "second": true,
	"smallint": true, "text": true, "time": true, "timestamp": true,
	"tinyint": true, "varchar": true, "year": true, "zone": true,
}
