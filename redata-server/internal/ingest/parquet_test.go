package ingest

import (
	"bytes"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/parquet-go/parquet-go"
)

// writeParquetFixture serializes rows to parquet bytes using the parquet-go
// reflect writer — fixtures are generated in-process, no external tooling.
// rows may be a single struct or a slice of structs (the writer takes one
// row at a time; the schema is inferred from the first).
func writeParquetFixture(t *testing.T, rows any) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := parquet.NewWriter(&buf)

	rv := reflect.ValueOf(rows)
	if rv.Kind() == reflect.Slice {
		for i := 0; i < rv.Len(); i++ {
			if err := w.Write(rv.Index(i).Interface()); err != nil {
				t.Fatalf("writing fixture row %d: %v", i, err)
			}
		}
	} else {
		if err := w.Write(rows); err != nil {
			t.Fatalf("writing fixture: %v", err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("closing fixture writer: %v", err)
	}
	return buf.Bytes()
}

func discoverFixture(t *testing.T, data []byte, override string) (FileSchema, error) {
	t.Helper()
	return DiscoverFileSchema(bytes.NewReader(data), int64(len(data)), override)
}

type wideRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	Thrust    float64   `parquet:"thrust [lbf]"`
	Ego       float64   `parquet:"ego"`
	Pressure  int64     `parquet:"pressure"`
}

func wideRows() []wideRow {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	return []wideRow{
		{Timestamp: base, Thrust: 1000, Ego: 250, Pressure: 14},
		{Timestamp: base.Add(time.Second), Thrust: 1050, Ego: 260, Pressure: 15},
		{Timestamp: base.Add(2 * time.Second), Thrust: 1100, Ego: 270, Pressure: 16},
	}
}

func TestDiscoverFileSchemaWide(t *testing.T) {
	data := writeParquetFixture(t, wideRows())
	schema, err := discoverFixture(t, data, "")
	if err != nil {
		t.Fatalf("DiscoverFileSchema: %v", err)
	}

	if schema.TimeColumn != "timestamp" {
		t.Errorf("TimeColumn = %q, want timestamp", schema.TimeColumn)
	}
	if schema.RowCount != 3 {
		t.Errorf("RowCount = %d, want 3", schema.RowCount)
	}
	if len(schema.Channels) != 3 {
		t.Fatalf("got %d channels, want 3: %+v", len(schema.Channels), schema.Channels)
	}

	thrust := schema.Channels[0]
	if thrust.SourceColumn != "thrust [lbf]" || thrust.Name != "thrust" ||
		thrust.Unit != "lbf" || thrust.IcebergColumn != "thrust" || thrust.SQLType != "double" {
		t.Errorf("thrust channel = %+v", thrust)
	}
	if schema.Channels[1].Name != "ego" || schema.Channels[1].SQLType != "double" {
		t.Errorf("ego channel = %+v", schema.Channels[1])
	}
	if schema.Channels[2].Name != "pressure" || schema.Channels[2].SQLType != "bigint" {
		t.Errorf("pressure channel = %+v", schema.Channels[2])
	}

	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if schema.TsMin == nil || !schema.TsMin.Equal(base) {
		t.Errorf("TsMin = %v, want %v", schema.TsMin, base)
	}
	wantMax := base.Add(2 * time.Second)
	if schema.TsMax == nil || !schema.TsMax.Equal(wantMax) {
		t.Errorf("TsMax = %v, want %v", schema.TsMax, wantMax)
	}
}

