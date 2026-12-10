"""Unit tests for the Parquet chunk writer (design D2/D7/D11-server):
wide-format shape, the exact-µs time contract, type inference, msg_id
stringification, and the DataFrame conversion rules."""
from __future__ import annotations

import io
from datetime import datetime, timezone

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from redata.parquet import (
    MSG_ID_COLUMN,
    STREAM_ID_COLUMN,
    TIME_COLUMN,
    build_chunk,
    dataframe_to_chunk,
    stringify_msg_id,
    to_epoch_us,
)

T0 = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)


def read(data: bytes) -> pa.Table:
    return pq.read_table(io.BytesIO(data))


# -- to_epoch_us ---------------------------------------------------------------


def test_epoch_us_naive_is_utc_and_aware_converts() -> None:
    from datetime import timedelta

    naive = datetime(2026, 12, 1, 0, 0, 0)  # naive = UTC (documented assumption)
    assert to_epoch_us(naive) == to_epoch_us(
        datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
    )
    # An aware timestamp in another zone converts to the same instant.
    plus_one = timezone(timedelta(hours=1))
    assert to_epoch_us(datetime(2026, 12, 1, 1, 0, 0, tzinfo=plus_one)) == to_epoch_us(naive)
    with pytest.raises(ValueError, match="datetime"):
        to_epoch_us("2026-12-01")  # type: ignore[arg-type]


def test_epoch_us_known_values() -> None:
    # Hand-computed epoch-µs constants — the conversion is integer
    # arithmetic, so these are ground truth, not a float round-trip.
    assert to_epoch_us(datetime(1970, 1, 1, tzinfo=timezone.utc)) == 0
    assert to_epoch_us(T0) == 1_796_083_200_000_000


def test_epoch_us_preserves_every_microsecond() -> None:
    # The .000001 boundary: the finest datetime resolution survives whole
    # (REQ-data.us-precision — nothing is truncated).
    t = datetime(2026, 12, 1, 0, 0, 0, 1, tzinfo=timezone.utc)
    assert to_epoch_us(t) == 1_796_083_200_000_001
    assert to_epoch_us(t) % 1_000_000 == 1
    t = datetime(2026, 12, 1, 0, 0, 0, 123456, tzinfo=timezone.utc)  # .123456s
    assert to_epoch_us(t) % 1_000_000 == 123456


def test_epoch_us_pre_1970_is_negative() -> None:
    # timedelta normalizes negative deltas (days/seconds floor, microseconds
    # stay non-negative) — the integer result is still the exact epoch-µs.
    assert to_epoch_us(
        datetime(1969, 12, 31, 23, 59, 59, 999999, tzinfo=timezone.utc)
    ) == -1
    assert to_epoch_us(
        datetime(1969, 7, 20, 20, 17, 40, 123456, tzinfo=timezone.utc)
    ) == -14_182_939_876_544


def test_epoch_us_past_2038_stays_exact() -> None:
    # Across the 2038-01-19 2^31-second cliff the float64 epoch-seconds ulp
    # doubles to 476.8 ns — past it, whole µs like the second value below
    # are not even float64 grid points. The integer conversion is exact by
    # construction on both sides (and until 2^53 µs — year 2255).
    assert to_epoch_us(
        datetime(2038, 1, 19, 3, 14, 7, tzinfo=timezone.utc)
    ) == 2_147_483_647_000_000
    assert to_epoch_us(
        datetime(2038, 1, 19, 3, 14, 8, 131, tzinfo=timezone.utc)
    ) == 2_147_483_648_000_131


# -- stringify_msg_id ------------------------------------------------------------


def test_stringify_msg_id() -> None:
    assert stringify_msg_id(None) is None
    assert stringify_msg_id(42) == "42"
    assert stringify_msg_id("abc") == "abc"
    with pytest.raises(ValueError, match="float"):
        stringify_msg_id(1.5)
    with pytest.raises(ValueError, match="bool"):
        stringify_msg_id(True)


