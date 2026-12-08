"""Benchmark stress test for the redata Python client.

A release-time check, not a per-commit one (test plan → automation policy):
it needs a live full stack and takes minutes, so it stays out of the pytest
suites and runs as part of the release verification.

Loads a realistic campaign-scale stream fleet through the client's public
API and verifies the result end to end:

    50 streams × 20 channels = 1000 distinct channels,
    each stream at 100 Hz for 10 s = 1000 samples (50,000 rows,
    1,000,000 channel values), every row carrying a per-stream
    `msg_id` counter (the transmitter-counter case from the dedup design).

Layout note — one run, many streams (stream-hierarchy slice): the run's
single Iceberg table widens additively as each stream's chunk arrives
(stream-hierarchy design D4 — additive channel evolution), so the whole
fleet shares ONE run: the vehicle shape. Streams are disjoint logical
data sources identified by their `stream_id` label; the channel names
below are globally unique across the fleet, so bare channel names still
identify every channel unambiguously (the qualified names —
`<stream label>.<name>` — are verified separately by the integration
suite's stream tests).

Phases (all timed):
  1. create the run;
  2. push every sample through 50 live sessions on the ONE run
     (interleaved by sample index — the streams are concurrent in time;
     pushes are NOT paced in real time: a benchmark loads as fast as it
     can, the 100 Hz defines the timestamp spacing and the sample count);
  3. flush + close every session (one Parquet chunk per stream → one
     ingest job per chunk, all on the one run) and collect the job handles;
  4. wait every job to settle; then a redundancy check — stream 0 is
     re-uploaded with the same msg_ids, and its job must report
     `deduplicated_rows == 1000` (every pair already stored);
  5. verify: job statuses + dedup counts, the channel catalog (1000
     channels on the one run, row counts), and stored data (series queries
     spot-checked against the exact generating formula);
  6. delete the run (run deletion is not part of the v1 client surface —
     the same raw-mutation pattern the integration suite uses; the Iceberg
     table is left behind, server gap S-3).

Usage:
    .venv/bin/python benchmarks/stress_test.py --url http://localhost:18099
    (or $REDATA_TEST_SERVER_URL / $REDATA_URL; --keep skips cleanup)

Exit code 0 = every check passed; non-zero = a check failed (the runs are
kept for diagnosis on failure unless --keep).
"""
from __future__ import annotations

import argparse
import os
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone

from redata import Client, IngestJob, IngestJobStatus, JobHandle, Run

# The value formula: channel g's sample i carries g * VALUE_STRIDE + i, so
# every stored value is exactly predictable and integer-typed (the int64
# write path). Stride keeps channel g's values below channel g+1's range.
VALUE_STRIDE = 100_000


def channel_name(global_index: int) -> str:
    return f"ch_{global_index:04d}"


def expected_value(global_index: int, sample: int) -> int:
    return global_index * VALUE_STRIDE + sample


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--url", default=None,
                   help="server base URL (default: $REDATA_TEST_SERVER_URL, "
                        "then $REDATA_URL)")
    p.add_argument("--streams", type=int, default=50)
    p.add_argument("--channels-per-stream", type=int, default=20,
                   dest="channels_per_stream")
    p.add_argument("--rate", type=int, default=100, help="Hz per stream")
    p.add_argument("--duration", type=int, default=10, help="seconds per stream")
    p.add_argument("--keep", action="store_true",
                   help="do not delete the runs afterwards")
    p.add_argument("--job-timeout", type=float, default=300.0,
                   help="per-job wait timeout in seconds")
    return p.parse_args()


def resolve_url(args: argparse.Namespace) -> str:
    url = (args.url or os.environ.get("REDATA_TEST_SERVER_URL")
           or os.environ.get("REDATA_URL"))
    if not url:
        sys.exit("no server URL: pass --url or set $REDATA_TEST_SERVER_URL "
                 "or $REDATA_URL")
    return url


