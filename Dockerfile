# syntax=docker/dockerfile:1

FROM oven/bun:1 AS frontend-build
WORKDIR /app

COPY redata-frontend/package.json redata-frontend/bun.lock ./

RUN bun install --frozen-lockfile

COPY redata-frontend ./

RUN bun run build

# The docs site (Docusaurus) ships inside the image and is served
# same-origin at /docs (REDATA_DOCS_DIR). yarn 1 lockfile: corepack
# provides the matching yarn.
FROM node:22-bookworm AS docs-build
WORKDIR /site

COPY docs/site/package.json docs/site/yarn.lock ./

RUN corepack enable && yarn install --frozen-lockfile

# `yarn build` runs sync-schema first (prebuild), which reads the server
# schema as its single source of truth — ship it at the path the script
# resolves relative to the site.
COPY redata-server/graph/schemas/schema.graphqls /redata-server/graph/schemas/schema.graphqls
COPY docs/site ./

RUN yarn build

FROM golang:1.27-bookworm AS server-build
WORKDIR /src

COPY redata-server ./

# vendor/ is committed, so the build is fully offline and reproducible
RUN CGO_ENABLED=0 go build -mod=vendor -o /redata-server ./cmd

FROM debian:bookworm-slim
LABEL authors="Mark Saunders"

RUN useradd --system --uid 10001 redata

WORKDIR /app

COPY --from=server-build /redata-server /app/redata-server
COPY --from=frontend-build /app/dist /www/static
COPY --from=docs-build /site/build /www/docs

ENV PORT=8080
# Where this image bakes the frontend build (frontend-build stage above).
ENV REDATA_STATIC_DIR=/www/static
# Where this image bakes the docs site build (docs-build stage above);
# the server serves it same-origin at /docs.
ENV REDATA_DOCS_DIR=/www/docs

USER redata

EXPOSE 8080

ENTRYPOINT ["/app/redata-server"]
