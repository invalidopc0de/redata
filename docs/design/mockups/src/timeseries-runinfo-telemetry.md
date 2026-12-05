# Run Info — Telemetry section (`/run/:id`)

Added below the Properties section. Upload a Parquet file, watch ingest jobs
settle, review the ingested channels, and jump to plotting.

[[ :logo: reData | *Runs* | Explore | Search ]]

## Static Fire #7

System: Zephyr engine stand · Created 2026-12-01 14:02 · Updated 2026-12-05 09:31

[Rename] [Delete run]{danger}

### Properties

*(existing read-only table + Set-property form — unchanged by this slice)*

| Name | Value |
| ---- | ----- |
| config | rev-C |
| operator | j.smith |

### Telemetry

Upload a recorded Parquet file. The time column is auto-detected; override
it here only if the file uses an unusual name.

File
[_____________________________]{type:file required}

Time column override *(optional — leave blank to auto-detect)*
[_____________________________]

[Upload]*

> **Polling:** while any job is RECEIVED or INGESTING, this list refreshes
> every 2s; when all jobs settle, polling stops (no idle traffic).

#### Ingest jobs

| File | Size | Status | Channels | Detail |
| ---- | ---- | ------ | -------- | ------ |
| chunk-0003.parquet | 8.4 KB | COMPLETE | 2 | time `timestamp` |
| chunk-0002.parquet | 8.4 KB | COMPLETE | 2 | time `timestamp` |
| chunk-0001.parquet | 8.4 KB | FAILED | — | schema mismatch: expected… |

> A **FAILED** job's Detail shows the server's error (truncated, full text on
> hover). Re-uploading the same file retries it — failed jobs are revived by
> chunk-id (D8/D11); plain file uploads are simply re-uploaded.

#### Ingested channels

| Channel | Unit | Rows | Time range |
| ------- | ---- | ---- | ---------- |
| ego | — | 600 | 00:00:00 → 00:09:59 |
| temp | — | 600 | 00:00:00 → 00:09:59 |
| thrust | lbf | 600 | 00:00:00 → 00:09:59 |

[Explore these channels →](#)

> **Empty state (no telemetry yet):** a dim "No telemetry yet." hint shows
> above the upload control; the jobs and channels tables are hidden; the
> "Explore these channels" button is absent.
>
> **Upload states:** idle / uploading (button spinner, control disabled) /
> error (alert callout with the server's reason; a 4xx keeps the file
> un-submitted, a network/5xx failure keeps the file selected for retry) /
> success (the 202 adds a job to the list and clears the input).
>
> **Accessibility:** the channels table region is keyboard-scrollable and
> labeled (slice-1 table convention); the upload control uses a real
> `input[type=file]` with an associated label.
>
> **Design note:** this section lives on the full RunInfo page
> (`/run/:id`). The Explore inspector (Variant B) shows a *read-only*
> telemetry summary and links here — it does not duplicate the upload or
> jobs UI.
