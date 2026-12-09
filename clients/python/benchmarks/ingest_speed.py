"""Live-ingest speed benchmark for the redata Python client.

A measurement tool, not a correctness gate: it answers one question with
numbers — how fast can the client ingest live data, in MB/s? The release
check remains benchmarks/stress_test.py (exact values, dedup under
redundancy, catalog verification); here the checks are light (jobs settle,
row counts exact, data queryable) and the numbers are the deliverable.

Method
------
One run, N live sessions (one per stream) on the client's Session API —
the live-push path a real recorder uses: samples buffer in the session,
and at the row threshold or flush interval the buffer is cut into one
snappy Parquet chunk and uploaded. The drain is synchronous inside
push() (no timer thread), so push wall time includes Parquet serialization,
upload, and server acceptance — backpressure shows up as push stalls. That
is the live ingest ceiling as the client experiences it. Chunks ingest
server-side while the push continues; the benchmark waits for every job
after the final close.

Two modes:

  paced (default) — real time: sample i is pushed at wall t0 + i/rate, so
    the run reproduces a live stream at the configured rate. The numbers
    say whether the pipeline keeps up (drift, backpressure events) and how
    far behind real time stored data falls (live lag, job latency).
  burst — as fast as client and server allow, over a data-time span
    anchored to end at ~now (a backfill). The push wall gives the
    sustained ceiling in MB/s.

Reported rates (MB = 10^6 bytes):

  payload — the source data rate: rows × channels × 8 B (float64 values;
    the timestamp and msg_id/stream_id columns are excluded). This is the
    "MB/s of telemetry" number, independent of compression.
  wire    — snappy Parquet bytes the server staged (per-job sizeBytes)
    over the push wall: what actually crossed the network. Depends on the
    data's compressibility — the synthetic signal here (sines + modest
    noise) sits between white noise (worst case) and pure tones (best
    case) for real telemetry.
  end-to-end — payload over the full wall (first push → every job settled).

Also reported: per-job server ingest latency (created → updated), the tail
settle wall, buffer-cap blocking events (counted from the session's
backpressure warnings), and peak buffered rows.

Usage:
    .venv/bin/python benchmarks/ingest_speed.py --url http://localhost:8080
    .venv/bin/python benchmarks/ingest_speed.py --mode burst
    (or $REDATA_TEST_SERVER_URL / $REDATA_URL; --keep skips cleanup)

Exit code 0 = every check passed; non-zero = a check failed (the run is
kept for diagnosis on failure unless --keep).
"""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys
import time
import uuid
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone

import numpy as np

from redata import Client, Session

# The server's terminal job statuses (schema: IngestJobStatus).
SETTLED_STATUSES = ("COMPLETE", "FAILED")

JOBS_QUERY = """
query ($runId: ID!) {
  ingestJobs(runId: $runId) {
    id status sizeBytes deduplicatedRows createdAt updatedAt
  }
}
"""

# RFC3339 with a nanosecond fraction: truncate to microseconds, which is
# all datetime.fromisoformat takes and all the latency math needs.
_NANO_FRACTION = re.compile(r"\.(\d{7,})")


def _parse_rfc3339(value: str) -> datetime:
    trimmed = _NANO_FRACTION.sub(lambda m: "." + m.group(1)[:6], value)
    return datetime.fromisoformat(trimmed.replace("Z", "+00:00"))


def resolve_url(args: argparse.Namespace) -> str:
    url = (args.url or os.environ.get("REDATA_TEST_SERVER_URL")
           or os.environ.get("REDATA_URL"))
    if not url:
        sys.exit("no server URL: pass --url or set $REDATA_TEST_SERVER_URL "
                 "or $REDATA_URL")
    return url


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--url", default=None,
                   help="server base URL (default: $REDATA_TEST_SERVER_URL, "
                        "then $REDATA_URL)")
    p.add_argument("--streams", type=int, default=4)
    p.add_argument("--channels-per-stream", type=int, default=16,
                   dest="channels_per_stream")
    p.add_argument("--rate", type=int, default=1000,
                   help="Hz per stream (must divide 1000 so every sample "
                        "lands on an exact millisecond timestamp)")
    p.add_argument("--duration", type=int, default=60,
                   help="seconds of data per stream")
    p.add_argument("--mode", choices=("paced", "burst"), default="paced",
                   help="paced = real-time stream; burst = max-speed "
                        "backfill (the throughput ceiling)")
    p.add_argument("--flush-rows", type=int, default=10_000,
                   dest="flush_rows",
                   help="session chunk threshold (rows); chunks flow during "
                        "the run, like a live recorder")
    p.add_argument("--flush-interval", type=float, default=5.0,
                   dest="flush_interval",
                   help="session flush interval (seconds); dominant in "
                        "paced mode")
    p.add_argument("--no-msg-ids", action="store_true", dest="no_msg_ids",
                   help="push without msg_id counters (plain-INSERT path, "
                        "no dedup MERGE) — measures the bare pipeline")
    p.add_argument("--seed", type=int, default=20261209)
    p.add_argument("--keep", action="store_true",
                   help="do not delete the run afterwards")
    p.add_argument("--job-timeout", type=float, default=300.0,
                   dest="job_timeout")
    return p.parse_args()


