# 1 Gsps RF burst stress run — evidence

> Provenance: run executed 2026-12-09 against the dev stack (`:8080`,
> Trino 484, SeaweedFS). Loader: `scripts/rf_burst_demo.py` @ `7f449b7`.
> Verification numbers come from Trino's own query history
> (`/v1/query/<id>` → `queryStats`: `elapsedTime`, `processedInputPositions`,
> `physicalInputDataSize`) and raw REST probes — all measured, none estimated.
> The run is the timestamp-precision story at its extreme: one second of RF
> at 1 Gsps, where the ms storage floor holds 10⁶ samples per timestamp.

## 1. Setup

- Signal: 1 s of complex-baseband I/Q at 1 Gsps — 10⁹ samples per channel,
  LFM chirp 20→400 MHz + CW at 250 MHz (a=0.5) + AWGN σ=0.08; float32 I/Q,
  snappy, ~9.1 GB generated / 7.35 GB on Iceberg.
- Layout: 1000 chunks × 10⁶ rows = exactly 1 ms per chunk; constant timestamp
  per chunk → 1000 distinct stored timestamps across the run.
- Path: no reserved columns → plain-INSERT path into the implicit `''`
  stream. D11 makes `stream_id`/`msg_id` all-or-nothing, and MERGE dedup is
  O(n²) in rows scanned at 1000-chunk scale (no partition pruning on the join
  key), so the files deliberately take the plain path under bare channel
  names (`if_i`, `if_q`).

## 2. Ingest

- Generate: 9.1 GB in 91 s. Upload: 1000 files in 74 s (~123 MB/s).
- 1000/1000 jobs COMPLETE; settle 391 s (~0.39 s/job).
- Row counts exact: 1,000,000,000 per channel; zero deduplicated rows.
- First-attempt failure mode (pre-fix stack): Trino OOM'd twice (exit 3,
  `ExitOnOutOfMemoryError`) — once on a full-window plot with concurrent
  ingest, once on a verification scan with ingest idle. The scan-side
  isolation confirmed the root cause: ~18 concurrent Iceberg split readers
  whose Parquet buffers sit outside Trino's managed pools; `-Xmx1G` (317 MB
  already used at idle) had no room for them. Fixed by `-Xmx4G`
  (`fix/stack-resilience` @ `295d375`).

## 3. Plot-path verification (post-fix, 4 GiB heap)

| Query | Trino elapsed | Rows processed | Physical read | Buckets |
| --- | --- | --- | --- | --- |
| Full window (10⁹ rows → 6 ms buckets) | 16.29 s | 10⁹ | 3.72 GB | 167 of 168 filled |
| 1 ms deep zoom (10⁶ samples → 1 ms buckets) | 598 ms | 10⁶ | 3.7 MB | 1 populated |

- Envelope invariants hold at both scales: `valuesMin ≤ values ≤ valuesMax`
  everywhere, null patterns identical across the three arrays.
- The 1 ms zoom is the storage floor made visible from the API side: 10⁶
  samples share one stored millisecond and collapse into a single bucket —
  the ms floor is the finest resolution the plot path can show.
- The full-window query that OOM'd Trino twice at 1 GiB now completes in
  16.29 s at 4 GiB (client wall 15–16 s incl. GraphQL).

## 4. File-level pruning (#4)

- `$files` metadata: 1000 files, one per 1 ms chunk; per-file `ts` bounds
  exact — consecutive files carry `lower=upper=` their own millisecond
  (`07:36:57.998`, `07:36:57.999`, …), plus per-channel min/max.
- Trino prunes on those bounds: a 1 ms window touches 34 splits (1 data
  file); the full window touches 1033 (all 1000 files). On the plot path the
  payoff is 3.7 MB / 598 ms vs 3.72 GB / 16.29 s — 0.05% of the data for the
  zoom.
- Bonus: `count(*)` over the full window answered from row-group statistics
  alone — 49.8 MB physical read (file footers), 5.31 s, 10⁹ rows counted
  without reading a single row, because the predicate fully contains every
  row group's `ts` range.

## 5. Findings beyond the run

- Catalog `tsMin`/`tsMax` are truncated to the second: the raw API returns
  `tsMin=tsMax='2026-12-09T07:36:57Z'` for a run whose data spans
  `57.000–57.999`. Sub-second runs collapse to a zero-width bound. The dots
  gate degrades safely (interval 0 → no dots — the right answer for a 1 ns
  sample interval, but for the wrong reason). Precision-slice item: catalog
  bounds need µs as well.
- The Python client's 30 s default timeout aborted the 10⁹-row verification
  scan client-side mid-flight (the server-side query kept running and
  contributed to the second OOM); the loader now uses 900 s (`7f449b7`).

## 6. Verdict

The plot-resolution design holds at 1 Gsps: ms-floor bucketing, the
min/avg/max envelope, pixel-density downsampling, and file-level pruning all
behave as designed at the extreme of the timestamp-precision story.