def test_stringify_msg_id_accepts_numpy_integers() -> None:
    # Telemetry code runs on numpy; np.int64 is not an `int` subclass, so
    # the acceptance is numbers.Integral (minus bool) — the digits are the
    # same either way (CR-3-5).
    import numpy as np

    assert stringify_msg_id(np.int64(42)) == "42"
    assert stringify_msg_id(np.uint8(7)) == "7"
    assert stringify_msg_id(np.int32(-1)) == "-1"
    # np.float64 subclasses float (rejected as before); np.bool_ is neither
    # bool nor Integral — it falls to the final "int, a string, or None".
    with pytest.raises(ValueError, match="float"):
        stringify_msg_id(np.float64(1.5))
    with pytest.raises(ValueError, match="int, a string"):
        stringify_msg_id(np.bool_(True))


# -- build_chunk -----------------------------------------------------------------


def test_build_chunk_shape_and_values() -> None:
    data = build_chunk(
        [T0, T0.replace(second=1)],
        ["thrust", "ego"],
        {"thrust": [1000, 1050], "ego": [250, 260]},
        msg_ids=["1", "2"],
        stream_id="fc1.imu_data",
    )
    table = read(data)
    assert table.column_names == [TIME_COLUMN, "thrust", "ego", MSG_ID_COLUMN, STREAM_ID_COLUMN]
    assert table.schema.field(TIME_COLUMN).type == pa.timestamp("us")
    assert table.schema.field("thrust").type == pa.int64()
    assert table.schema.field(MSG_ID_COLUMN).type == pa.string()
    assert table.schema.field(STREAM_ID_COLUMN).type == pa.string()
    assert table.column("thrust").to_pylist() == [1000, 1050]
    assert table.column(MSG_ID_COLUMN).to_pylist() == ["1", "2"]
    assert table.column(STREAM_ID_COLUMN).to_pylist() == ["fc1.imu_data"] * 2
    # Compression per design D2.
    metadata = pq.ParquetFile(io.BytesIO(data)).metadata
    assert metadata.row_group(0).column(0).compression == "SNAPPY"


def test_build_chunk_round_trips_microseconds() -> None:
    # Exact µs in → exact µs out (REQ-data.us-precision), including the
    # .000001 boundary sample and a sub-ms fraction — every µs of the
    # datetime survives the wire; the reserved-column paths ride along.
    ts = [
        T0,
        datetime(2026, 12, 1, 0, 0, 0, 1, tzinfo=timezone.utc),
        datetime(2026, 12, 1, 0, 0, 1, 999999, tzinfo=timezone.utc),
    ]
    data = build_chunk(ts, ["thrust"], {"thrust": [1, 2, 3]},
                       msg_ids=["1", "2", "3"], stream_id="fc1.imu_data")
    table = read(data)
    assert table.schema.field(TIME_COLUMN).type == pa.timestamp("us")
    # A timestamp("us") column reads back naive; the stored integers are
    # the UTC instants' epoch-µs, so the wall clocks match exactly.
    assert table.column(TIME_COLUMN).to_pylist() == [t.replace(tzinfo=None) for t in ts]
    assert table.column(MSG_ID_COLUMN).to_pylist() == ["1", "2", "3"]
    assert table.column(STREAM_ID_COLUMN).to_pylist() == ["fc1.imu_data"] * 3


def test_build_chunk_without_ids_has_no_reserved_columns() -> None:
    data = build_chunk([T0], ["v"], {"v": [1.5]})
    table = read(data)
    assert table.column_names == [TIME_COLUMN, "v"]
    assert table.schema.field("v").type == pa.float64()


