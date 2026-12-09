#!/usr/bin/env python3
"""rf-1gsps — extreme ingest stress: one second of RF burst at 1 Gsps.

The point of this run is the timestamp-precision story taken to its
extreme: at 1 Gsps the sample interval is 1 ns, so every row carries its
own true capture stamp; storage is timestamp(6) — a 1 µs floor, a 1 MHz
grid — which collapses 1000 consecutive samples onto each stored
microsecond. The files carry the ns column as-is and ingest
accept-and-rounds it to the staging precision (probe-verified: the hive
connector coerces INT64-NANOS to the configured MICROSECONDS precision
by round-to-nearest), so the exact ns survive in the source (keep them
with --keep-files) for the ns-precision follow-on. The run proves the
stack ingests, catalogs, and plots that faithfully:

  * 10^9 rows, complex baseband I/Q (float32 -> Trino `real`), one
    implicit stream, two channels (if_i, if_q).
  * Signal: LFM chirp sweeping 20 -> 400 MHz over the second, a CW
    interferer at 250 MHz, and AWGN — the beat between chirp and
    interferer gives the envelope real structure to show.
  * Each Parquet chunk is exactly one millisecond of capture (10^6
    rows) at 1 ns cadence, so the run carries 10^6 distinct ns stamps —
    10^6 stored microseconds after the floor — and the whole run lives
    inside one second of wall time.

Load path: the files carry NO reserved columns — no msg_id, and no
stream_id either, because the two are all-or-nothing (design D11: a
stream_id without msg_id cannot key its messages; the first attempt of
this stress run died on exactly that guard). A plain file lands in the
run's implicit '' stream, its channels registered under bare names
("if_i", "if_q"), and takes the plain-INSERT path. That is deliberate,
twice over:

  * Realism — a raw digitizer burst capture is one continuous stream,
    not message-framed telemetry; there is no per-message counter to
    dedup on, and a bare capture has no device label to stamp.
  * Necessity — the MERGE dedup path joins staging against the whole
    run table on (stream_id, msg_id), and at 1000 chunks that join is
    O(n^2) in rows scanned (no partition pruning on the join key). The
    plain INSERT streams. At this scale it is the only feasible path.

Expected costs, so nobody is surprised: ~13 GB of Parquet, ~1000
ingest jobs serialized per run (the queue holds them all — capacity
1024). Measured on the dev stack: upload 79 s, settle 241 s — 4.1M
rows/s server-side on the plain INSERT path. Treat that as a floor; a
cold-cache run can be slower. The full-window verification query scans
all 10^9 rows through Trino; it is part of the test, not an accident.

Usage:
    clients/python/.venv/bin/python scripts/rf_burst_demo.py
"""

from __future__ import annotations

import argparse
import shutil
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

# The redata client lives in the repo, not (necessarily) installed.
_REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_REPO / "clients" / "python" / "src"))

from redata import Client, IngestJobStatus  # noqa: E402
from redata.parquet import to_epoch_us  # noqa: E402

# --------------------------------------------------------------------------
# The burst — one second at 1 Gsps
# --------------------------------------------------------------------------
RATE = 1_000_000_000            # samples/second
DURATION_S = 1.0
N_TOTAL = int(RATE * DURATION_S)  # 10^9 rows
CHUNK_ROWS = 1_000_000          # exactly one millisecond of capture
N_CHUNKS = N_TOTAL // CHUNK_ROWS  # 1000 chunks; 10^6 distinct ns stamps

# Signal: LFM chirp + CW interferer + AWGN, complex baseband.
F0, F1 = 20e6, 400e6            # chirp sweep, Hz (Nyquist at 1 Gsps: 500 MHz)
F_INT, A_INT = 250e6, 0.5       # CW interferer
NOISE_SIGMA = 0.08              # ~22 dB SNR against the unit-amplitude chirp

CHANNELS = ("if_i", "if_q")   # bare names: implicit '' stream, no prefix
SYSTEM_NAME = "digitizer"
RUN_PROPERTIES = {
    "instrument": "1 Gsps digitizer (ingest stress rig)",
    "sample-rate-hz": str(RATE),
    "signal": "LFM chirp 20->400 MHz + CW 250 MHz + AWGN (complex baseband)",
    "stress-note": ("1 ns cadence stamped per row; the 1 us storage floor "
                    "collapses 1000 samples per stored microsecond; no "
                    "reserved columns — plain-INSERT load path, implicit '' "
                    "stream"),
}

# Raw series query WITH the envelope fields (the client's Series exposes
# only averages; the checks prove min/max through this query instead).
ENVELOPE_QUERY = """
query SeriesEnvelope($input: SeriesInput!) {
  series(input: $input) {
    timestamps
    timestampsUs
    values
    valuesMin
    valuesMax
  }
}
"""