func TestDiscoverChannelMetadata(t *testing.T) {
	// The ingest contract declares per-channel metadata at the file
	// level — the Parquet format gives a column no schema metadata of
	// its own — as a JSON object mapping source columns to metadata.
	// Discovery distributes it by column; a file that declares nothing
	// (or something malformed) simply declares no metadata.
	type metaRow struct {
		Timestamp time.Time `parquet:"timestamp"`
		Mode      int64     `parquet:"mode"`
		Thrust    float64   `parquet:"thrust"`
	}
	write := func(t *testing.T, declaration *string) []byte {
		t.Helper()
		var buf bytes.Buffer
		w := parquet.NewWriter(&buf)
		base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		for i := range 2 {
			row := metaRow{
				Timestamp: base.Add(time.Duration(i) * time.Second),
				Mode:      int64(i),
				Thrust:    float64(i) * 10,
			}
			if err := w.Write(row); err != nil {
				t.Fatalf("writing metadata fixture row: %v", err)
			}
		}
		// The KV rides the footer: set after the first write (the
		// writer's metadata store exists once the row writer is up).
		if declaration != nil {
			w.SetKeyValueMetadata(channelMetadataKV, *declaration)
		}
		if err := w.Close(); err != nil {
			t.Fatalf("closing metadata fixture writer: %v", err)
		}
		return buf.Bytes()
	}

	t.Run("declared metadata lands on the named column", func(t *testing.T) {
		declaration := `{"mode": {"enum_map": {"0": "PAD_HOLD", "1": "IGNITION"}}}`
		schema, err := discoverFixture(t, write(t, &declaration), "")
		if err != nil {
			t.Fatalf("DiscoverFileSchema: %v", err)
		}
		if len(schema.Channels) != 2 {
			t.Fatalf("got %d channels, want 2: %+v", len(schema.Channels), schema.Channels)
		}
		mode, thrust := schema.Channels[0], schema.Channels[1]
		if mode.Name != "mode" || thrust.Name != "thrust" {
			t.Fatalf("channels = %+v, want mode then thrust (schema order)", schema.Channels)
		}
		if string(mode.Metadata) != `{"enum_map": {"0": "PAD_HOLD", "1": "IGNITION"}}` {
			t.Errorf("mode.Metadata = %s, want the declaration's value for the column", mode.Metadata)
		}
		if thrust.Metadata != nil {
			t.Errorf("thrust.Metadata = %s, want nil (the declaration does not name it)", thrust.Metadata)
		}
	})

	t.Run("a file without the declaration declares nothing", func(t *testing.T) {
		schema, err := discoverFixture(t, write(t, nil), "")
		if err != nil {
			t.Fatalf("DiscoverFileSchema: %v", err)
		}
		for _, ch := range schema.Channels {
			if ch.Metadata != nil {
				t.Errorf("%s.Metadata = %s, want nil", ch.Name, ch.Metadata)
			}
		}
	})

	t.Run("a malformed declaration is ignored, not fatal", func(t *testing.T) {
		broken := "not json"
		schema, err := discoverFixture(t, write(t, &broken), "")
		if err != nil {
			t.Fatalf("DiscoverFileSchema: %v", err)
		}
		for _, ch := range schema.Channels {
			if ch.Metadata != nil {
				t.Errorf("%s.Metadata = %s, want nil (malformed declaration)", ch.Name, ch.Metadata)
			}
		}
	})
}

func TestDiscoverTimestampNotFirst(t *testing.T) {
	type row struct {
		Thrust    float64   `parquet:"thrust"`
		Timestamp time.Time `parquet:"ts"`
	}
	data := writeParquetFixture(t, []row{{Thrust: 1, Timestamp: time.Unix(0, 0).UTC()}})

	schema, err := discoverFixture(t, data, "")
	if err != nil {
		t.Fatalf("DiscoverFileSchema: %v", err)
	}
	if schema.TimeColumn != "ts" {
		t.Errorf("TimeColumn = %q, want ts (only timestamp column)", schema.TimeColumn)
	}
	if len(schema.Channels) != 1 || schema.Channels[0].Name != "thrust" {
		t.Errorf("channels = %+v, want just thrust", schema.Channels)
	}
}

func TestDiscoverOverride(t *testing.T) {
	data := writeParquetFixture(t, wideRows())

	// Override naming the actual timestamp column is a no-op win.
	if _, err := discoverFixture(t, data, "timestamp"); err != nil {
		t.Errorf("override=timestamp: %v", err)
	}
	// Override naming a missing column errors and lists candidates.
	_, err := discoverFixture(t, data, "nope")
	if err == nil || !strings.Contains(err.Error(), "nope") ||
		!strings.Contains(err.Error(), "thrust [lbf]") {
		t.Errorf("override=nope err = %v, want mention of the column and candidates", err)
	}
	// Override naming a non-timestamp column errors clearly.
	_, err = discoverFixture(t, data, "pressure")
	if err == nil || !strings.Contains(err.Error(), "not a timestamp column") {
		t.Errorf("override=pressure err = %v, want 'not a timestamp column'", err)
	}
}