def test_build_chunk_type_inference_and_nulls() -> None:
    # Mixed int/float column -> float64; None -> parquet null.
    data = build_chunk([T0, T0.replace(second=1), T0.replace(second=2)], ["v"], {"v": [1, 2.5, None]})
    table = read(data)
    assert table.schema.field("v").type == pa.float64()
    assert table.column("v").to_pylist()[2] is None
    # All-int column -> int64.
    data = build_chunk([T0, T0.replace(second=1)], ["v"], {"v": [1, 2]})
    assert read(data).schema.field("v").type == pa.int64()


def test_build_chunk_accepts_numpy_scalars() -> None:
    # numpy integer/float scalars count as int/float (CR-3-5): an all-numpy-
    # integer column is int64, numpy floats float64; a numpy ARRAY is not a
    # scalar and is rejected.
    import numpy as np

    data = build_chunk(
        [T0, T0.replace(second=1)], ["v"], {"v": [np.int64(1), np.int32(2)]}
    )
    table = read(data)
    assert table.schema.field("v").type == pa.int64()
    assert table.column("v").to_pylist() == [1, 2]

    data = build_chunk([T0], ["v"], {"v": [np.float64(1.5)]})
    assert read(data).schema.field("v").type == pa.float64()

    with pytest.raises(ValueError, match="numbers or booleans"):
        build_chunk([T0], ["v"], {"v": [np.array([1.0])]})


def test_build_chunk_bool_channel_and_bad_lengths() -> None:
    # A boolean channel is telemetry now (channel-types slice): it lands
    # as parquet boolean → Iceberg boolean. A mixed bool/numeric column
    # stays a rejection — one column, one type.
    table = read(
        build_chunk(
            [T0, T0.replace(second=1)], ["flag"], {"flag": [True, False]},
        )
    )
    assert table.schema.field("flag").type == pa.bool_()
    with pytest.raises(ValueError, match="numbers or booleans"):
        build_chunk([T0, T0.replace(second=1)], ["mix"], {"mix": [True, 1]})
    with pytest.raises(ValueError, match="want 2"):
        build_chunk([T0, T0.replace(second=1)], ["v"], {"v": [1]})
    with pytest.raises(ValueError, match="msg_ids"):
        build_chunk([T0], ["v"], {"v": [1]}, msg_ids=["1", "2"])


def test_build_chunk_numpy_bool_column_rejected_with_a_precise_message() -> None:
    # np.bool_ is neither a Python bool nor registered with a numbers
    # ABC, and the client has no numpy dependency: the raw path rejects
    # the column, and the message names the pitfall and the conversion
    # (CR-1-2). The DataFrame path converts (it hands series.tolist()
    # to the raw path), so boolean columns work there regardless.
    import numpy as np

    with pytest.raises(ValueError, match="np.bool_"):
        build_chunk(
            [T0, T0.replace(second=1)],
            ["flag"],
            {"flag": [np.bool_(True), np.bool_(False)]},
        )


# -- dataframe_to_chunk ------------------------------------------------------------


def _df():
    import pandas as pd

    return pd.DataFrame(
        {
            "timestamp": pd.to_datetime(["2026-12-01T00:00:00Z", "2026-12-01T00:00:01Z"]),
            "thrust": [1000.0, 1050.0],
            "ego": [250, 260],
        }
    )


def test_dataframe_basic_and_stream_param() -> None:
    df = _df()
    data = dataframe_to_chunk(df, stream_id="fc1.imu_data")
    table = read(data)
    assert table.column_names == [TIME_COLUMN, "thrust", "ego"]
    assert table.column("thrust").to_pylist() == [1000.0, 1050.0]
    assert table.column("ego").to_pylist() == [250, 260]
    assert STREAM_ID_COLUMN not in table.column_names  # no msg_id -> no reserved columns


def test_dataframe_preserves_microseconds() -> None:
    # Sub-ms fractions survive the DataFrame path too — every µs reaches
    # the written chunk.
    import pandas as pd

    df = pd.DataFrame({
        "timestamp": pd.to_datetime([
            "2026-12-01T00:00:00.000001Z",
            "2026-12-01T00:00:01.123456Z",
        ]),
        "v": [1.0, 2.0],
    })
    table = read(dataframe_to_chunk(df))
    assert table.schema.field(TIME_COLUMN).type == pa.timestamp("us")
    assert [t.microsecond for t in table.column(TIME_COLUMN).to_pylist()] == [1, 123456]