def gen_chunk(k: int, start_ns: int, rng: np.random.Generator,
              out_dir: Path) -> Path:
    """Write chunk k: CHUNK_ROWS rows covering millisecond k of the burst.

    Every row carries its own true capture stamp at the 1 ns cadence of
    the stream (start_ns + the row's global index), written as a
    timestamp("ns") column: a 1 Gsps digitizer emits one sample per ns,
    and it is the 1 µs storage floor that collapses 1000 consecutive
    samples onto each stored microsecond downstream. The file keeps the
    exact ns so the source stays re-ingestable at ns precision. No
    msg_id column, so the server takes the plain-INSERT load path.
    """
    lo = k * CHUNK_ROWS
    t = np.arange(lo, lo + CHUNK_ROWS, dtype=np.float64) / RATE
    phase = 2.0 * np.pi * (F0 * t + (F1 - F0) * t * t / (2.0 * DURATION_S))
    i = np.cos(phase) + A_INT * np.cos(2.0 * np.pi * F_INT * t)
    q = np.sin(phase) + A_INT * np.sin(2.0 * np.pi * F_INT * t)
    i += rng.normal(0.0, NOISE_SIGMA, CHUNK_ROWS)
    q += rng.normal(0.0, NOISE_SIGMA, CHUNK_ROWS)

    stamps = start_ns + np.arange(lo, lo + CHUNK_ROWS, dtype=np.int64)
    arrays = {
        "timestamp": pa.array(stamps, type=pa.timestamp("ns")),
        "if_i": pa.array(i.astype(np.float32)),
        "if_q": pa.array(q.astype(np.float32)),
    }
    schema = pa.schema([(name, v.type) for name, v in arrays.items()])
    table = pa.Table.from_arrays(list(arrays.values()), schema=schema)
    path = out_dir / f"rf_burst_seg{k:04d}.parquet"
    pq.write_table(table, path, compression="snappy")
    return path


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("base_url", nargs="?", default="http://localhost:8080")
    p.add_argument("--run-name", default="rf-1gsps-burst")
    p.add_argument("--job-timeout", type=float, default=7200.0,
                   help="per-job settle timeout (default 7200 s)")
    p.add_argument("--keep-files", action="store_true",
                   help="keep the ~13 GB of Parquet after the run")
    return p.parse_args()


