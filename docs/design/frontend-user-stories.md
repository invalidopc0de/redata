# reData Web UI — User Stories & Flow

Status: In Review (approval rides the CDR gate for the runs-and-properties slice)
Date: 2026-12-05

## Context (from requirements gathering)

- **Users / personas:** reData operators — hardware test engineers and review
  teams. First-party, daily power users of a self-hosted service; they know
  the domain (runs, systems, test metadata) and want low-friction recording
  and review of run data.
- **Target device & platform:** desktop web (self-hosted, internal network).
  Tablets tolerated; no mobile-specific layout work — pages wrap and tables
  scroll rather than reflow.
- **Input modality:** mouse + keyboard (explicit requirement: "keyboard
  optimized"). Keyboard parity is a hard constraint: every action reachable
  and operable without a mouse, visible focus everywhere, Enter/Esc work in
  dialogs and forms.
- **Accessibility target:** WCAG 2.2 AA (automated axe scans in the e2e
  suite; manual keyboard checks in the journey test).
- **Constraints:**
  - Clean, information-dense UI (explicit requirement) — compact tables,
    metadata on one line, no decorative space.
  - Blueprint.js 6 as the component system (explicit choice, replaces
    Mantine): dense by design, keyboard-first, framework dialogs/tables/
    forms used for their intended purpose.
  - Evergreen browsers (current Chrome/Edge/Firefox/Safari). No offline
    support, no i18n, no auth (deferred slice decision), trusted network.
  - Single-origin deployment: the Go server serves UI + API (no CORS).

## Flow map

```
                    ┌────────────────────────────────────────────────────────────┐
                    │ Navbar (every screen): reData→/  ·  Runs→/  ·  Search→/search │
                    └────────────────────────────────────────────────────────────┘

 [entry /] ──▶ HOME (runs table: name · system · created, newest first)
                states: loading=Spinner · error=Callout(role=alert) ·
                        empty=NonIdealState+"New Run" · success=table
                │
                ├─[New Run]──▶ dialog "New Run"
                │               name (required, focus first) · system (optional select,
                │               helper: "Immutable after creation.")
                │               submit empty → native validation focuses field (draft kept)
                │               success → dialog closes, list refetches, new row appears
                │               server error → Callout INSIDE dialog, draft preserved
                │               Cancel / Esc → close, draft kept in state
                │
                └─[run name link]──▶ RUN INFO  /run/:id
                                     states: loading=Spinner ·
                                     unknown/deleted id → NonIdealState "Run not found"
                                     + [All runs] · success=dense header+meta+props
                                     empty properties → dim hint line
                │
                ├─[Rename]──▶ dialog (prefilled, required) → save → H1 updates
                │               error → Callout inside dialog
                ├─[Delete run]──▶ alertdialog "Delete run"
                │               focus starts on Cancel (safe action); Delete is
                │               danger-styled; text warns about cascade + irreversibility
                │               confirm → run deleted, back to Home · Cancel/Esc → stay
                ├─[Set property]──▶ inline form (visible labels, name required)
                │               upsert: existing name updates value in place
                │               error → page Callout (form is inline, never behind overlay)
                ├─[Edit property]──▶ dialog (value only) → row updates
                └─[Delete property]──▶ direct row action (aria-labeled, no confirm —
                                       cheap to re-add, values visible before deleting)

 [/search] ──▶ SEARCH
                states: loading · error=Callout · no matches=NonIdealState ·
                        success=filtered table + "N of M runs" count line
                filter input: type=search (Esc clears natively), live client-side
                substring match (server-side search is a later roadmap item)
```

No dead ends: every screen has navbar navigation + (RunInfo) an explicit back
link; browser Back works on every screen (real routes).

## Stories

### US-1: See recent runs at a glance

As a test engineer, I want the home page to list recent runs so that I can
jump to the campaign I'm reviewing without remembering URLs.

- **Screen(s):** Home (`/`).
- **Acceptance criteria:**
  - Given runs exist, when Home loads, then a table shows name, system (or
    "—"), and created time, newest first, each name linking to `/run/:id`.
  - Given no runs exist, then an empty state offers a "New Run" action.
  - Given the API fails, then an alert-role error callout is shown (no blank
    page, no silent failure).
  - The table region is keyboard-scrollable (`role="region"`, `tabIndex=0`)
    and labeled.
- **States:** empty / loading (spinner) / error (callout) / success (table).
- **Entry/exit:** app entry; exits via row links, New Run dialog, navbar.

### US-2: Register a new run

As a test engineer, I want to create a run (optionally attached to a system)
so that its data has a home.

- **Screen(s):** Home → "New Run" dialog.
- **Acceptance criteria:**
  - Given the dialog is open, when I submit a non-empty name, then it closes,
    the list refetches, and the run appears.
  - Given an empty name, when I submit, then native validation blocks the
    submit, shows its bubble, and focuses the field — the draft is preserved.
  - Given a server error, then a callout renders inside the dialog and the
    draft (name/system) is preserved.
  - Keyboard: focus starts on the name field; Enter submits; Esc/Cancel
    closes without creating; the system select shows the helper "Immutable
    after creation." (feedforward for the immutability constraint).
- **States:** loading (button spinner) / error (in-dialog callout) /
  success (close + refresh).
- **Entry/exit:** Home button; exits to updated Home list.

### US-3: Inspect a run and its properties

As a test engineer, I want one dense view of a run's metadata and its
key/value properties so that I can review what was recorded for a test.

- **Screen(s):** Run Info (`/run/:id`, deep-linkable).
- **Acceptance criteria:**
  - Given a valid id, when the page loads, then it shows the run name (H1),
    system (or "No system"), created/updated timestamps, and the properties
    table ordered by name.
  - Given an unknown or deleted id, then a "Run not found" state with an
    "All runs" action is shown (not a blank/error page).
  - Given zero properties, then a dim hint line ("No properties yet.") is
    shown above the Set-property form.
  - The page is reachable by direct URL / hard refresh (SPA fallback) and
    Back returns to the previous screen.
- **States:** loading / not-found / error (callout) / success / empty-props.
- **Entry/exit:** Home links, Search results, deep links; exits via navbar,
  back link, or run mutations.

### US-4: Record and maintain run properties

As a test engineer, I want to set, correct, and remove run key/value
properties so that run metadata stays accurate.

- **Screen(s):** Run Info — inline Set-property form; Edit-property dialog;
  per-row delete action.
- **Acceptance criteria:**
  - Given a new name, when I submit the form, then a property row appears.
  - Given an existing name, when I submit again, then its value updates
    in place (single row; upsert — the form states this behavior in plain
    language: "Setting an existing name updates its value.").
  - Given the name field is empty, when I submit, then native validation
    blocks and focuses it.
  - Given Edit on a row, then a dialog opens with the current value; saving
    updates only the value; the dialog title names the property.
  - Given Delete on a row, then the row is removed immediately (cheap,
    visible data; no confirm forcing function needed — contrast with run
    deletion).
  - Errors never lose entered input; callouts announce via `role="alert"`.
- **States:** loading (button spinners) / error (callout) / success (table
  refresh).
- **Entry/exit:** Run Info; exits stay on Run Info (refetched in place).

### US-5: Rename and delete runs

As a test engineer, I want to correct a run's name and delete mistakes
behind a confirmation so that destructive actions are intentional.

- **Screen(s):** Run Info — Rename dialog; Delete-run alertdialog.
- **Acceptance criteria:**
  - Given Rename, then a dialog opens with the current name prefilled and
    focused; saving updates the H1 and the list.
  - Given Delete run, then an alertdialog opens whose first-focused control
    is Cancel (the safe action); the Delete button is danger-styled; the body
    states the cascade ("and all of its properties") and irreversibility.
  - Given confirm, then the run is gone and navigation returns to Home; the
    run no longer appears in lists.
  - Given Cancel/Esc, then nothing changes.
  - Given a server error in either dialog, then the error callout renders
    inside that dialog (never hidden behind the overlay) and the dialog
    stays open.
- **States:** loading / in-dialog error / success.
- **Entry/exit:** Run Info actions; delete exits to Home; rename stays.

### US-6: Find runs by name

As a test engineer, I want to filter runs by name so that I can find a
campaign from a partial name.

- **Screen(s):** Search (`/search`).
- **Acceptance criteria:**
  - Given runs exist, when I type in the filter, then the table narrows to
    case-insensitive name substrings and a count line shows
    "N of M runs" (noting the 500-run server cap when hit).
  - Given no matches, then a "No matching runs" empty state is shown.
  - The filter is a `type="search"` input (Esc clears natively) with an
    accessible name; results are real links to Run Info.
  - Initial `?q=` URL parameter seeds the filter.
- **States:** loading / error / empty / success.
- **Entry/exit:** navbar; exits via result links.

## Verification mapping

Every acceptance criterion maps to the Playwright suite in
`redata-frontend/e2e/` (journey test drives US-1…US-5 through the UI with
accessible queries; search + not-found tests drive US-6/US-3 error path;
axe scans cover the WCAG target; console-error watchers cover silent
failures). Run with `yarn test:e2e` against a running instance (see
`docs/docs/development.md`).

## Process note

These stories codify the PDR-approved FR-7 behavior plus the two explicit
UI requirements added at CDR time (Blueprint.js, keyboard-optimized dense
UI). Per the ui-design skill's integration clause, approval is carried by
the CDR gate rather than a separate review. The implementation port ran
concurrent with the skill's introduction; if any story needs changing, the
e2e suite is the contract that gets revised first.
