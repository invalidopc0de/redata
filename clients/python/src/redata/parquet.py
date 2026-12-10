"""Parquet chunk writing (design D2/D7; REQ-data.parquet wide format).

The server's wide format: one timestamp column — named "timestamp", µs
precision, UTC values (the spike's precision rule, REQ-data.us-precision) —
plus numeric or boolean value channels, and the reserved `msg_id`/`stream_id`
string columns when samples carry message ids (design D11-server:
both-or-neither; the pair is the dedup key).

Snappy compression per D2. Everything here is pure bytes-in/bytes-out: the
session and the upload paths own the wire details."""
from __future__ import annotations

import io
import numbers
from datetime import datetime, timezone
from typing import Any, Sequence

import pyarrow as pa
import pyarrow.parquet as pq

# The reserved dedup column names (design D11-server). Exact, case-sensitive.
MSG_ID_COLUMN = "msg_id"
STREAM_ID_COLUMN = "stream_id"

# The time column's name in client-written chunks; the server auto-detects
# the first timestamp column, so no override is needed.
TIME_COLUMN = "timestamp"

# The epoch the conversion measures from (UTC, exact — see to_epoch_us).
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def to_epoch_us(t: datetime) -> int:
    """datetime → UTC epoch microseconds, exact integers. Naive datetimes
    are UTC — the stack's documented v1 assumption (the server decodes
    timestamp statistics the same way). The conversion is timedelta
    integer arithmetic, so every µs of the datetime survives exactly
    (REQ-data.us-precision): a float epoch-seconds path would put the
    value on a ~238 ns grid — not µs — and carry representation noise
    into every value derived from it."""
    if not isinstance(t, datetime):
        raise ValueError(f"timestamp must be a datetime, got {type(t).__name__}")
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    delta = t - EPOCH
    return (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds


def stringify_msg_id(value: Any) -> str | None:
    """msg_id → the string the server stores (design D11-server: clients
    stringify; integers are accepted — Python ints and numpy integer scalars
    alike — float/bool rejected with a clear error: a forgiving key is what
    cross-uploader dedup needs). None stays None."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError(
            f"msg_id must not be a bool (got {value!r}): stringify message "
            "ids at the source (int or string only)"
        )
    if isinstance(value, numbers.Integral):
        # int(value) normalizes numpy integer scalars (np.int64 & friends)
        # to the digits Python's str() would render.
        return str(int(value))
    if isinstance(value, numbers.Real):
        raise ValueError(
            f"msg_id must not be a float (got {value!r}): float ids are "
            "ambiguous across uploaders — stringify at the source"
        )
    if isinstance(value, str):
        return value
    raise ValueError(
        f"msg_id must be an int, a string, or None (got {type(value).__name__})"
    )


def _numeric_array(values: Sequence[Any], channel: str) -> pa.Array:
    """One channel's column: all-boolean → parquet boolean (a digital
    state is telemetry — the channel-types slice; the server's discovery
    maps it and the read path's cast handles it), all-integral (bool-free)
    → int64, otherwise float64; None becomes a parquet null. numpy
    integer/float scalars count as int/float (telemetry code runs on
    numpy; np.int64 is not an `int` subclass — the numbers ABCs cover
    it). numpy BOOLEANS do not count: np.bool_ is neither a Python bool
    nor registered with a numbers ABC, and the client has no numpy
    dependency — so this path's boolean columns must hold Python bools
    (convert at the source, e.g. tolist()). The DataFrame path converts
    for you (it hands series.tolist() here), so boolean columns work
    there regardless. A column is boolean or numeric, never mixed — the
    mixed case stays a rejection. Type stability across a session's
    chunks is the caller's responsibility — the server fixes a run's
    column types at its first upload and fails loud on drift (design
    D5)."""
    non_null = [v for v in values if v is not None]
    n = len(values)
    if not non_null:
        return pa.array([None] * n, type=pa.float64())
    if all(isinstance(v, bool) for v in non_null):
        return pa.array(list(values), type=pa.bool_())
    for v in non_null:
        if isinstance(v, bool) or not isinstance(v, numbers.Real):
            raise ValueError(
                f"channel {channel!r}: value {v!r} ({type(v).__name__}) — "
                "telemetry channels are numbers or booleans (a column is "
                "one or the other, never mixed). numpy numerics (np.int64, "
                "np.float64) pass; np.bool_ does NOT — the client has no "
                "numpy dependency, so convert boolean columns at the "
                "source (tolist() yields Python bools)."
            )
    if all(isinstance(v, numbers.Integral) for v in non_null):
        return pa.array(list(values), type=pa.int64())
    return pa.array(list(values), type=pa.float64())


def build_chunk(
    timestamps: Sequence[datetime],
    channels: Sequence[str],
    columns: dict[str, Sequence[Any]],
    msg_ids: Sequence[str | None] | None = None,
    stream_id: str | None = None,
) -> bytes:
    """Serialize one wide-format Parquet chunk.

    `columns` maps each channel name to its value column (same length as
    `timestamps`). When `msg_ids` is given, the reserved msg_id/stream_id
    columns ride along (both-or-neither, design D11-server): `stream_id`
    stamps every row — "" denotes the single implicit run-wide stream.
    """
    n = len(timestamps)
    for name, col in columns.items():
        if len(col) != n:
            raise ValueError(
                f"channel {name!r} has {len(col)} values, want {n} (one per sample)"
            )
    if msg_ids is not None and len(msg_ids) != n:
        raise ValueError(f"msg_ids has {len(msg_ids)} entries, want {n}")

    us = [to_epoch_us(t) for t in timestamps]
    arrays: dict[str, pa.Array] = {TIME_COLUMN: pa.array(us, type=pa.timestamp("us"))}
    for name in channels:
        arrays[name] = _numeric_array(columns[name], name)
    if msg_ids is not None:
        arrays[MSG_ID_COLUMN] = pa.array(list(msg_ids), type=pa.string())
        arrays[STREAM_ID_COLUMN] = pa.array(
            [stream_id if stream_id is not None else ""] * n, type=pa.string()
        )

    field_names = [TIME_COLUMN, *channels]
    if msg_ids is not None:
        field_names += [MSG_ID_COLUMN, STREAM_ID_COLUMN]
    schema = pa.schema([pa.field(name, arrays[name].type) for name in field_names])
    table = pa.Table.from_arrays([arrays[name] for name in field_names], schema=schema)
    buf = io.BytesIO()
    pq.write_table(table, buf, compression="snappy")
    return buf.getvalue()


def dataframe_to_chunk(df: Any, *, stream_id: str | None = None) -> bytes:
    """pandas DataFrame → one wide-format chunk (design D7).

    Rules (mirroring the server's discovery so mistakes fail client-side,
    loud and early):
    - the first `datetime64` column is the time column; extra datetime
      columns are rejected (the server allows one; design D10's single time
      axis);
    - every other column is a numeric or boolean channel (a column is one
      or the other, never mixed), or the reserved `msg_id` /
      `stream_id` columns (stringified: int/string accepted, float/bool
      rejected — design D11-server); anything else is rejected by name; a
      frame left with no value channels (only the time column and/or the
      reserved columns) is rejected — the server requires at least one;
    - `stream_id`: a DataFrame column wins; the parameter stamps rows when
      the DataFrame lacks the column. A `msg_id` column with no stream_id
      anywhere is a contract violation (the dedup key is the pair) and fails
      here rather than as a server pre-check.
    """
    import pandas as pd  # lazy: pandas is the extra (design D7)

    if not isinstance(df, pd.DataFrame):
        raise ValueError(f"expected a pandas DataFrame, got {type(df).__name__}")

    ts_cols = [c for c in df.columns if pd.api.types.is_datetime64_any_dtype(df[c])]
    if not ts_cols:
        raise ValueError("DataFrame has no datetime64 column to use as the time column")
    if len(ts_cols) > 1:
        raise ValueError(
            f"DataFrame has multiple datetime columns {ts_cols}; v1 carries a "
            "single time axis (design D10) — keep one"
        )
    ts_name = ts_cols[0]

    reserved = {MSG_ID_COLUMN, STREAM_ID_COLUMN}
    channels: list[str] = []
    columns: dict[str, list] = {}
    msg_ids: list[str | None] | None = None
    df_stream_id: str | None = None

    for col in df.columns:
        if col == ts_name:
            continue
        series = df[col]
        if col in reserved:
            stringified = [stringify_msg_id(v) for v in series.tolist()]
            if col == MSG_ID_COLUMN:
                msg_ids = stringified
            else:
                # A stream_id column may carry nulls; the first non-null is
                # the chunk's label (one session = one stream, design D3).
                df_stream_id = next((v for v in stringified if v is not None), None)
            continue
        if pd.api.types.is_bool_dtype(series):
            # A boolean channel is telemetry now (channel-types slice):
            # it lands as parquet boolean → Iceberg boolean (tolist hands
            # the raw path Python bools).
            channels.append(col)
            columns[col] = series.tolist()
            continue
        if not pd.api.types.is_numeric_dtype(series):
            raise ValueError(
                f"column {col!r} is {series.dtype} — value channels must be "
                "numeric or boolean (or the reserved msg_id/stream_id columns)"
            )
        channels.append(col)
        columns[col] = series.tolist()

    if not channels:
        # Mirrors the server's discovery guard ("file has no value
        # channels"): a timestamp-only file fails the job there, so fail
        # here — loud, early, client-side.
        raise ValueError(
            "DataFrame has no value channels (only the time column and/or "
            "the reserved msg_id/stream_id columns) — the server requires a "
            "time column plus at least one value channel"
        )
    if msg_ids is not None and df_stream_id is None and stream_id is None:
        raise ValueError(
            "DataFrame carries msg_id but no stream_id (column or parameter): "
            "the dedup key is the (stream_id, msg_id) pair (design D11-server)"
        )
    if stream_id is not None and df_stream_id is not None:
        raise ValueError(
            "stream_id given as both a DataFrame column and the stream_id "
            "parameter — remove one"
        )
    effective_stream = df_stream_id if df_stream_id is not None else stream_id

    timestamps = [t.to_pydatetime() for t in df[ts_name]]
    return build_chunk(
        timestamps,
        channels,
        columns,
        msg_ids=msg_ids,
        stream_id=effective_stream,
    )