class _BackpressureCounter(logging.Handler):
    """Counts the sessions' buffer-cap warnings (the session logs one per
    session when push() starts blocking at max_buffer_rows)."""

    def __init__(self) -> None:
        super().__init__(level=logging.WARNING)
        self.events = 0

    def emit(self, record: logging.LogRecord) -> None:
        message = record.getMessage()
        if "push()" in message and "blocking" in message:
            self.events += 1


def make_signals(samples: int, channels: int, rate: float,
                 seed: int) -> np.ndarray:
    """One stream's (samples × channels) float64 matrix: sines spread
    deterministically over 0.5-5 Hz plus modest noise — sensor-representative
    for snappy compression (pure noise overstates wire MB/s, pure tones
    understate it)."""
    rng = np.random.default_rng(seed)
    t = np.arange(samples) / rate
    sig = np.empty((samples, channels))
    for c in range(channels):
        freq = 0.5 + 4.5 * (((c * 37) % 101) / 100.0)
        phase = ((c * 53) % 97) / 97.0 * 2.0 * np.pi
        sig[:, c] = np.sin(2.0 * np.pi * freq * t + phase)
        sig[:, c] += 0.1 * rng.standard_normal(samples)
    return sig


class SpeedBench:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.samples = args.rate * args.duration
        self.total_rows = args.streams * self.samples
        self.total_channels = args.streams * args.channels_per_stream
        # Payload: float64 values only — the source data rate.
        self.payload_bytes = self.total_rows * args.channels_per_stream * 8
        self.tag = uuid.uuid4().hex[:8]
        # Paced: the grid tracks wall time from now. Burst: anchored so the
        # data-time span ends at ~now (a backfill landing in the present).
        offset = 0 if args.mode == "paced" else -args.duration
        self.start = (datetime.now(timezone.utc)
                      + timedelta(seconds=offset)).replace(microsecond=0)
        self.step = timedelta(seconds=1.0 / args.rate)
        self.failures: list[str] = []
        self.push_wall = 0.0
        self.close_wall = 0.0
        self.settle_wall = 0.0
        self.peak_buffer = 0
        self.jobs: list[dict] = []
        self._stack = ExitStack()
        self._counter = _BackpressureCounter()

    def check(self, ok: bool, label: str, detail: str = "") -> bool:
        mark = "ok " if ok else "FAIL"
        print(f"      [{mark}] {label}" + (f" — {detail}" if detail else ""))
        if not ok:
            self.failures.append(label)
        return ok

    # -- phase 1: the run ----------------------------------------------------
    def create_run(self) -> None:
        print("\n[1/5] creating the run ...", flush=True)
        t = time.monotonic()
        self.bench_run = self.client.create_run(f"speed-{self.tag}")
        print(f"      {self.bench_run.name} in {time.monotonic() - t:.1f}s")

    # -- phase 2: push -------------------------------------------------------
    def push_all(self) -> None:
        a = self.args
        mode = "real-time" if a.mode == "paced" else "max-speed backfill"
        print(f"\n[2/5] pushing {self.total_rows:,} samples through "
              f"{a.streams} sessions ({mode}) ...", flush=True)
        self.sessions = []
        for s in range(a.streams):
            session = Session(self.client, self.bench_run,
                              stream=f"bench.speed_{s:02d}",
                              flush_rows=a.flush_rows,
                              flush_interval=a.flush_interval)
            self._stack.enter_context(session)
            self.sessions.append(session)
        self.signals = [
            make_signals(self.samples, a.channels_per_stream, a.rate,
                         a.seed + s)
            for s in range(a.streams)
        ]
        self.names = [
            [f"ch_{s * a.channels_per_stream + c:04d}"
             for c in range(a.channels_per_stream)]
            for s in range(a.streams)
        ]
        t0 = time.monotonic()
        for i in range(self.samples):
            ts = self.start + i * self.step
            for s, session in enumerate(self.sessions):
                values = dict(zip(self.names[s], self.signals[s][i].tolist()))
                session.push(ts, values,
                             msg_id=None if a.no_msg_ids else i)
                if session.buffered_rows > self.peak_buffer:
                    self.peak_buffer = session.buffered_rows
            if a.mode == "paced":
                slack = t0 + (i + 1) / a.rate - time.monotonic()
                if slack > 0:
                    time.sleep(slack)
        self.push_wall = time.monotonic() - t0
        rate = self.total_rows / self.push_wall
        print(f"      {self.total_rows:,} rows in {self.push_wall:.1f}s "
              f"({rate:,.0f} rows/s client-side)")

    # -- phase 3: close + settle ---------------------------------------------
    def settle(self) -> None:
        a = self.args
        print("\n[3/5] closing sessions + waiting for ingest jobs ...",
              flush=True)
        t = time.monotonic()
        self._stack.close()
        self.close_wall = time.monotonic() - t
        print(f"      final flush in {self.close_wall:.1f}s")
        t = time.monotonic()
        deadline = t + a.job_timeout
        while True:
            self.jobs = self.client._gql(
                JOBS_QUERY, {"runId": self.bench_run.id})["ingestJobs"]
            if self.jobs and all(j["status"] in SETTLED_STATUSES
                                 for j in self.jobs):
                break
            if time.monotonic() >= deadline:
                self.check(False, "all jobs settled", "timed out")
                break
            time.sleep(1.0)
        self.settle_wall = time.monotonic() - t
        print(f"      {len(self.jobs)} jobs settled in {self.settle_wall:.1f}s")

    # -- phase 4: checks ------------------------------------------------------
    def verify(self) -> None:
        a = self.args
        print("\n[4/5] checking ...", flush=True)
        bad = [j["id"] for j in self.jobs if j["status"] != "COMPLETE"]
        self.check(not bad, f"all {len(self.jobs)} jobs COMPLETE",
                   f"{len(bad)} non-complete")
        if not a.no_msg_ids:
            deduped = [j for j in self.jobs if (j["deduplicatedRows"] or 0)]
            self.check(not deduped, "every job deduplicated 0 rows",
                       f"{len(deduped)} jobs dropped rows")
        channels = self.client.run_channels(self.bench_run)
        wrong = [ch.name for ch in channels if ch.row_count != self.samples]
        self.check(
            len(channels) == self.total_channels and not wrong,
            f"catalog: {self.total_channels} channels × {self.samples:,} "
            "rows exact",
            f"{len(channels)} channels, {len(wrong)} row counts off "
            f"(e.g. {wrong[:3]})")
        # Queryable: a series query over the first channel's full range sees
        # real values (not an all-null envelope).
        series = self.client.series(channels[0])
        seen = any(v is not None
                   for v in series.values[series.channels[0].name])
        self.check(seen, "series query sees stored data",
                   "" if seen else "all buckets null")

    # -- phase 5: results + cleanup -------------------------------------------
    def summary(self) -> None:
        a = self.args
        print("\n[5/5] ingest speed results", flush=True)
        wire = sum(j["sizeBytes"] for j in self.jobs)
        payload_mb = self.payload_bytes / 1e6
        wire_mb = wire / 1e6
        total_wall = self.push_wall + self.close_wall + self.settle_wall
        latencies = sorted(
            (_parse_rfc3339(j["updatedAt"])
             - _parse_rfc3339(j["createdAt"])).total_seconds()
            for j in self.jobs)
        med = latencies[len(latencies) // 2] if latencies else 0.0

        print(f"      mode:      {a.mode}"
              f"{' (real-time stream)' if a.mode == 'paced' else ' (backfill)'}"
              f"  ·  msg_ids {'off' if a.no_msg_ids else 'on'}"
              f"  ·  flush {a.flush_rows:,} rows / {a.flush_interval:g}s")
        print(f"      layout:    {a.streams} streams × "
              f"{a.channels_per_stream} channels = {self.total_channels} "
              f"channels; {a.rate} Hz × {a.duration}s = "
              f"{self.samples:,} samples/stream; {self.total_rows:,} rows")
        print(f"      payload:   {payload_mb:.2f} MB source data "
              f"({self.total_rows * a.channels_per_stream:,} values × 8 B)")
        print(f"      wire:      {wire_mb:.2f} MB snappy Parquet staged "
              f"({wire_mb / payload_mb:.2f}× payload)")
        print()
        print(f"      payload rate     {payload_mb / self.push_wall:8.2f} MB/s"
              f"   source data during the push phase "
              f"({self.push_wall:.1f}s wall)")
        print(f"      wire rate        {wire_mb / self.push_wall:8.2f} MB/s"
              f"   client → server (staged / push wall)")
        print(f"      end-to-end       {payload_mb / total_wall:8.2f} MB/s"
              f"   payload / (push + close + settle = {total_wall:.1f}s)")
        if a.mode == "paced":
            drift = self.push_wall - a.duration
            verdict = ("kept real time" if abs(drift) <= 1.0 else
                       "DRIFT — the pipeline could not keep real time")
            print(f"      pacing drift   {drift:+8.1f} s over "
                  f"{a.duration}s ({verdict})")
        print(f"      server latency   {latencies[0]:.1f}/{med:.1f}/"
              f"{latencies[-1]:.1f} s min/med/max per job "
              f"({len(self.jobs)} jobs; ingest overlapped the push)")
        ttq = self.close_wall + self.settle_wall
        print(f"      time-to-queryable {ttq:6.1f} s after the last sample "
              f"(final flush {self.close_wall:.1f}s + settle "
              f"{self.settle_wall:.1f}s)")
        if a.mode == "paced" and self.jobs:
            last_ts = self.start + (self.samples - 1) * self.step
            newest = max(_parse_rfc3339(j["updatedAt"]) for j in self.jobs)
            print(f"      live lag       {(newest - last_ts).total_seconds():6.1f} s"
                  " — newest sample's data-time → stored")
        print(f"      backpressure     {self._counter.events} sessions hit "
              f"the buffer cap; peak buffer {self.peak_buffer:,} rows")

    def cleanup(self) -> None:
        run = getattr(self, "bench_run", None)
        if run is None:
            return  # the run was never created; nothing to clean
        if self.args.keep:
            print("\n      --keep: run left in place")
            return
        try:
            self.client._gql("mutation ($id: ID!) { deleteRun(id: $id) }",
                             {"id": run.id})
            print("\n      run deleted (the Iceberg table is left behind — "
                  "server gap S-3)")
        except Exception as exc:  # noqa: BLE001 — cleanup must not mask results
            print(f"\n      [warn] deleteRun {run.name}: {exc}")

    def run(self) -> int:
        if 1000 % self.args.rate != 0:
            sys.exit("--rate must divide 1000 so every sample lands on an "
                     "exact millisecond timestamp")
        url = resolve_url(self.args)
        print("redata ingest speed benchmark")
        print(f"  server:  {url}")
        print(f"  mode:    {self.args.mode}")
        logging.getLogger("redata").addHandler(self._counter)
        with Client(url) as client:
            self.client = client
            try:
                self.create_run()
                self.push_all()
                self.settle()
            except Exception as exc:  # noqa: BLE001 — fail loud, keep the run
                self.check(False, "pipeline ran without error",
                           f"{type(exc).__name__}: {exc}")
            finally:
                try:
                    self._stack.close()
                except Exception:  # noqa: BLE001 — best-effort on the error path
                    pass
                logging.getLogger("redata").removeHandler(self._counter)
                if self.jobs:
                    self.verify()
                    self.summary()
                if self.failures and not self.args.keep:
                    print("\n  failures — run kept for diagnosis "
                          "(--keep would have kept it anyway)")
                    self.args.keep = True
                self.cleanup()
        print()
        if self.failures:
            print(f"RESULT: FAIL — {len(self.failures)} check(s) failed: "
                  + "; ".join(self.failures))
            return 1
        print("RESULT: PASS — every check passed")
        return 0


def main() -> None:
    raise SystemExit(SpeedBench(parse_args()).run())


if __name__ == "__main__":
    main()
