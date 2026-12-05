# syntax=docker/dockerfile:1

FROM node:26-bookworm AS frontend-build
WORKDIR /app

# Recent node images no longer ship yarn; install the classic 1.x line
# that matches local development.
RUN npm install -g yarn@1.22.22

COPY redata-frontend/package.json redata-frontend/yarn.lock ./

RUN yarn install --frozen-lockfile

COPY redata-frontend ./

RUN yarn run build

FROM golang:1.26-bookworm AS server-build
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
# Where this image bakes the frontend build (frontend-build stage above).
ENV REDATA_STATIC_DIR=/www/static

USER redata

EXPOSE 8080

ENTRYPOINT ["/app/redata-server"]
