package ingest

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/minio/minio-go/v7"
	"github.com/parquet-go/parquet-go"
	"github.com/parquet-go/parquet-go/format"
)

// ChannelSpec is one telemetry channel discovered in an uploaded file.
type ChannelSpec struct {
	SourceColumn string // parquet column name as written
	Name         string // display name within the stream (unit stripped, design D6b)
	Unit         string // "" when absent
	// QualifiedName is <stream label>.<Name> (the bare Name for the implicit
	// '' stream). Discovery leaves it empty; the pipeline's qualification step
	// fills it once the file's stream label is known (design D3).
	QualifiedName string
	// IcebergColumn is the sanitized Trino/Iceberg identifier. Discovery sets
	// it to SanitizeColumn(Name); the pipeline overwrites it with
	// SanitizeColumn(QualifiedName) so the flat run table holds a distinct
	// column per qualified channel (design D3).
	IcebergColumn string
	SQLType       string // Trino type for the generated DDL
	// Metadata is the channel's declared metadata object, as raw JSON —
	// nil when the file declares none. The Parquet format gives a column
	// no schema metadata of its own (a SchemaElement carries no
	// key-value field), so the ingest contract declares it at file level
	// (channelMetadataKV) and discovery distributes it by source column;
	// the pipeline records it on the channel's metadata column.
	Metadata json.RawMessage
}

// channelMetadataKV is the file-level Parquet key the ingest contract
// carries per-channel metadata under: its value is a JSON object mapping
// each channel's source column to that channel's metadata object. The
// declaration rides the file's key-value metadata because the Parquet
// format has no per-column schema metadata to read.
const channelMetadataKV = "redata.channel_metadata"

// channelMetadata parses the ingest contract's declaration: the file's
// key-value metadata entry for channelMetadataKV, as source column → raw
// metadata JSON. A file without the entry — or one carrying something
// that is not a JSON object — declares nothing: the metadata is additive,
// and a malformed declaration must not fail the ingest of otherwise good
// data.
func channelMetadata(md *format.FileMetaData) map[string]json.RawMessage {
	if md == nil {
		return nil
	}
	for _, kv := range md.KeyValueMetadata {
		if kv.Key != channelMetadataKV {
			continue
		}
		var out map[string]json.RawMessage
		if err := json.Unmarshal([]byte(kv.Value), &out); err != nil {
			return nil
		}
		return out
	}
	return nil
}

// Reserved dedup column names (design D11, docs/design/python-client):
// exact, case-sensitive, no unit suffix. A file carrying them declares
// per-message dedup; discovery excludes both from channels, and both must
// be present together — the dedup key is the (stream_id, msg_id) pair.
const (
	ReservedMsgIDColumn    = "msg_id"
	ReservedStreamIDColumn = "stream_id"
)

// ReservedColumnSQLType is the Trino/Iceberg type of the reserved columns:
// string ids by contract (design D11's type analysis — redundancy-forgiving
// across uploaders, covers UUID/hex id spaces).
const ReservedColumnSQLType = "varchar"

// FileSchema is the discovery result for one Parquet file: the time column,
// the value channels (schema order), the row count, the time column's
// min/max from footer statistics (nil when the writer omitted them), and
// whether the file carries the reserved dedup columns (design D11).
type FileSchema struct {
	TimeColumn string
	Channels   []ChannelSpec
	RowCount   int64
	TsMin      *time.Time
	TsMax      *time.Time
	// HasMsgID / HasStreamID report the reserved dedup columns discovered
	// in the file. Discovery enforces both-or-neither (the dedup key is the
	// pair), so the two are always set together; consumers may still branch
	// on either. They are excluded from Channels (not registered, not
	// unit-split) and carried through the staging DDL and load path.
	HasMsgID    bool
	HasStreamID bool
}

