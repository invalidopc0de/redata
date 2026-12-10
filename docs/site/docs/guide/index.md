---
sidebar_position: 1
---

# User Guide

re:Data stores the artifacts of hardware test campaigns — runs and their
metadata, plus high-volume telemetry — so review teams can find, inspect, and
plot what happened during a test. This guide is the task-oriented path through
the product. Like the rest of these docs it is a **contract**: every feature
described here is implemented and verified (see the
[docs policy](../docs-policy.md)), and UI labels are quoted exactly as the
interface renders them.

The [README roadmap](https://github.com/invalidopc0de/redata#roadmap) frames
re:Data around the three phases of data review; the guide maps to them:

1. **Exploratory review** — plot a run's channels, see what the system did,
   distill findings into review documents with links to plots. Covered by
   [Exploring & plotting](exploring-and-plotting.md).
2. **Automated review** — checks become routine and data moves through code:
   the Python client drives ingest and queries from analysis pipelines.
   Covered by [The Python client](python-client.md); the automation surfaces
   themselves (webhooks, turnkey analysis jobs) are roadmap.
3. **Long-term trends** — query across runs for variance and trends. The
   series API and the client carry the primitives; tooling rides on the
   client.

## In this guide

| Page | Covers |
| ---- | ------ |
| [Getting started](getting-started.md) | bring up the stack, create a run, upload telemetry, plot it — end to end |
| [Managing runs](managing-runs.md) | the run list, properties, systems; rename and delete |
| [Ingesting timeseries](ingesting-timeseries.md) | the three upload paths, job states, streams and qualified channel names |
| [Exploring & plotting](exploring-and-plotting.md) | run scoping, the channel tree, plotting, zoom, snapshots |
| [The Python client](python-client.md) | live push, file/DataFrame upload, querying from analysis code |

## Conventions

- **Reference material lives elsewhere.** The [GraphQL API](../api/index.md)
  docs carry every query and mutation with runnable examples;
  [Architecture](../architecture.md) explains how the pieces fit;
  [Development](../development.md) covers local dev mode. This guide links
  rather than repeats.
- **Status is stated, not assumed.** Where a surface has a known residual or
  an honest limitation, the guide says so at the point of use.
