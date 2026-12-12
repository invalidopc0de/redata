# AGENTS

## Design language

Canonical design kit: ~/Projects/marktronics-design (DESIGN.md is the
manual; the repo is private).

- `redata-frontend/src/components/ui/`, `redata-frontend/src/components/shell/`,
  `redata-frontend/src/lib/utils.ts`, `redata-frontend/components.json`,
  and the design-sync region of `redata-frontend/src/index.css` are
  kit-managed: never hand-edit them, never add files there, and never run
  `shadcn add` in this repo for them.
- Run `bun /Users/mark/Projects/marktronics-design/sync.ts check --app redata`
  before merging; `... sync` adopts kit updates. A needed new primitive,
  token, or shell change is a kit change first.
- Gates before merge (in `redata-frontend/`): `bun run build && bun run lint
  && bun run test:unit && bun run test:e2e` (e2e needs the live stack).

Repo layout, ports, Makefile interface, README shape, and license are
standardized by ~/Projects/marktronics-design/REPO.md.
