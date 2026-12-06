// Generates e2e/fixtures/telemetry-fixture.parquet — the small wide-format
// Parquet the frontend e2e suite uploads (see the generators/ README).
//
// Wide format, matching the mockups: a `timestamp` column (UTC, auto-detected
// by the server's D6 time-column resolution) plus two value columns using the
// D6b unit convention — `thrust [lbf]` (name "thrust", unit "lbf") and `ego`
// (no unit). 600 rows at 1s intervals from 2026-12-01T00:00:00Z, so the time
// range is exactly 00:00:00 → 00:09:59 UTC like the approved mockups.
// Values are deterministic (no RNG): smooth sine curves.
//
// Run from the redata-server module so the vendored parquet-go resolves:
//   cd redata-server && go run ../redata-frontend/e2e/fixtures/generators/telemetry_fixture.go \
//     ../redata-frontend/e2e/fixtures/telemetry-fixture.parquet
package main

import (
	"log"
	"math"
	"os"
	"time"

	"github.com/parquet-go/parquet-go"
)

type fixtureRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	Thrust    float64   `parquet:"thrust [lbf]"`
	Ego       float64   `parquet:"ego"`
}

const rows = 600

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: gen_fixture.go <out.parquet>")
	}
	f, err := os.Create(os.Args[1])
	if err != nil {
		log.Fatalf("creating output: %v", err)
	}
	w := parquet.NewWriter(f)
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i := range rows {
		phase := 2 * math.Pi * float64(i) / float64(rows-1)
		if err := w.Write(fixtureRow{
			Timestamp: start.Add(time.Duration(i) * time.Second),
			Thrust:    1200 + 300*math.Sin(phase),
			Ego:       10 + 40*math.Sin(2*phase),
		}); err != nil {
			log.Fatalf("writing row %d: %v", i, err)
		}
	}
	if err := w.Close(); err != nil {
		log.Fatalf("closing writer: %v", err)
	}
	if err := f.Close(); err != nil {
		log.Fatalf("closing file: %v", err)
	}
	log.Printf("wrote %s (%d rows)", os.Args[1], rows)
}
