# Current-state factsheet — plot downsampling contract surface

> Provenance: item 1 was extracted by the scout agent (which then hit its
> 10-step budget); items 2–6 were completed by the coordinating session
> (main chat, no subagent dispatch). All citations verified against
> `develop` @ `5fa6ce1` on 2026-12-08. Facts only — no analysis.

## 1. dygraphs version

- `redata-frontend/package.json`: `"dygraphs": "^2.2.2"` (plus its type
  dependency).

## 2. GraphQL series query input

- `redata-server/graph/schemas/schema.graphqls:203`:
  `series(input: SeriesInput!): [Series!]!`
- `schema.graphqls:84-91` — input type and its documented clamp:

  ```graphql
  # Plot query input: time bounds are RFC3339 (the schema's timestamp
  # convention); buckets clamps server-side to 1..10000 (default 1200).
  input SeriesInput {
    channelIds: [ID!]!
    from: String!
    to: String!
    buckets: Int
  }
  ```

- Related (snapshot capture, for replay semantics): `schema.graphqls:96-100`
  — `PlotSnapshotInput.buckets: Int` is "optional; default 1200; clamped
  1..10000 (series rules)".

## 3. Series bucketing constants and function

- `redata-server/internal/series/series.go:40-42`:
  `DefaultBuckets = 1200`, `MaxBuckets = 10000`, `MaxChannels = 20`.
- `series.go:46,55-56`: buckets below 1 clamp to 1, above MaxBuckets clamp
  to MaxBuckets ("clamped rather than [rejected]").
- `series.go:168-176` — the whole-second floor:

  ```go
  // BucketSeconds is one downsample bucket's width in whole seconds:
  // ceil(span/buckets), floored at 1.
  func BucketSeconds(from, to time.Time, buckets int) int {
      n := int(math.Ceil(to.Sub(from).Seconds() / float64(buckets)))
      if n < 1 {
          n = 1
      }
      return n
  }
  ```

## 4. Frontend plot defaults

- `redata-frontend/src/api/timeseries.ts:57`:
  `export const DEFAULT_BUCKETS = 1200;`
- `timeseries.ts:68`: `fetchSeries` takes `buckets = DEFAULT_BUCKETS` as a
  defaulted parameter.
- `redata-frontend/src/pages/Explore.tsx:373`:
  `const buckets = opts?.buckets ?? DEFAULT_BUCKETS;` — the same default
  governs every query, including wheel-zoom re-queries; snapshot replay
  seeds `opts.buckets` from the captured definition.

## 5. Python client series surface

- `clients/python/src/redata/client.py:194-200`:

  ```python
  def series(
      self,
      channels: RunChannel | Sequence[RunChannel],
      *,
      buckets: int = 1200,
      since: str | None = None,
      until: str | None = None,
  ```

- `clients/python/src/redata/models.py:111-121` — the public result shape:
  `Series` dataclass with `channels: list[RunChannel]`,
  `timestamps: list[float]` ("epoch seconds (the server's grid)"),
  `values: dict[str, list[float | None]]` (channel name → per-bucket
  values, None = gap).

## Cross-check note for the report writer

The three integration-relevant invariants the design must respect:
(a) `buckets` is the ONLY resolution knob in the contract today (no
aggregation parameter exists — SeriesInput has 4 fields);
(b) the 1-second floor lives solely in `BucketSeconds` (one function,
series.go:168-176) — everything downstream (Assemble's ms-anchored grid,
the dense-grid densification) already speaks ms;
(c) snapshots freeze `buckets` (schema.graphqls:100), so replay semantics
are part of any resolution change.
