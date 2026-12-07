# Stream Hierarchy & Additive Channel Evolution — Preliminary Design Review

Date: 2026-12-07
Participants: Mark Saunders (user), OpenCode agent
Design reviewed: design.md @ 7028b58

## Requirements baseline presented

- Story: US-stream.hierarchy (`docs/user-stories.md`)
- Requirements: REQ-stream.model (scheduled by this slice),
  REQ-stream.time-domains (compat constraint only), REQ-ts.message-dedup
  (built upon), REQ-ts.table-per-run (interacts) (`docs/requirements.md`)
- Changes requested during this review: four refinements from Mark, all
  applied to design.md (and the US-stream.hierarchy acceptance criteria)
  before the verdict — see Questions and feedback. The requirements/story
  baseline is otherwise unchanged.

## Presented

- Approach and key tradeoffs: one run, many disjoint logical streams; a
  stream is a first-class per-run entity whose `label` *is* the dedup
  `stream_id`; additive channel evolution (generalizing D16's ALTER
  mechanism); the fully qualified channel name as the unique identity.
  Detail in design.md (D1–D10).
- Dataflow diagram: design.md → "Data flow"
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: `docs/test-plan.md` (Go unit; store integration; client
  integration = the vehicle-shape acceptance; frontend e2e; the reshaped
  one-run-50-streams benchmark as the release-time scale check)
- Risks, spikes, and learnings: design.md → "Spikes and unknowns" (the one
  genuine unknown — a single run table widened to ~1000 columns — is the
  half-1 acceptance spike, the reshaped benchmark)

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | The fully qualified channel name (stream + channel) is unique — e.g. `fc1.gps1.altitude`, where `fc1.gps1` is the stream and `altitude` the channel. | Adopted (D3): the qualified name is the identity; `UNIQUE (run_id, qualified_name)` replaces `UNIQUE (run_id, name)` (migration 00006); the Iceberg column is the sanitized qualified name. |
| 2 | Support nested channels (delineated by '.') so channels within a stream — and stream names themselves — can be grouped; the system should be generic (device is often the top level, but not assumed). | Adopted (D1/D3): stream labels and channel names are both generic dotted paths of arbitrary depth; the server treats segments as opaque and never hardcodes a semantic level. |
| 3 | (Open question raised) How deep does the tree go — stream label as one node, or split its dots too? | Mark: "expand the full qualified path." Adopted (D7): the tree is a prefix trie over qualified names with the declared stream boundary marked. |
| 4 | Use icons (instead of the bullets) to indicate streams vs runs, etc. | Adopted (D7): per-kind Phosphor icons (run / stream / group / channel); the stream boundary carries the accent-colored icon. |

## Outcome

Pass

No open actions — every refinement was folded into design.md before the
verdict. Implementation proceeds as designed (D10: one slice, server-first
halves; half 1 = migration `00006`, additive evolution, stream model,
GraphQL, verified live with the reshaped benchmark).
