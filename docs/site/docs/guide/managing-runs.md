---
sidebar_position: 3
---

# Managing runs

Runs carry the campaign's metadata; telemetry, snapshots, and queries all
hang off them. This page covers the run lifecycle in the UI — creating,
naming, describing (properties), and deleting — plus the system association.

## The run list

The Home page lists runs newest-first. The filter bar narrows the loaded
list client-side and instantly — by name, by **System**, and by a
**Created** from/to date range. **Clear filters** appears while any filter
is active and resets them all. Choose a run to open its **RunInfo** page.

## Create

1. Choose **New Run**.
2. Type the name (the field is focused) and choose **Create**.

Runs optionally belong to a **system** — the vehicle or rig that produced
them. The New Run dialog carries a **System** selector ("Optional.
Immutable after creation."), as does the API (`NewRun.systemId`); the
association is immutable afterwards. RunInfo shows a run's system, or
"No system" when it has none.

## Rename

On RunInfo, choose **Rename**, type the new name in the dialog's **Name**
field, and choose **Save**.

## Properties

Properties are the run's key/value facts — test-stand ID, configuration
revision, operator, weather. They are what makes a run findable and what
later trend queries filter by.

- **Add property** opens the dialog: **Name** + **Value**.
- A property is unique per run and name; setting an existing name updates it.
- **Edit property ⟨name⟩** and **Delete property ⟨name⟩** act on a single
  entry.

## Delete

RunInfo's **Delete run** asks for confirmation first.

> **WARNING — cascade, and a lakehouse residual.** Deleting a run removes
> its metadata: properties, the channel catalog, and ingest-job history go
> with it (foreign-key cascade). The run's **Iceberg table is not deleted** —
> no garbage collection exists in this slice, so its telemetry data stays on
> S3 until removed out-of-band. This is recorded (the client slice's
> register, S-3, 2026-12-07) and deliberately not scheduled: interfaces and
> schemas are free to change until the first tagged release — the posture
> Mark recorded at the stream-hierarchy CDR (2026-12-08), which covers this
> residual as well.

## Systems

Systems group runs by the vehicle/rig that produced them, and later slices
scope permissions and device enrollment by system. Today the surface is
minimal: create and list via the API (`createSystem`, `systems`); the UI
shows each run's system. Stream-label conventions are namespaced by system
(`fc1.imu_data`) — see [Ingesting timeseries](ingesting-timeseries.md).