def test_dataframe_reserved_columns_pass_through() -> None:
    import pandas as pd

    df = _df()
    df["msg_id"] = pd.Series([7, 8], dtype="int64")  # int column -> stringified
    df["stream_id"] = ["fc1.imu_data", "fc1.imu_data"]
    table = read(dataframe_to_chunk(df))
    assert table.column(MSG_ID_COLUMN).to_pylist() == ["7", "8"]
    assert table.column(STREAM_ID_COLUMN).to_pylist() == ["fc1.imu_data"] * 2


def test_dataframe_msg_id_without_stream_fails_client_side() -> None:
    df = _df()
    df["msg_id"] = [7, 8]
    # The dedup key is the pair (design D11-server): fail here, loud, not
    # as a server pre-check.
    with pytest.raises(ValueError, match="stream_id"):
        dataframe_to_chunk(df)
    # ...but the parameter supplies it.
    table = read(dataframe_to_chunk(df, stream_id="fc1.imu_data"))
    assert table.column(STREAM_ID_COLUMN).to_pylist() == ["fc1.imu_data"] * 2


def test_dataframe_stream_id_both_ways_conflict() -> None:
    df = _df()
    df["stream_id"] = ["a", "a"]
    with pytest.raises(ValueError, match="both"):
        dataframe_to_chunk(df, stream_id="b")


def test_dataframe_rejects_bad_shapes() -> None:
    import pandas as pd

    # No timestamp column.
    with pytest.raises(ValueError, match="datetime64"):
        dataframe_to_chunk(pd.DataFrame({"v": [1.0]}))
    # Two timestamp columns (design D10: single time axis).
    df = _df()
    df["other_ts"] = pd.to_datetime(["2026-12-01T00:00:00Z"] * 2)
    with pytest.raises(ValueError, match="multiple datetime"):
        dataframe_to_chunk(df)
    # Non-numeric channel.
    df2 = _df()
    df2["label"] = ["a", "b"]
    with pytest.raises(ValueError, match="numeric"):
        dataframe_to_chunk(df2)
    # Float msg_id column.
    df4 = _df()
    df4["msg_id"] = [1.5, 2.5]
    df4["stream_id"] = ["a", "a"]
    with pytest.raises(ValueError, match="float"):
        dataframe_to_chunk(df4)
    # Not a DataFrame at all.
    with pytest.raises(ValueError, match="DataFrame"):
        dataframe_to_chunk([1, 2, 3])  # type: ignore[arg-type]


def test_dataframe_accepts_bool_channel() -> None:
    # A boolean channel is telemetry now (channel-types slice): parquet
    # boolean on the wire, the server maps it to Iceberg boolean.
    df = _df()
    df["flag"] = [True, False]
    table = read(dataframe_to_chunk(df))
    assert table.schema.field("flag").type == pa.bool_()
    assert table.column("flag").to_pylist() == [True, False]


def test_dataframe_rejects_zero_value_channels() -> None:
    # Mirrors the server's discovery guard ("file has no value channels"):
    # a timestamp-only file fails the job server-side, so fail client-side.
    import pandas as pd

    df = pd.DataFrame({"timestamp": pd.to_datetime(["2026-12-01T00:00:00Z"])})
    with pytest.raises(ValueError, match="no value channels"):
        dataframe_to_chunk(df)
    # Reserved columns alone don't make channels either.
    df2 = pd.DataFrame({
        "timestamp": pd.to_datetime(["2026-12-01T00:00:00Z"]),
        "msg_id": [1],
        "stream_id": ["fc1.imu_data"],
    })
    with pytest.raises(ValueError, match="no value channels"):
        dataframe_to_chunk(df2)
