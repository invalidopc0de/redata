# syntax=docker/dockerfile:1

FROM node:23 AS frontend-build
WORKDIR /app

COPY redata-frontend/package.json redata-frontend/yarn.lock ./

RUN yarn install --frozen-lockfile

COPY redata-frontend ./

RUN yarn run build

FROM golang:1.23-bookworm AS server-build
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

ENV PORT=8080

USER redata

EXPOSE 8080

ENTRYPOINT ["/app/redata-server"]