// DiscoverFileSchema reads a Parquet footer through ra (a ranged S3 reader
// or a local file) and resolves the channel set per design D6: an explicit
// timeColumn override wins, else the first logical-timestamp column, else an
// error listing the candidates. Value columns must be numeric or boolean;
// strings, dates, and extra timestamps are rejected by name. The reserved
// dedup columns msg_id/stream_id (design D11) are detected as a both-or-
// neither pair of string columns and excluded from the channel set. Only the
// footer is read — no page data.
func DiscoverFileSchema(ra io.ReaderAt, size int64, timeColumnOverride string) (FileSchema, error) {
	f, err := parquet.OpenFile(ra, size)
	if err != nil {
		return FileSchema{}, fmt.Errorf("not a readable parquet file: %w", err)
	}
	leaves, err := leafFields(f.Schema())
	if err != nil {
		return FileSchema{}, err
	}
	if len(leaves) < 2 {
		return FileSchema{}, fmt.Errorf("file has %d column(s); telemetry files need a time column plus at least one value channel", len(leaves))
	}

	timeIdx, err := resolveTimeColumn(leaves, timeColumnOverride)
	if err != nil {
		return FileSchema{}, err
	}
	hasMsgID, hasStreamID, err := reservedColumns(leaves)
	if err != nil {
		return FileSchema{}, err
	}
	if hasMsgID != hasStreamID {
		// The dedup key is the pair: a file carrying one reserved column
		// without the other cannot key its messages (design D11). Fail at
		// discovery rather than dropping a column silently.
		carrying, missing := ReservedMsgIDColumn, ReservedStreamIDColumn
		if hasStreamID {
			carrying, missing = ReservedStreamIDColumn, ReservedMsgIDColumn
		}
		return FileSchema{}, fmt.Errorf("file carries %q but not %q: the message-dedup key is the (%s, %s) pair — both reserved columns must be present together", carrying, missing, ReservedStreamIDColumn, ReservedMsgIDColumn)
	}
	channels, err := valueChannels(leaves, timeIdx)
	if err != nil {
		return FileSchema{}, err
	}
	if len(channels) == 0 {
		// The <2-leaves guard above cannot catch this shape: ts + the two
		// reserved columns is three leaves, but there is no telemetry in
		// it. Fail loud rather than complete a job with zero channels.
		return FileSchema{}, fmt.Errorf("file has no value channels: a telemetry file needs a time column plus at least one value channel (the reserved %s/%s columns are not channels)", ReservedMsgIDColumn, ReservedStreamIDColumn)
	}

	// The ingest contract's per-channel metadata declaration, distributed
	// by source column (the file carries none per column — see
	// channelMetadataKV). A column the declaration does not name keeps a
	// nil Metadata.
	metaByColumn := channelMetadata(f.Metadata())
	for i := range channels {
		if raw, ok := metaByColumn[channels[i].SourceColumn]; ok {
			channels[i].Metadata = raw
		}
	}

	tsMin, tsMax := timeRange(f.Metadata(), timeIdx, leaves[timeIdx].Type())
	return FileSchema{
		TimeColumn:  leaves[timeIdx].Name(),
		Channels:    channels,
		RowCount:    f.NumRows(),
		TsMin:       tsMin,
		TsMax:       tsMax,
		HasMsgID:    hasMsgID,
		HasStreamID: hasStreamID,
	}, nil
}

// DiscoverFile reads the Parquet footer of s3://bucket/key through ranged
// GETs (HeadObject for the size first) and resolves the channel set.
func (s *ObjectStore) DiscoverFile(ctx context.Context, bucket, key, timeColumnOverride string) (FileSchema, error) {
	info, err := s.client.StatObject(ctx, bucket, key, minio.StatObjectOptions{})
	if err != nil {
		return FileSchema{}, fmt.Errorf("stat object %s/%s: %w", bucket, key, err)
	}
	ra := &rangedReaderAt{ctx: ctx, client: s.client, bucket: bucket, key: key, size: info.Size}
	return DiscoverFileSchema(ra, info.Size, timeColumnOverride)
}