func TestDiscoverNoTimestampColumn(t *testing.T) {
	type row struct {
		Thrust   float64 `parquet:"thrust"`
		Pressure int64   `parquet:"pressure"`
	}
	data := writeParquetFixture(t, []row{{Thrust: 1, Pressure: 2}})

	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "no timestamp column") {
		t.Errorf("err = %v, want 'no timestamp column' guidance", err)
	}
}

func TestDiscoverRejectsNonNumeric(t *testing.T) {
	type row struct {
		Timestamp time.Time `parquet:"timestamp"`
		Label     string    `parquet:"label"`
		Thrust    float64   `parquet:"thrust"`
	}
	data := writeParquetFixture(t, []row{{Timestamp: time.Unix(0, 0).UTC(), Label: "x", Thrust: 1}})

	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), `"label"`) ||
		!strings.Contains(err.Error(), "numeric") {
		t.Errorf("err = %v, want rejection naming column \"label\"", err)
	}
}

// TestDiscoverAcceptsBoolean pins the channel-types slice's ingest
// acceptance: boolean columns are value channels now (a digital state is
// telemetry), mapped to Iceberg's boolean. Strings stay rejected (the
// test above) — enum codes ride as int64, never varchar.
func TestDiscoverAcceptsBoolean(t *testing.T) {
	type row struct {
		Timestamp time.Time `parquet:"timestamp"`
		Valve     bool      `parquet:"valve"`
		Limit     bool      `parquet:"limit_switch"`
	}
	data := writeParquetFixture(t, []row{
		{Timestamp: time.Unix(0, 0).UTC(), Valve: true, Limit: false},
	})
	schema, err := discoverFixture(t, data, "")
	if err != nil {
		t.Fatalf("DiscoverFileSchema: %v", err)
	}
	if len(schema.Channels) != 2 {
		t.Fatalf("got %d channels, want 2: %+v", len(schema.Channels), schema.Channels)
	}
	if schema.Channels[0].Name != "valve" || schema.Channels[0].SQLType != "boolean" {
		t.Errorf("valve channel = %+v, want SQLType boolean", schema.Channels[0])
	}
	if schema.Channels[1].Name != "limit_switch" || schema.Channels[1].SQLType != "boolean" {
		t.Errorf("limit channel = %+v, want SQLType boolean", schema.Channels[1])
	}
}

func TestDiscoverRejectsSanitizeCollision(t *testing.T) {
	type row struct {
		Timestamp time.Time `parquet:"timestamp"`
		A         float64   `parquet:"thrust"`
		B         float64   `parquet:"THRUST!"`
	}
	data := writeParquetFixture(t, []row{{Timestamp: time.Unix(0, 0).UTC(), A: 1, B: 2}})

	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "sanitize to the same identifier") {
		t.Errorf("err = %v, want sanitize-collision rejection", err)
	}
}

// reservedRow is a telemetry file carrying the reserved dedup columns
// (design D11): exact names, string-typed, alongside value channels.
type reservedRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	MsgID     string    `parquet:"msg_id"`
	StreamID  string    `parquet:"stream_id"`
	Thrust    float64   `parquet:"thrust [lbf]"`
}

func TestDiscoverReservedColumns(t *testing.T) {
	base := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	data := writeParquetFixture(t, []reservedRow{
		{Timestamp: base, MsgID: "1", StreamID: "fc1.imu_data", Thrust: 1000},
		{Timestamp: base.Add(time.Second), MsgID: "2", StreamID: "fc1.imu_data", Thrust: 1050},
	})

	schema, err := discoverFixture(t, data, "")
	if err != nil {
		t.Fatalf("DiscoverFileSchema: %v", err)
	}
	if !schema.HasMsgID || !schema.HasStreamID {
		t.Errorf("HasMsgID/HasStreamID = %v/%v, want true/true", schema.HasMsgID, schema.HasStreamID)
	}
	// Reserved columns are excluded from channels: not registered, not
	// unit-split, not counted.
	if len(schema.Channels) != 1 || schema.Channels[0].Name != "thrust" {
		t.Errorf("channels = %+v, want just thrust (reserved columns excluded)", schema.Channels)
	}
	if schema.RowCount != 2 {
		t.Errorf("RowCount = %d, want 2", schema.RowCount)
	}
	if schema.TimeColumn != "timestamp" {
		t.Errorf("TimeColumn = %q, want timestamp", schema.TimeColumn)
	}
}

