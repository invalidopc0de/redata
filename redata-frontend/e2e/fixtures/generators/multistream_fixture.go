// Generates e2e/fixtures/multistream-imu.parquet and
// multistream-gps.parquet — the two-stream pair a single run ingests
// (see the generators/ README).
//
// Why two files: the server resolves a file's stream label from its
// reserved stream_id column (design D2) — which must travel with msg_id
// (the dedup key is the (stream_id, msg_id) pair; both reserved columns
// present together or the job fails loud) — and one upload is one
// stream's group: a run's second stream arrives as its own file, and the
// run's Iceberg table widens additively (design D4). The labels share
// the "vehicle." prefix, so the explore tree's qualified-path trie
// merges that segment into ONE group with two stream boundaries beneath
// it; one leaf carries a unit (gyro [deg/s], the D6b convention) so the
// tree's leaf labels show name + unit at depth.
//
// Deterministic (no RNG): smooth sine curves, 60 rows at 1s intervals
// from 2026-12-01T00:00:00Z.
//
// Run from the redata-server module so the vendored parquet-go resolves:
//   cd redata-server && go run ../redata-frontend/e2e/fixtures/generators/multistream_fixture.go \
//     ../redata-frontend/e2e/fixtures/multistream-imu.parquet \
//     ../redata-frontend/e2e/fixtures/multistream-gps.parquet
package main

import (
	"log"
	"math"
	"os"
	"strconv"
	"time"

	"github.com/parquet-go/parquet-go"
)

type imuRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	MsgID     string    `parquet:"msg_id"`
	StreamID  string    `parquet:"stream_id"`
	Accel     float64   `parquet:"accel"`
	Gyro      float64   `parquet:"gyro [deg/s]"`
}

type gpsRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	MsgID     string    `parquet:"msg_id"`
	StreamID  string    `parquet:"stream_id"`
	Pos       float64   `parquet:"pos"`
}

const rows = 60

func writeAll[T any](path string, build func(i int) T) {
	f, err := os.Create(path)
	if err != nil {
		log.Fatalf("creating %s: %v", path, err)
	}
	w := parquet.NewWriter(f)
	for i := range rows {
		if err := w.Write(build(i)); err != nil {
			log.Fatalf("writing %s row %d: %v", path, i, err)
		}
	}
	if err := w.Close(); err != nil {
		log.Fatalf("closing %s: %v", path, err)
	}
	if err := f.Close(); err != nil {
		log.Fatalf("closing file %s: %v", path, err)
	}
	log.Printf("wrote %s (%d rows)", path, rows)
}

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: multistream_fixture.go <out-imu.parquet> <out-gps.parquet>")
	}
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	phase := func(i int) float64 {
		return 2 * math.Pi * float64(i) / (rows - 1)
	}

	writeAll(os.Args[1], func(i int) imuRow {
		return imuRow{
			Timestamp: start.Add(time.Duration(i) * time.Second),
			// The dedup key is the (stream_id, msg_id) pair — the reserved
			// columns must travel together (the server fails loud without
			// msg_id alongside stream_id, and msg_id is a STRING by
			// contract). Per-row-unique ids: every row ingests, none dedup.
			MsgID:    strconv.Itoa(i),
			StreamID: "vehicle.imu",
			Accel:    9.81 + 2*math.Sin(phase(i)),
			Gyro:     45 + 15*math.Sin(2*phase(i)),
		}
	})
	writeAll(os.Args[2], func(i int) gpsRow {
		return gpsRow{
			Timestamp: start.Add(time.Duration(i) * time.Second),
			MsgID:     strconv.Itoa(i),
			StreamID:  "vehicle.gps",
			Pos:       100 + 50*math.Sin(phase(i)),
		}
	})
}
