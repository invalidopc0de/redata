# Run Info — Telemetry (`/run/:id`)

Upload lives in a **dialog** opened from a header button next to Rename /
Delete run; the Telemetry section below properties shows jobs, channels, and
the link to plotting.

[[ :logo: reData | *Runs* | Explore | Search ]]

## Static Fire #7

System: Zephyr engine stand · Created 2026-12-01 14:02 · Updated 2026-12-05 09:31

[Upload telemetry]* [Rename] [Delete run]

### Properties

*(existing read-only table + Set-property form — unchanged by this slice)*

| Name | Value |
| ---- | ----- |
| config | rev-C |
| operator | j.smith |

### Telemetry

#### Ingest jobs

| File | Size | Status | Channels | Detail |
| ---- | ---- | ------ | -------- | ------ |
| chunk-0003.parquet | 8.4 KB | COMPLETE | 2 | time `timestamp` |
| chunk-0002.parquet | 8.4 KB | COMPLETE | 2 | time `timestamp` |
| chunk-0001.parquet | 8.4 KB | FAILED | — | schema mismatch: expected… |

> A **FAILED** job's Detail shows the server's error (truncated, full text
> on hover). Re-uploading the same file retries it — failed jobs are revived
> by chunk-id (D8/D11); plain file uploads are simply re-uploaded.
>
> **Polling:** while any job is RECEIVED or INGESTING, this list refreshes
> every 2s; when all jobs settle, polling stops (no idle traffic).

#### Ingested channels

| Channel | Unit | Rows | Time range |
| ------- | ---- | ---- | ---------- |
| ego | — | 600 | 00:00:00 → 00:09:59 |
| temp | — | 600 | 00:00:00 → 00:09:59 |
| thrust | lbf | 600 | 00:00:00 → 00:09:59 |

[Explore these channels →](#)

## Upload telemetry dialog

*(opens from the header button — or from the Telemetry empty state)*

::: modal
## Upload telemetry

File
[_____________________________]{type:file required}

Time column override *(optional — leave blank to auto-detect)*
[_____________________________]

[Cancel] [Upload]*
:::

> **Dialog behavior (slice-1 pattern):** focus starts on the file input;
> Esc/Cancel closes when not uploading; during upload the Upload button
> shows a spinner and the controls disable; errors (4xx reason, network
> failure) render as an alert callout INSIDE the dialog with the file
> selection preserved for retry; on 202 the dialog closes and the job
> appears in the list above.
>
> **Button order:** Upload telemetry first (the slice's primary action),
> Rename, Delete run last (destructive stays rightmost, slice-1 convention).
>
> **Empty state (no telemetry yet):** the Telemetry section shows a dim
> "No telemetry yet." hint with an Upload telemetry button that opens the
> same dialog; jobs/channels tables hidden; "Explore these channels" absent.
>
> **Accessibility:** real `input[type=file]` with an associated label; the
> dialog uses shadcn Dialog (Radix) semantics (focus trap, Esc to close) — a
> regular dialog, not an alertdialog (nothing destructive here).