func TestDiscoverReservedMustBeString(t *testing.T) {
	// msg_id as an integer: the dedup key is a string by contract (D11's
	// type analysis), and the column type is fixed per table at the first
	// msg_id ingest — so a non-string reserved column fails discovery.
	type msgRow struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgID     int64     `parquet:"msg_id"`
		StreamID  string    `parquet:"stream_id"`
		V         float64   `parquet:"v"`
	}
	data := writeParquetFixture(t, []msgRow{{Timestamp: time.Unix(0, 0).UTC(), MsgID: 1, StreamID: "s", V: 1}})
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), `"msg_id"`) ||
		!strings.Contains(err.Error(), "string") {
		t.Errorf("err = %v, want a string-type rejection naming msg_id", err)
	}

	type streamRow struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgID     string    `parquet:"msg_id"`
		StreamID  int64     `parquet:"stream_id"`
		V         float64   `parquet:"v"`
	}
	data = writeParquetFixture(t, []streamRow{{Timestamp: time.Unix(0, 0).UTC(), MsgID: "1", StreamID: 2, V: 1}})
	_, err = discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), `"stream_id"`) ||
		!strings.Contains(err.Error(), "string") {
		t.Errorf("err = %v, want a string-type rejection naming stream_id", err)
	}
}

func TestDiscoverReservedBothOrNeither(t *testing.T) {
	// The dedup key is the (stream_id, msg_id) pair: carrying one reserved
	// column without the other is rejected, in both directions.
	type msgOnly struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgID     string    `parquet:"msg_id"`
		V         float64   `parquet:"v"`
	}
	data := writeParquetFixture(t, []msgOnly{{Timestamp: time.Unix(0, 0).UTC(), MsgID: "1", V: 1}})
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "stream_id") ||
		!strings.Contains(err.Error(), "pair") {
		t.Errorf("err = %v, want msg_id-without-stream_id rejection", err)
	}

	type streamOnly struct {
		Timestamp time.Time `parquet:"timestamp"`
		StreamID  string    `parquet:"stream_id"`
		V         float64   `parquet:"v"`
	}
	data = writeParquetFixture(t, []streamOnly{{Timestamp: time.Unix(0, 0).UTC(), StreamID: "s", V: 1}})
	_, err = discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "msg_id") ||
		!strings.Contains(err.Error(), "pair") {
		t.Errorf("err = %v, want stream_id-without-msg_id rejection", err)
	}
}

func TestDiscoverRejectsReservedNameCollisions(t *testing.T) {
	// A unit-suffixed column resolves to the reserved channel name msg_id:
	// reserved names fail loudly, never silently remap (design D11).
	type unitForm struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgIDUnit float64   `parquet:"msg_id [counts]"`
		V         float64   `parquet:"v"`
	}
	data := writeParquetFixture(t, []unitForm{{Timestamp: time.Unix(0, 0).UTC(), MsgIDUnit: 1, V: 1}})
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "reserved") ||
		!strings.Contains(err.Error(), "msg_id") {
		t.Errorf("err = %v, want reserved-name rejection for the unit form", err)
	}

	// A case variant sanitizes to the reserved identifier: the run-table
	// namespace of msg_id/stream_id stays reserved for the dedup columns.
	type caseVariant struct {
		Timestamp time.Time `parquet:"timestamp"`
		A         float64   `parquet:"Msg_id"`
		V         float64   `parquet:"v"`
	}
	data = writeParquetFixture(t, []caseVariant{{Timestamp: time.Unix(0, 0).UTC(), A: 1, V: 1}})
	_, err = discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "reserved") ||
		!strings.Contains(err.Error(), "msg_id") {
		t.Errorf("err = %v, want reserved-identifier rejection for Msg_id", err)
	}

	// A string-typed unit form: the collision must be named, not masked by
	// the "must be numeric" type error (the reserved check runs before the
	// type check for exactly this).
	type stringUnitForm struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgIDUnit string    `parquet:"msg_id [counts]"`
		V         float64   `parquet:"v"`
	}
	data = writeParquetFixture(t, []stringUnitForm{{Timestamp: time.Unix(0, 0).UTC(), MsgIDUnit: "x", V: 1}})
	_, err = discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "reserved") ||
		strings.Contains(err.Error(), "numeric") {
		t.Errorf("err = %v, want the reserved collision named, not masked by the type error", err)
	}

	// The stream_id side of the identifier path (Stream_id sanitizes to
	// stream_id).
	type streamVariant struct {
		Timestamp time.Time `parquet:"timestamp"`
		A         float64   `parquet:"Stream_id"`
		V         float64   `parquet:"v"`
	}
	data = writeParquetFixture(t, []streamVariant{{Timestamp: time.Unix(0, 0).UTC(), A: 1, V: 1}})
	_, err = discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "reserved") ||
		!strings.Contains(err.Error(), "stream_id") {
		t.Errorf("err = %v, want reserved-identifier rejection for Stream_id", err)
	}
}

