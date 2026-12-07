"""Unit tests for the Parquet chunk writer (design D2/D7/D11-server):
wide-format shape, type inference, msg_id stringification, and the
DataFrame conversion rules."""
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
    to_epoch_ms,
)

T0 = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)


def read(data: bytes) -> pa.Table:
    return pq.read_table(io.BytesIO(data))


# -- to_epoch_ms ---------------------------------------------------------------


def test_epoch_ms_naive_is_utc_and_aware_converts() -> None:
    from datetime import timedelta

    naive = datetime(2026, 12, 1, 0, 0, 0)  # naive = UTC (documented assumption)
    assert to_epoch_ms(naive) == to_epoch_ms(
        datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
    )
    # An aware timestamp in another zone converts to the same instant.
    plus_one = timezone(timedelta(hours=1))
    assert to_epoch_ms(datetime(2026, 12, 1, 1, 0, 0, tzinfo=plus_one)) == to_epoch_ms(naive)
    with pytest.raises(ValueError, match="datetime"):
        to_epoch_ms("2026-12-01")  # type: ignore[arg-type]


def test_epoch_ms_sub_millisecond_truncates_to_contract() -> None:
    t = datetime(2026, 12, 1, 0, 0, 0, 123456, tzinfo=timezone.utc)  # .123456s
    ms = to_epoch_ms(t)
    assert ms % 1000 == 123  # ms precision (REQ-data.ms-precision)


# -- stringify_msg_id ------------------------------------------------------------


def test_stringify_msg_id() -> None:
    assert stringify_msg_id(None) is None
    assert stringify_msg_id(42) == "42"
    assert stringify_msg_id("abc") == "abc"
    with pytest.raises(ValueError, match="float"):
        stringify_msg_id(1.5)
    with pytest.raises(ValueError, match="bool"):
        stringify_msg_id(True)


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
    assert table.schema.field(TIME_COLUMN).type == pa.timestamp("ms")
    assert table.schema.field("thrust").type == pa.int64()
    assert table.schema.field(MSG_ID_COLUMN).type == pa.string()
    assert table.schema.field(STREAM_ID_COLUMN).type == pa.string()
    assert table.column("thrust").to_pylist() == [1000, 1050]
    assert table.column(MSG_ID_COLUMN).to_pylist() == ["1", "2"]
    assert table.column(STREAM_ID_COLUMN).to_pylist() == ["fc1.imu_data"] * 2
    # Compression per design D2.
    metadata = pq.ParquetFile(io.BytesIO(data)).metadata
    assert metadata.row_group(0).column(0).compression == "SNAPPY"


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


def test_build_chunk_rejects_bool_and_bad_lengths() -> None:
    with pytest.raises(ValueError, match="not numeric"):
        build_chunk([T0], ["flag"], {"flag": [True]})
    with pytest.raises(ValueError, match="want 2"):
        build_chunk([T0, T0.replace(second=1)], ["v"], {"v": [1]})
    with pytest.raises(ValueError, match="msg_ids"):
        build_chunk([T0], ["v"], {"v": [1]}, msg_ids=["1", "2"])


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
    # Bool channel.
    df3 = _df()
    df3["flag"] = [True, False]
    with pytest.raises(ValueError, match="boolean"):
        dataframe_to_chunk(df3)
    # Float msg_id column.
    df4 = _df()
    df4["msg_id"] = [1.5, 2.5]
    df4["stream_id"] = ["a", "a"]
    with pytest.raises(ValueError, match="float"):
        dataframe_to_chunk(df4)
    # Not a DataFrame at all.
    with pytest.raises(ValueError, match="DataFrame"):
        dataframe_to_chunk([1, 2, 3])  # type: ignore[arg-type]
