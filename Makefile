# reData build interface.
#
# The target set and behavior follow the family standard
# (~/Projects/marktronics-design/REPO.md): help is the default goal and
# every target carries a ## description. Docker compose commands pin the
# project name so they address the running stack identically from this
# worktree, the main checkout, or any clone.

.DEFAULT_GOAL := help

COMPOSE    := docker compose -p redata
SERVER_DIR := redata-server
WEB_DIR    := redata-frontend
DOCS_SITE  := docs/site
SERVER_BIN := bin/redata-server
DESIGN_KIT := $(HOME)/Projects/marktronics-design/sync.ts

.PHONY: help build test lint fmt vet run web-install web-dev web-build \
	db-up db-down docker-up docker-down docker-logs e2e \
	docs-install docs-serve docs-build design-check design-sync clean

help: ## List the available targets and their descriptions
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

build: ## Build everything needed to run: the Go server binary and the web dist
	mkdir -p bin
	cd $(SERVER_DIR) && CGO_ENABLED=0 go build -mod=vendor -o ../$(SERVER_BIN) ./cmd
	cd $(WEB_DIR) && bun install --frozen-lockfile && bun run build

test: ## Unit tests (Go server + frontend; no external services needed)
	cd $(SERVER_DIR) && go test ./...
	cd $(WEB_DIR) && bun run test:unit

lint: ## Lint the frontend with eslint
	cd $(WEB_DIR) && bun run lint

fmt: ## Format the code: prettier for the frontend, gofmt for the server
	cd $(WEB_DIR) && bun run format
	cd $(SERVER_DIR) && go fmt ./...

vet: ## Run go vet on the server
	cd $(SERVER_DIR) && go vet ./...

# Run the server on the host against the local stack. Requires postgres
# (make db-up); the timeseries endpoints additionally need trino and
# seaweedfs. `make docker-up` provides those but also runs the server
# container on :8080, colliding with this target — for timeseries without
# the collision run instead:
#   docker compose -p redata up -d postgres trino seaweedfs
# The env mirrors the compose redata service, pointed at localhost. The
# built frontend is served at / and the docs site at /docs when present
# (make docs-build). PORT overrides the listen port (default 8080).
run: build ## Run the server on the host against the local stack (make db-up first)
	REDATA_POSTGRES_HOST=localhost \
	REDATA_POSTGRES_PORT=5432 \
	REDATA_POSTGRES_DATABASE=redata \
	REDATA_POSTGRES_USER=redata \
	REDATA_POSTGRES_PASSWORD=redata \
	REDATA_TRINO_URL=http://localhost:8889 \
	REDATA_S3_ENDPOINT=http://localhost:8333 \
	REDATA_S3_ACCESS_KEY=redata \
	REDATA_S3_SECRET_KEY=redata-dev-secret \
	REDATA_S3_STAGING_BUCKET=redata-timeseries-staging \
	REDATA_STATIC_DIR=$(CURDIR)/$(WEB_DIR)/dist \
	REDATA_DOCS_DIR=$(CURDIR)/$(DOCS_SITE)/build \
		./$(SERVER_BIN)

web-install: ## Install the frontend dependencies
	cd $(WEB_DIR) && bun install

web-dev: ## Run the frontend dev server (vite, proxies to a server on :8080)
	cd $(WEB_DIR) && bun run dev

web-build: ## Build the frontend dist (frozen lockfile)
	cd $(WEB_DIR) && bun install --frozen-lockfile && bun run build

db-up: ## Start the backing database (postgres) only
	$(COMPOSE) up -d postgres

db-down: ## Stop and remove the postgres container (its volume survives)
	$(COMPOSE) down postgres

docker-up: ## Build and start the full local stack (http://localhost:8080)
	$(COMPOSE) up -d --build

docker-down: ## Stop and remove the full local stack
	$(COMPOSE) down

docker-logs: ## Follow the logs of the full local stack
	$(COMPOSE) logs -f

# Run the browser e2e tests (Playwright) against a running stack — start
# one first (make docker-up). REDATA_E2E_BASE_URL overrides the default
# http://localhost:8080.
e2e: ## Browser e2e tests against a running stack (make docker-up first)
	cd $(WEB_DIR) && bun run test:e2e

# The docs site is on a yarn 1 lockfile. The Docker image build supplies a
# matching yarn via corepack (bundled with its Node 22); on the host,
# install yarn 1.x directly (brew install yarn).
docs-install: ## Install the docs site dependencies (yarn 1)
	cd $(DOCS_SITE) && yarn install

docs-serve: ## Serve the docs site locally (DOCS_PORT overrides 3013)
	cd $(DOCS_SITE) && yarn start --port $(or $(DOCS_PORT),3013) --no-open

docs-build: ## Build the docs site
	cd $(DOCS_SITE) && yarn build

design-check: ## Check the frontend against the design kit (marktronics-design)
	bun $(DESIGN_KIT) check --root $(CURDIR)/$(WEB_DIR) --as redata

design-sync: ## Adopt design kit updates into the frontend
	bun $(DESIGN_KIT) sync --root $(CURDIR)/$(WEB_DIR) --as redata

clean: ## Remove build artifacts: server binary, frontend dist, docs build
	rm -rf bin $(WEB_DIR)/dist $(DOCS_SITE)/build