def main() -> int:
    args = parse_args()
    failures: list[str] = []

    def check(ok: bool, label: str, detail: str = "") -> bool:
        print(f"      [{'ok ' if ok else 'FAIL'}] {label}"
              + (f" — {detail}" if detail else ""))
        if not ok:
            failures.append(label)
        return ok

    print("rf-1gsps — extreme ingest stress loader")
    print(f"  server:  {args.base_url}")
    print(f"  signal:  1 s @ 1 Gsps = {N_TOTAL:,} rows, complex baseband "
          f"I/Q (float32)")
    print(f"  chirp:   {F0 / 1e6:.0f} -> {F1 / 1e6:.0f} MHz over the second; "
          f"CW at {F_INT / 1e6:.0f} MHz (a={A_INT}); noise sigma "
          f"{NOISE_SIGMA}")
    print(f"  chunks:  {N_CHUNKS} x {CHUNK_ROWS:,} rows — one millisecond "
          "each at 1 ns cadence, so the run spans 10^6 distinct stamps "
          "(10^6 stored microseconds after the floor)")
    print("  load:    no reserved columns -> plain-INSERT path, implicit '' "
          "stream (MERGE dedup is O(n^2) at this scale)")

    tmp = Path(tempfile.mkdtemp(prefix="rf_burst_"))
    try:
        # -- generate -------------------------------------------------------
        start = datetime.now(timezone.utc).replace(microsecond=0)
        start_us = to_epoch_us(start)
        start_ns = start_us * 1_000
        rng = np.random.default_rng(1_000_000_007)
        print(f"\n[gen]    {N_CHUNKS} chunks ...", flush=True)
        t_gen = time.monotonic()
        for k in range(N_CHUNKS):
            gen_chunk(k, start_ns, rng, tmp)
            if (k + 1) % 200 == 0:
                print(f"  {k + 1}/{N_CHUNKS} chunks "
                      f"({time.monotonic() - t_gen:.0f}s)", flush=True)
        gen_s = time.monotonic() - t_gen
        sizes = sum(p.stat().st_size for p in tmp.glob("rf_burst_*.parquet"))
        print(f"  {N_CHUNKS} chunks, {sizes / 1e9:.1f} GB on disk, "
              f"generated in {gen_s:.0f}s")

        # 900 s: the verify scans are 10^9-row queries that can take
        # minutes; the client's 30 s default would abort them mid-scan.
        with Client(args.base_url, timeout=900.0) as client:
            # System (reuse if present) and the run.
            systems = client._gql("query { systems { id name } }", {})["systems"]
            system_id = next((s["id"] for s in systems
                              if s["name"] == SYSTEM_NAME), None)
            if system_id is None:
                system_id = client._gql(
                    "mutation($i: NewSystem!) { createSystem(input: $i) { id } }",
                    {"i": {"name": SYSTEM_NAME}})["createSystem"]["id"]
            try:
                run = client.create_run(args.run_name, system_id=system_id)
            except Exception as exc:  # noqa: BLE001 — surface a clear hint
                sys.exit(f"createRun failed ({exc}) — a run named "
                         f"'{args.run_name}' may already exist; pass --run-name")
            for name, value in RUN_PROPERTIES.items():
                client._gql(
                    "mutation($i: NewRunProperty!) { setRunProperty(input: $i) { id } }",
                    {"i": {"runId": run.id, "name": name, "value": value}})
            print(f"\n  run '{run.name}' ({run.id}) on system '{SYSTEM_NAME}'")

            # -- upload + wait (the server serializes jobs per run) --------
            paths = sorted(tmp.glob("rf_burst_seg*.parquet"))
            check(len(paths) == N_CHUNKS, f"{N_CHUNKS} chunk files on disk",
                  f"got {len(paths)}")
            handles = []
            print(f"[upload] pushing {len(paths)} chunks ...", end="", flush=True)
            t_up = time.monotonic()
            for path in paths:
                handles.append(client.upload_file(run, path))
            upload_s = time.monotonic() - t_up
            print(f" {len(handles)} in {upload_s:.0f}s")

            print(f"[wait]   waiting for {len(handles)} ingest jobs "
                  f"(per-job timeout {args.job_timeout:.0f}s) ...", flush=True)
            t_wait = time.monotonic()
            settled = []
            for n, h in enumerate(handles, 1):
                j = h.wait(timeout=args.job_timeout)
                settled.append(j)
                if j.status is not IngestJobStatus.COMPLETE:
                    print(f"  [FAIL] job {j.id} ({n}/{len(handles)}): "
                          f"{j.status}", flush=True)
                elif n % 100 == 0:
                    print(f"  {n}/{len(handles)} settled "
                          f"({time.monotonic() - t_wait:.0f}s)", flush=True)
            wait_s = time.monotonic() - t_wait
            print(f" settled in {wait_s:.0f}s")

            # -- verify ----------------------------------------------------
            print("[verify]")
            bad = [j.id for j in settled if j.status is not IngestJobStatus.COMPLETE]
            check(not bad, f"all {len(settled)} jobs COMPLETE",
                  f"{len(bad)} non-complete")
            # Plain-INSERT path: no dedup ran (deduplicated_rows stays nil).
            deduped = [j.id for j in settled
                       if j.deduplicated_rows not in (None, 0)]
            check(not deduped, "no job reported deduplicated rows (plain path)",
                  f"{len(deduped)} non-zero")

            streams = {s.label: s for s in run.streams()}
            check("" in streams,
                  "run carries the implicit '' stream (plain file, no label)",
                  f"got {sorted(streams)}")
            channels = run.channels()
            check(len(channels) == len(CHANNELS),
                  f"{len(CHANNELS)} channels in catalog", f"got {len(channels)}")
            by_q = {ch.qualified_name: ch for ch in channels}
            wrong = [ch.qualified_name for ch in channels
                     if ch.row_count != N_TOTAL]
            check(not wrong, f"row counts exact ({N_TOTAL:,} per channel)",
                  f"{len(wrong)} off, e.g. "
                  f"{[(q, by_q[q].row_count) for q in wrong[:2]]}")

            def iso(dt: datetime) -> str:
                return dt.isoformat().replace("+00:00", "Z")

            def envelope(qname: str, lo: datetime, hi: datetime, buckets: int):
                t0 = time.monotonic()
                row = client._gql(ENVELOPE_QUERY, {"input": {
                    "channelIds": [by_q[qname].id],
                    "from": iso(lo), "to": iso(hi), "buckets": buckets}}
                )["series"][0]
                return row, time.monotonic() - t0

            def envelope_ok(row: dict) -> str:
                """The all-or-nothing contract: identical null patterns across
                the three arrays, and min <= avg <= max wherever data exists.
                (Null buckets are legal — a bucket with no samples in it.)"""
                null_v = [i for i, v in enumerate(row["values"]) if v is None]
                null_lo = [i for i, v in enumerate(row["valuesMin"]) if v is None]
                null_hi = [i for i, v in enumerate(row["valuesMax"]) if v is None]
                if not (null_v == null_lo == null_hi):
                    return (f"null patterns differ — values {null_v[:4]}, "
                            f"min {null_lo[:4]}, max {null_hi[:4]}")
                for avg, lo_, hi_ in zip(row["values"], row["valuesMin"],
                                         row["valuesMax"]):
                    if avg is None:
                        continue
                    if not (lo_ <= avg <= hi_):
                        return f"envelope violated: {lo_} <= {avg} <= {hi_}"
                return ""

            # The extreme query: the whole 10^9-row window through the plot
            # path. 200 buckets over ~1 s => ~5x10^6 samples per bucket.
            row, q_s = envelope("if_i", start - timedelta(milliseconds=2),
                                start + timedelta(seconds=1, milliseconds=2),
                                200)
            check(not envelope_ok(row),
                  "full-window envelope over 10^9 rows (200 buckets, "
                  "min <= avg <= max everywhere)",
                  envelope_ok(row) or f"scanned in {q_s:.0f}s")
            gmax = max(v for v in row["valuesMax"] if v is not None)
            gmin = min(v for v in row["valuesMin"] if v is not None)
            check(gmax > 1.2 and gmin < -1.2,
                  f"burst amplitude present in the envelope (max {gmax:.2f}, "
                  f"min {gmin:.2f})", "")

            # The µs grid, read back through the plot API: a 100-us window
            # at 100 buckets is one bucket per stored microsecond. The old
            # ms-aligned shape (one stamp per chunk, every stamp on an exact
            # millisecond) could populate at most ONE bucket here; the
            # per-sample ns stamps populate all 100 — consecutive stamps one
            # microsecond apart, 99 of the 100 off the millisecond boundary.
            # The connector coerces the file's ns to the µs floor by
            # round-to-nearest (probe-verified), which shifts which samples
            # share a stamp, never the stamp set.
            row, q_s = envelope("if_q",
                                start + timedelta(milliseconds=500),
                                start + timedelta(milliseconds=500,
                                                    microseconds=100),
                                100)
            check(not envelope_ok(row),
                  "100-us window: envelope consistent where data exists",
                  envelope_ok(row) or f"scanned in {q_s:.1f}s")
            stamps_us = [int(v) for v in row["timestampsUs"]]
            populated = [i for i, v in enumerate(row["values"])
                         if v is not None]
            check(len(stamps_us) == 100 and len(populated) == 100,
                  "all 100 buckets of the 100-us grid populated — one "
                  "stored µs per bucket (the ms-aligned shape populated "
                  "at most 1)",
                  f"populated {len(populated)}/{len(stamps_us)}")
            check(all(b - a == 1 for a, b in zip(stamps_us, stamps_us[1:]))
                  and sum(1 for s in stamps_us if s % 1000) >= 99,
                  "stored stamps consecutive at 1 µs with the µs digits "
                  "exercised (≥99 of 100 off the ms boundary)",
                  f"first stamps {stamps_us[:3]}")

            # The shared stamp at its new scale: a 1-us window holds exactly
            # one stored timestamp, and the 10^3 samples that share it
            # collapse to one populated bucket of the grid — the old run's
            # 10^6-per-ms collapse, now 10^3-per-µs.
            row, q_s = envelope("if_q",
                                start + timedelta(milliseconds=500),
                                start + timedelta(milliseconds=500,
                                                    microseconds=1),
                                8)
            check(not envelope_ok(row),
                  "1-us deep zoom: envelope consistent where data exists",
                  envelope_ok(row) or f"scanned in {q_s:.1f}s")
            filled = [i for i, v in enumerate(row["values"]) if v is not None]
            check(1 <= len(filled) <= 2,
                  f"10^3 samples sharing one stored µs collapse to "
                  f"{len(filled)} populated bucket(s) — the storage floor "
                  "visible in the API",
                  f"buckets {filled}")

            # -- summary ----------------------------------------------------
            total_s = gen_s + upload_s + wait_s
            print("\n  summary")
            print(f"    rows          {N_TOTAL:,} x {len(CHANNELS)} channels "
                  f"on the run's one table")
            print(f"    parquet       {sizes / 1e9:.1f} GB across {N_CHUNKS} "
                  "chunks (float32 I/Q, snappy)")
            print(f"    generation    {gen_s:.0f}s client-side")
            print(f"    upload        {upload_s:.0f}s")
            print(f"    settle        {wait_s:.0f}s "
                  f"({N_TOTAL / max(wait_s, 1e-9):,.0f} rows/s server-side)")
            print(f"    end-to-end    {total_s / 60:.1f} min "
                  f"({N_TOTAL / max(total_s, 1e-9):,.0f} rows/s)")
            print(f"\n  open the run:  {args.base_url}/run/{run.id}")

        print("\nRESULT: " + ("PASS — 1 Gsps burst loaded and verified"
                             if not failures else
                             f"FAIL — {len(failures)} check(s): {failures}"))
        return 0 if not failures else 1
    finally:
        if args.keep_files:
            print(f"\n  keeping parquet in {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