// leafFields returns the schema's leaf columns in parquet's column order
// (row-group statistics are indexed by it), rejecting nested and repeated
// structures — telemetry files are flat.
func leafFields(s *parquet.Schema) ([]parquet.Field, error) {
	var leaves []parquet.Field
	var walk func(fields []parquet.Field) error
	walk = func(fields []parquet.Field) error {
		for _, f := range fields {
			switch {
			case f.Leaf():
				leaves = append(leaves, f)
			case f.Repeated():
				return fmt.Errorf("column %q is repeated; telemetry files must be flat", f.Name())
			default:
				if err := walk(f.Fields()); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := walk(s.Fields()); err != nil {
		return nil, err
	}
	if len(leaves) == 0 {
		return nil, errors.New("parquet file has no columns")
	}
	return leaves, nil
}

// resolveTimeColumn applies design D6: the explicit override must name a
// timestamp column; otherwise the first logical-timestamp column wins; with
// no timestamp column at all the error lists the candidates so an operator
// can pass the right override.
func resolveTimeColumn(leaves []parquet.Field, override string) (int, error) {
	if override != "" {
		for i, l := range leaves {
			if l.Name() == override {
				if !isTimestamp(l.Type()) {
					return 0, fmt.Errorf("time column %q is not a timestamp column (it is %s)", override, l.Type())
				}
				return i, nil
			}
		}
		return 0, fmt.Errorf("time column %q not found in file; columns: %s", override, columnNames(leaves))
	}
	for i, l := range leaves {
		if isTimestamp(l.Type()) {
			return i, nil
		}
	}
	return 0, fmt.Errorf("no timestamp column found (columns: %s); specify one with the timeColumn upload parameter", columnNames(leaves))
}

func isTimestamp(t parquet.Type) bool {
	lt := t.LogicalType()
	if lt == nil || lt.Value == nil {
		return false
	}
	_, ok := lt.Value.(*format.TimestampType)
	return ok
}

// reservedColumns detects the reserved dedup columns (design D11): exact
// names, case-sensitive, and string-typed. The column type is fixed per run
// table at the first msg_id ingest (the D5 schema-fix rule), so a non-string
// reserved column is a clear discovery error, not something to coerce. A
// duplicated reserved name is rejected too — the staging DDL declares each
// reserved column once, so two would map ambiguously.
func reservedColumns(leaves []parquet.Field) (hasMsgID, hasStreamID bool, err error) {
	for _, l := range leaves {
		switch l.Name() {
		case ReservedMsgIDColumn:
			if hasMsgID {
				return false, false, fmt.Errorf("duplicate reserved column %q: a file carries it at most once", ReservedMsgIDColumn)
			}
			if !isStringColumn(l.Type()) {
				return false, false, fmt.Errorf("reserved column %q must be a string column (found %s): message ids are strings by contract", ReservedMsgIDColumn, l.Type())
			}
			hasMsgID = true
		case ReservedStreamIDColumn:
			if hasStreamID {
				return false, false, fmt.Errorf("duplicate reserved column %q: a file carries it at most once", ReservedStreamIDColumn)
			}
			if !isStringColumn(l.Type()) {
				return false, false, fmt.Errorf("reserved column %q must be a string column (found %s): stream labels are strings by contract", ReservedStreamIDColumn, l.Type())
			}
			hasStreamID = true
		}
	}
	return hasMsgID, hasStreamID, nil
}

func isStringColumn(t parquet.Type) bool {
	lt := t.LogicalType()
	if lt == nil || lt.Value == nil {
		return false
	}
	_, ok := lt.Value.(*format.StringType)
	return ok
}

// isReservedName reports whether an identifier is one of the reserved dedup
// names. Reserved names may never be channel names or channel identifiers —
// a collision fails loudly at discovery instead of silently remapping or
// clashing with an adopted msg_id/stream_id column later (design D11).
func isReservedName(name string) bool {
	return name == ReservedMsgIDColumn || name == ReservedStreamIDColumn
}

// valueChannels classifies every non-time column: numeric and boolean
// types map to their Trino equivalents, the unit convention splits
// name/unit (D6b), and both duplicate channel names and sanitize
// collisions are rejected with the offending columns named.
func valueChannels(leaves []parquet.Field, timeIdx int) ([]ChannelSpec, error) {
	var channels []ChannelSpec
	byName := map[string]string{}    // channel name -> source column
	byIceberg := map[string]string{} // iceberg column -> source column
	for i, l := range leaves {
		if i == timeIdx {
			continue
		}
		// Reserved dedup columns are consumed by discovery, not channels
		// (design D11): not registered, not unit-split.
		if isReservedName(l.Name()) {
			continue
		}
		// The reserved-name check runs before the type check so a
		// reserved collision reports the collision, not an incidental type
		// error (a string-typed "msg_id [counts]" would otherwise say
		// "must be numeric" and mask the real problem).
		name, unit := splitUnit(l.Name())
		if isReservedName(name) {
			return nil, fmt.Errorf("column %q maps to reserved channel name %q: %s and %s are reserved for the message-dedup columns (exact names, no unit suffix)", l.Name(), name, ReservedMsgIDColumn, ReservedStreamIDColumn)
		}
		sqlType, err := sqlTypeOf(l.Type())
		if err != nil {
			return nil, fmt.Errorf("column %q: %w", l.Name(), err)
		}
		// The channel metadata columns are varchar(255); an over-long
		// parquet column name would otherwise fail the channel upsert with
		// a raw Postgres "value too long" error mid-job. Reject at discovery
		// with a clear message instead. (SanitizeColumn never lengthens and
		// splitUnit only shortens, so the source name bounds name/unit/iceberg.)
		if n := utf8.RuneCountInString(l.Name()); n > 255 {
			return nil, fmt.Errorf("column at index %d: name exceeds the 255-character channel limit (%d characters); shorten it in the source file", i, n)
		}
		if src, dup := byName[name]; dup {
			return nil, fmt.Errorf("columns %q and %q both map to channel name %q", src, l.Name(), name)
		}
		byName[name] = l.Name()
		iceberg := SanitizeColumn(name)
		if isReservedName(iceberg) {
			return nil, fmt.Errorf("column %q maps to reserved identifier %q: %s and %s are reserved for the message-dedup columns", l.Name(), iceberg, ReservedMsgIDColumn, ReservedStreamIDColumn)
		}
		if src, dup := byIceberg[iceberg]; dup {
			return nil, fmt.Errorf("columns %q and %q sanitize to the same identifier %q; rename them so channels stay distinguishable", src, l.Name(), iceberg)
		}
		byIceberg[iceberg] = l.Name()
		channels = append(channels, ChannelSpec{
			SourceColumn:  l.Name(),
			Name:          name,
			Unit:          unit,
			IcebergColumn: iceberg,
			SQLType:       sqlType,
		})
	}
	return channels, nil
}

// sqlTypeOf maps a parquet leaf type to the Trino type used in generated
// DDL. Value channels are numeric or boolean (the channel-types slice
// opened booleans: a digital state is telemetry); timestamps belong to the
// time column, and strings, dates, and everything else are rejected.
func sqlTypeOf(t parquet.Type) (string, error) {
	if lt := t.LogicalType(); lt != nil && lt.Value != nil {
		switch v := lt.Value.(type) {
		case *format.TimestampType:
			return "", errors.New("timestamp columns are only supported as the time column")
		case *format.DecimalType:
			return fmt.Sprintf("decimal(%d, %d)", v.Precision, v.Scale), nil
		case *format.DateType, *format.TimeType:
			return "", fmt.Errorf("%s columns are not supported as value channels (telemetry values must be numeric or boolean)", t)
		}
	}
	switch t.Kind() {
	case parquet.Boolean:
		return "boolean", nil
	case parquet.Int32:
		switch t.Length() {
		case 8:
			return "tinyint", nil
		case 16:
			return "smallint", nil
		default:
			return "integer", nil
		}
	case parquet.Int64:
		return "bigint", nil
	case parquet.Float:
		return "real", nil
	case parquet.Double:
		return "double", nil
	}
	return "", fmt.Errorf("unsupported value type %s (telemetry channels must be numeric or boolean)", t)
}

// splitUnit applies the D6b naming convention: a trailing " [unit]" or
// " (unit)" splits into channel name and unit; anything else is the name.
func splitUnit(column string) (name, unit string) {
	s := strings.TrimSpace(column)
	if strings.HasSuffix(s, "]") {
		if i := strings.LastIndex(s, " ["); i > 0 {
			return strings.TrimSpace(s[:i]), strings.TrimSpace(s[i+2 : len(s)-1])
		}
	}
	if strings.HasSuffix(s, ")") {
		if i := strings.LastIndex(s, " ("); i > 0 {
			return strings.TrimSpace(s[:i]), strings.TrimSpace(s[i+2 : len(s)-1])
		}
	}
	return s, ""
}

func columnNames(leaves []parquet.Field) string {
	names := make([]string, len(leaves))
	for i, l := range leaves {
		names[i] = l.Name()
	}
	return strings.Join(names, ", ")
}

// timeRange aggregates the time column's min/max across row-group
// statistics — metadata only, no page data. Writers that omit statistics
// yield nils; callers treat those as "range unknown". Deprecated Min/Max
// bytes are preferred (universally written); MinValue/MaxValue are the
// fallback.
func timeRange(md *format.FileMetaData, timeIdx int, timeType parquet.Type) (*time.Time, *time.Time) {
	unit := timestampUnit(timeType)
	if unit == unitNone {
		return nil, nil
	}
	var minT, maxT *time.Time
	for _, rg := range md.RowGroups {
		if timeIdx >= len(rg.Columns) {
			continue
		}
		st := rg.Columns[timeIdx].MetaData.Statistics
		rawMin, rawMax := st.Min, st.Max
		if len(rawMin) == 0 {
			rawMin = st.MinValue
		}
		if len(rawMax) == 0 {
			rawMax = st.MaxValue
		}
		if lo, err := decodeTimestampStat(rawMin, unit); err == nil && lo != nil {
			if minT == nil || lo.Before(*minT) {
				minT = lo
			}
		}
		if hi, err := decodeTimestampStat(rawMax, unit); err == nil && hi != nil {
			if maxT == nil || hi.After(*maxT) {
				maxT = hi
			}
		}
	}
	return minT, maxT
}

type timeUnitKind int

const (
	unitNone timeUnitKind = iota
	unitMillis
	unitMicros
	unitNanos
)

func timestampUnit(t parquet.Type) timeUnitKind {
	lt := t.LogicalType()
	if lt == nil || lt.Value == nil {
		return unitNone
	}
	ts, ok := lt.Value.(*format.TimestampType)
	if !ok {
		return unitNone
	}
	switch ts.Unit.Value.(type) {
	case *format.MilliSeconds:
		return unitMillis
	case *format.MicroSeconds:
		return unitMicros
	case *format.NanoSeconds:
		return unitNanos
	}
	return unitNone
}

// decodeTimestampStat decodes a PLAIN int64 statistic (little endian, in the
// column's unit) to UTC. Short/absent statistics are "unavailable", not
// errors. v1 assumes UTC-adjusted semantics; local-unit writers would need
// an offset (documented limitation).
func decodeTimestampStat(raw []byte, unit timeUnitKind) (*time.Time, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) != 8 {
		return nil, fmt.Errorf("timestamp statistic is %d bytes, want 8", len(raw))
	}
	v := int64(binary.LittleEndian.Uint64(raw))
	switch unit {
	case unitMillis:
		t := time.UnixMilli(v).UTC()
		return &t, nil
	case unitMicros:
		t := time.UnixMicro(v).UTC()
		return &t, nil
	case unitNanos:
		t := time.Unix(0, v).UTC()
		return &t, nil
	}
	return nil, errors.New("unknown timestamp unit")
}

// rangedReaderAt serves parquet-go's io.ReaderAt over ranged S3 GETs.
// Parquet readers touch the file end-first (footer), so client-side caching
// is unnecessary: each ReadAt is one ranged request.
type rangedReaderAt struct {
	ctx    context.Context
	client *minio.Client
	bucket string
	key    string
	size   int64
}

func (r *rangedReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, errors.New("negative offset")
	}
	if off >= r.size {
		return 0, io.EOF
	}
	end := off + int64(len(p)) - 1
	if end > r.size-1 {
		end = r.size - 1
	}
	opts := minio.GetObjectOptions{}
	if err := opts.SetRange(off, end); err != nil {
		return 0, err
	}
	obj, err := r.client.GetObject(r.ctx, r.bucket, r.key, opts)
	if err != nil {
		return 0, err
	}
	defer obj.Close()

	want := end - off + 1
	n, err := io.ReadFull(obj, p[:want])
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return n, err
	}
	if int64(n) < want {
		return n, io.EOF
	}
	return n, nil
}