func TestDiscoverRejectsDuplicateReservedColumns(t *testing.T) {
	// Two columns named msg_id: the staging DDL declares each reserved
	// column once, so a duplicate would map ambiguously — discovery
	// rejects it. (The reflect writer accepts duplicate tags; the schema
	// carries both.)
	type dupRow struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgID1    string    `parquet:"msg_id"`
		MsgID2    string    `parquet:"msg_id"`
		V         float64   `parquet:"v"`
	}
	data := writeParquetFixture(t, []dupRow{{Timestamp: time.Unix(0, 0).UTC(), MsgID1: "a", MsgID2: "b", V: 1}})
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "duplicate reserved column") ||
		!strings.Contains(err.Error(), "msg_id") {
		t.Errorf("err = %v, want duplicate-reserved rejection", err)
	}
}

func TestDiscoverRejectsZeroChannels(t *testing.T) {
	// ts + the reserved pair is three leaves — past the <2 guard — but
	// there is no telemetry in it: without this rejection a job would
	// complete with zero channels.
	type idOnly struct {
		Timestamp time.Time `parquet:"timestamp"`
		MsgID     string    `parquet:"msg_id"`
		StreamID  string    `parquet:"stream_id"`
	}
	data := writeParquetFixture(t, []idOnly{{Timestamp: time.Unix(0, 0).UTC(), MsgID: "1", StreamID: "s"}})
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "no value channels") {
		t.Errorf("err = %v, want zero-channel rejection", err)
	}
}

func TestDiscoverRejectsSecondTimestamp(t *testing.T) {
	type row struct {
		T1 time.Time `parquet:"t1"`
		T2 time.Time `parquet:"t2"`
		V  float64   `parquet:"v"`
	}
	data := writeParquetFixture(t, []row{{T1: time.Unix(0, 0).UTC(), T2: time.Unix(0, 0).UTC(), V: 1}})

	// v1 allows exactly one time column per file: with t1 as the time
	// column, t2 is rejected as a value channel (and vice versa).
	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "only supported as the time column") {
		t.Errorf("err = %v, want second-timestamp rejection", err)
	}
}

func TestDiscoverSingleColumnRejected(t *testing.T) {
	type row struct {
		Timestamp time.Time `parquet:"timestamp"`
	}
	data := writeParquetFixture(t, []row{{Timestamp: time.Unix(0, 0).UTC()}})

	_, err := discoverFixture(t, data, "")
	if err == nil || !strings.Contains(err.Error(), "time column plus at least one value channel") {
		t.Errorf("err = %v, want single-column rejection", err)
	}
}

func TestDiscoverNotParquet(t *testing.T) {
	garbage := []byte("this is definitely not a parquet file, just some bytes")
	_, err := discoverFixture(t, garbage, "")
	if err == nil || !strings.Contains(err.Error(), "not a readable parquet file") {
		t.Errorf("err = %v, want not-a-parquet rejection", err)
	}
}

// longNameRow carries a 256-character value-column name.
type longNameRow struct {
	Timestamp time.Time `parquet:"timestamp"`
	Value     float64   `parquet:"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"`
}

// TestDiscoverRejectsOverlongColumnNames covers R-10 (review round 1):
// nothing downstream length-checks parquet column names, and the channel
// metadata columns are varchar(255) — an over-long name would fail the
// channel upsert with a raw Postgres "value too long" error mid-job.
// Discovery must reject it with a clear message instead.
func TestDiscoverRejectsOverlongColumnNames(t *testing.T) {
	data := writeParquetFixture(t, longNameRow{})
	_, err := discoverFixture(t, data, "")
	if err == nil {
		t.Fatal("discovery accepted a 256-character column name")
	}
	if !strings.Contains(err.Error(), "255") {
		t.Errorf("error = %v, want it to name the 255-character limit", err)
	}
}
