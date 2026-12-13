# AGENTS

## Design language

Canonical design kit: ~/Projects/marktronics-design (DESIGN.md is the
manual; the repo is private).

- `web/src/components/ui/`, `web/src/components/shell/`,
  `web/src/lib/utils.ts`, `web/components.json`,
  and the design-sync region of `web/src/index.css` are
  kit-managed: never hand-edit them, never add files there, and never run
  `shadcn add` in this repo for them.
- Run `bun /Users/mark/Projects/marktronics-design/sync.ts check --app redata`
  before merging; `... sync` adopts kit updates. A needed new primitive,
  token, or shell change is a kit change first.
- Gates before merge (in `web/`): `bun run build && bun run lint
  && bun run test:unit && bun run test:e2e` (e2e needs the live stack).

Repo layout, ports, Makefile interface, README shape, and license are
standardized by ~/Projects/marktronics-design/REPO.md.
