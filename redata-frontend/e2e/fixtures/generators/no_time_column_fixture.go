// Generates e2e/fixtures/no-time-column.parquet — a valid wide Parquet with
// NO timestamp column. The server's time-column resolution must fail on it
// (D6), producing a FAILED ingest job for the e2e error-path test.
//
// Run from the redata-server module so the vendored parquet-go resolves:
//   cd redata-server && go run ../redata-frontend/e2e/fixtures/generators/no_time_column_fixture.go \
//     ../redata-frontend/e2e/fixtures/no-time-column.parquet
package main

import (
	"log"
	"math"
	"os"

	"github.com/parquet-go/parquet-go"
)

type fixtureRow struct {
	Thrust float64 `parquet:"thrust [lbf]"`
	Ego    float64 `parquet:"ego"`
}

const rows = 60

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: gen_fixture_notime.go <out.parquet>")
	}
	f, err := os.Create(os.Args[1])
	if err != nil {
		log.Fatalf("creating output: %v", err)
	}
	w := parquet.NewWriter(f)
	for i := range rows {
		phase := 2 * math.Pi * float64(i) / float64(rows-1)
		if err := w.Write(fixtureRow{Thrust: 1200 + 300*math.Sin(phase), Ego: 10 + 40*math.Sin(2*phase)}); err != nil {
			log.Fatalf("writing row %d: %v", i, err)
		}
	}
	if err := w.Close(); err != nil {
		log.Fatalf("closing writer: %v", err)
	}
	if err := f.Close(); err != nil {
		log.Fatalf("closing file: %v", err)
	}
	log.Printf("wrote %s (%d rows, no time column)", os.Args[1], rows)
}