class Bench:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.client: Client | None = None
        self.samples = args.rate * args.duration
        self.total_channels = args.streams * args.channels_per_stream
        self.tag = uuid.uuid4().hex[:8]
        self.bench_run: Run | None = None
        self.handles: list[JobHandle] = []
        self.settled: list[IngestJob] = []
        self.failures: list[str] = []
        # Shared time base: every stream samples the same 10 s window at
        # its own rate; the start is whole-second (epoch-aligned) so the
        # series verification's bucket boundaries land exactly on samples.
        self.start = datetime.now(timezone.utc).replace(microsecond=0)
        self.step = timedelta(milliseconds=1000 // args.rate)

    def check(self, ok: bool, label: str, detail: str = "") -> bool:
        mark = "ok " if ok else "FAIL"
        print(f"      [{mark}] {label}" + (f" — {detail}" if detail else ""))
        if not ok:
            self.failures.append(label)
        return ok

    def phase(self, n: int, total: int, title: str) -> float:
        print(f"\n[{n}/{total}] {title} ...", flush=True)
        return time.monotonic()

    # -- phase 1: the run ----------------------------------------------------
    def create_run(self) -> None:
        t = self.phase(1, 6, "creating the run")
        self.bench_run = self.client.create_run(f"bench-{self.tag}")
        print(f"      {self.bench_run.name} in {time.monotonic() - t:.1f}s")

    # -- phase 2: push ------------------------------------------------------
    def push_all(self) -> None:
        t = self.phase(2, 6, f"pushing {self.args.streams * self.samples:,} samples "
                             f"through {self.args.streams} sessions on one run")
        sessions = []
        for s in range(self.args.streams):
            label = f"bench.stream_{s:02d}"
            sessions.append(self.client.session(self.bench_run, stream=label))
        base_of = lambda s: s * self.args.channels_per_stream  # noqa: E731
        for i in range(self.samples):
            ts = self.start + i * self.step
            for s, session in enumerate(sessions):
                base = base_of(s)
                values = {
                    channel_name(base + c): expected_value(base + c, i)
                    for c in range(self.args.channels_per_stream)
                }
                session.push(ts, values, msg_id=i)
        elapsed = time.monotonic() - t
        total = self.args.streams * self.samples
        print(f"      {total:,} pushes in {elapsed:.1f}s "
              f"({total / elapsed:,.0f} samples/s client-side)")
        self.sessions = sessions

    # -- phase 3: flush + close ---------------------------------------------
    def flush_and_close(self) -> None:
        t = self.phase(3, 6, "flushing + closing sessions (one chunk per stream)")
        for session in self.sessions:
            handle = session.flush()  # delivers the buffered chunk, returns its job
            assert handle is not None, "a full session must deliver a job on flush"
            self.handles.append(handle)
            session.close()
        print(f"      {len(self.handles)} chunks uploaded in "
              f"{time.monotonic() - t:.1f}s")

    # -- phase 4: wait + redundancy ------------------------------------------
    def wait_jobs(self) -> None:
        t = self.phase(4, 6, f"waiting for {len(self.handles)} ingest jobs")
        for handle in self.handles:
            self.settled.append(handle.wait(timeout=self.args.job_timeout))
        wall = time.monotonic() - t
        staged = sum(job.size_bytes or 0 for job in self.settled)
        latencies = sorted(
            (job.updated_at - job.created_at).total_seconds()
            for job in self.settled
        )
        med = latencies[len(latencies) // 2]
        print(f"      all settled in {wall:.1f}s wall "
              f"({len(self.settled) / wall:.1f} jobs/s with the server's workers)")
        print(f"      staged {staged / 1e6:.1f} MB; server job latency "
              f"min/med/max {latencies[0]:.1f}/{med:.1f}/{latencies[-1]:.1f}s")

    def redundancy_check(self) -> None:
        # Stream 0 again, same stream label and same msg_ids: every pair is
        # already stored, so the job must dedup all of them (first-writer-
        # wins keeps the originals; the stored values are identical anyway).
        print("      redundancy check: re-uploading stream 0 ...", flush=True)
        with self.client.session(self.bench_run, stream="bench.stream_00") as s:
            for i in range(self.samples):
                ts = self.start + i * self.step
                values = {
                    channel_name(c): expected_value(c, i)
                    for c in range(self.args.channels_per_stream)
                }
                s.push(ts, values, msg_id=i)
        # The context manager's close() flushes; find the jobs by polling the
        # run's job list (the client exposes no ingestJobs(runId) method —
        # the raw-mutation pattern the integration suite uses). The one run
        # now carries streams+1 jobs: the fleet's, plus the re-upload.
        deadline = time.monotonic() + self.args.job_timeout
        want = self.args.streams + 1
        jobs: list[dict] = []
        while time.monotonic() < deadline:
            data = self.client._gql(
                "query ($runId: ID!) { ingestJobs(runId: $runId) { id status "
                "deduplicatedRows } }",
                {"runId": self.bench_run.id},
            )
            jobs = data["ingestJobs"]
            if len(jobs) >= want and all(j["status"] == "COMPLETE" for j in jobs):
                break
            time.sleep(1.0)
        else:
            self.check(False, "redundancy jobs settled", "timed out")
            return
        # The fleet's jobs deduplicated 0 (everything new); the redundant one
        # deduplicated all `samples` (everything already stored).
        deduped = [j for j in jobs if j["deduplicatedRows"] == self.samples]
        original = [j for j in jobs if j["deduplicatedRows"] == 0]
        self.check(
            len(deduped) == 1,
            "redundant upload deduplicated every row",
            f"jobs reporting deduplicated_rows={self.samples}: {len(deduped)}",
        )
        self.check(
            len(original) == self.args.streams,
            f"the fleet's {self.args.streams} jobs still report 0 deduplicated",
            f"jobs reporting 0: {len(original)}",
        )

    # -- phase 5: verify ------------------------------------------------------
    def verify(self) -> None:
        self.phase(5, 6, "verifying")
        client = self.client

        # Job statuses + dedup counts on the first 50 jobs.
        bad_status = [j.id for j in self.settled if j.status is not IngestJobStatus.COMPLETE]
        self.check(not bad_status, "all jobs COMPLETE",
                   f"{len(bad_status)} non-complete")
        # The dedup path ran (msg_id present) and found nothing new: 0.
        bad_dedup = [j.id for j in self.settled if j.deduplicated_rows != 0]
        self.check(not bad_dedup, "every job deduplicated 0 rows (all unique)",
                   f"{len(bad_dedup)} jobs with a non-zero count")

        # Channel catalog: the ONE run carries the whole fleet — 1000
        # channels, names exact, row counts exact (no duplicates in the
        # first 50 jobs, so staged == stored; stream 0's redundancy
        # re-upload inflates its channels' staged row_count — server gap
        # S-2, reported not asserted).
        channels = client.run_channels(self.bench_run)
        by_name = {ch.name: ch for ch in channels}
        want = {channel_name(g) for g in range(self.total_channels)}
        self.check(
            len(channels) == self.total_channels and set(by_name) == want,
            f"the run carries all {self.total_channels} channels, names exact",
            f"got {len(channels)} channels ({len(set(by_name))} distinct names)",
        )
        inflated = {channel_name(c) for c in range(self.args.channels_per_stream)}
        wrong_rows: list[str] = []
        for name, ch in by_name.items():
            # Stream 0's channels took the redundant re-upload: their staged
            # row_count is 2x (S-2). Everyone else: exactly `samples` rows.
            want_rows = self.samples * (2 if name in inflated else 1)
            if ch.row_count != want_rows:
                wrong_rows.append(f"{name}={ch.row_count}")
        self.check(not wrong_rows, "row counts exact",
                   f"{len(wrong_rows)} channels off, e.g. {wrong_rows[:3]}")
        # Stream 0's inflation is the S-2 symptom — report it, don't fail on
        # it (the stored truth is checked via series below).
        s0_rows = {by_name[channel_name(c)].row_count
                   for c in range(self.args.channels_per_stream)
                   if channel_name(c) in by_name}
        print(f"      note: stream 0 channels report row_count "
              f"{sorted(s0_rows)} after the redundant re-upload "
              "(staged-count inflation, server gap S-2; stored data is exact)")

        # Stored data: spot-check the first, middle, and last stream — every
        # channel, every bucket, exact values. The server's buckets are
        # whole seconds (BucketSeconds = ceil(span/buckets), floored at 1),
        # so with `buckets = duration` every bucket is one second wide and
        # holds exactly `rate` consecutive samples: the bucket value is the
        # exact average g*STRIDE + k*rate + (rate-1)/2.
        buckets = self.args.duration
        until = self.start + self.args.duration * timedelta(seconds=1)
        since = self.start.isoformat().replace("+00:00", "Z")
        until_s = until.isoformat().replace("+00:00", "Z")
        spot = sorted({0, self.args.streams // 2, self.args.streams - 1})
        for s in spot:
            stream_channels = [
                by_name[channel_name(s * self.args.channels_per_stream + c)]
                for c in range(self.args.channels_per_stream)
            ]
            series = client.series(stream_channels, since=since, until=until_s,
                                   buckets=buckets)
            n = len(series.timestamps)
            ok_grid = n == buckets and all(
                abs(series.timestamps[k] - (self.start.timestamp() + k)) < 1e-6
                for k in range(n)
            )
            self.check(ok_grid,
                       f"stream {s}: {n} whole-second buckets on the clock",
                       "" if ok_grid else f"grid length {n}")
            bad_values: list[str] = []
            for ch in series.channels:
                # Order-independent: the global channel index comes from the
                # channel's own name (globally unique across the fleet).
                g = int(ch.name.removeprefix("ch_"))
                vals = series.values[ch.name]
                if len(vals) != buckets:
                    bad_values.append(f"{ch.name}: length {len(vals)}")
                    continue
                for k, v in enumerate(vals):
                    want = (g * VALUE_STRIDE + k * self.args.rate
                            + (self.args.rate - 1) / 2)
                    if v is None or abs(v - want) > 1e-6:
                        bad_values.append(
                            f"{ch.name}[{k}]={v} want {want}")
                        break
            self.check(not bad_values,
                       f"stream {s}: all {len(series.channels)} channels exact",
                       "; ".join(bad_values[:3]))

    # -- phase 6: cleanup ------------------------------------------------------
    def cleanup(self) -> None:
        self.phase(6, 6, "cleanup")
        if self.args.keep:
            print("      --keep: run left in place")
            return
        deleted = 0
        try:
            self.client._gql("mutation ($id: ID!) { deleteRun(id: $id) }",
                             {"id": self.bench_run.id})
            deleted = 1
        except Exception as exc:  # noqa: BLE001 — cleanup must not mask results
            print(f"      [warn] deleteRun {self.bench_run.name}: {exc}")
        print(f"      {deleted}/1 run deleted "
              "(the Iceberg table is left behind — server gap S-3)")

    def run(self) -> int:
        if 1000 % self.args.rate != 0:
            sys.exit("--rate must divide 1000 so every sample lands on an "
                     "exact millisecond timestamp")
        url = resolve_url(self.args)
        print("redata benchmark stress test")
        print(f"  server:  {url}")
        print(f"  layout:  1 run × {self.args.streams} streams × "
              f"{self.args.channels_per_stream} channels "
              f"= {self.total_channels} channels on the run's one table")
        print("           (the table widens additively as each stream's chunk")
        print("            arrives — stream-hierarchy D4; streams are disjoint)")
        print(f"  scale:   {self.args.rate} Hz × {self.args.duration}s = "
              f"{self.samples} samples/stream; "
              f"{self.args.streams * self.samples:,} rows; "
              f"{self.total_channels * self.samples:,} channel values")
        with Client(url) as client:
            self.client = client
            self.create_run()
            try:
                self.push_all()
                self.flush_and_close()
                self.wait_jobs()
                self.redundancy_check()
                self.verify()
            finally:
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
    raise SystemExit(Bench(parse_args()).run())


if __name__ == "__main__":
    main()
