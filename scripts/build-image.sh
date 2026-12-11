#!/bin/sh
# Build the redata image stamped with the current git state
# (REQ-ops.version): the Dockerfile passes these through as linker flags,
# and GET /api/v1/version reports them. A bare `docker compose build`
# leaves the stamps empty — the server then falls back to its buildinfo
# defaults, since the image carries no git metadata to look up.
#
# The dirty flag counts tracked changes only (--untracked-files=no):
# untracked scratch files do not make the build irreproducible from its
# commit.
set -eu
cd "$(dirname "$0")/.."

export REDATA_VERSION="${REDATA_VERSION:-dev}"
export REDATA_GIT_COMMIT="$(git rev-parse HEAD)"
export REDATA_GIT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
export REDATA_BUILT_AT="$(date -u +%Y-%dT%H:%M:%SZ)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    export REDATA_DIRTY=true
else
    export REDATA_DIRTY=false
fi

docker compose build redata
docker compose up -d --force-recreate redata

# Wait for the server to answer: the wall's anonymous 401 on the version
# endpoint proves it is up and gated.
i=0
while [ "$i" -lt 60 ]; do
    code="$(curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/api/v1/version || true)"
    if [ "$code" = "401" ]; then
        echo "redata ready (anonymous /api/v1/version -> 401)"
        exit 0
    fi
    i=$((i + 1))
    sleep 2
done
echo "redata did not become ready; check: docker compose logs redata" >&2
exit 1
