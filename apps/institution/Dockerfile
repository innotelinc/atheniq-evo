# The institution image: one file, three stages, built from the repository root.
#
# `upstreams` is the four pinned repositories and nothing else: the only inputs
# are upstream.lock.json and the script that reads it, so a change to the app,
# the patches or the suite reuses these clones instead of fetching Open edX
# again. It is the slow half of the gate (measured below), which is why it is a
# stage of its own rather than a step inside `verify`.
#
# `verify` is the gate the deploy depends on. It takes those clones, re-checks
# every one of them against the lock file, applies the integration patches, and
# runs the suite. The re-check includes the network: a clone that is not at its
# pin is fetched, and a clone that *is* at its pin still asks the remote for that
# commit, so a force-push that deleted the pin fails the build instead of being
# hidden by the cached copy. Coolify never runs
# `npm test` on its own, so without this stage a stale pin, a patch that no
# longer applies at the pin, or a failing test still reaches production as a
# running container. Either step exiting non-zero fails the build, and a failed
# build is no image.
#
# It also leaves a stamp (`build/build-info.json`) of what it verified: the pins
# it tested against, the suite counts, and a digest of the sources. The runtime
# stage copies that stamp and `/health` serves it, so a deployment can be checked
# from outside — a stamp with counts in it is proof this stage ran in the image
# that is answering, and an unchanged stamp after a deploy is proof it did not
# build. A production container refuses to start without one.
#
# `runtime` is the deployed image. It depends on `verify` — the COPY --from
# below — which is also what keeps the gate in the build at all: BuildKit only
# builds the stages the final image depends on, so without that copy the gate is
# silently skipped and the image builds green whatever the pins say.
#
# Every consumer builds from the repository root, because `verify` needs the
# scripts, patches and lock file, not just the app:
#   docker build -f apps/institution/Dockerfile .
#   docker compose build institution      # docker-compose.yml, -f *.coolify.yml
FROM node:22-alpine AS upstreams

# Nothing here may depend on a build-time variable. The Coolify panel rewrites
# this Dockerfile with an `ARG <NAME>` line after every FROM for each build-time
# variable when its Build arguments setting is "Inject build args automatically",
# and a declared ARG is part of BuildKit's cache key even when no instruction
# reads it — so one value that moved between deploys re-ran this stage, and with
# it all four clones. The resource is set to "Managed manually in Dockerfile" and
# this file declares no ARG; the --build-arg flags the panel still passes are
# inert without a declaration to receive them.
#
# bootstrap.sh is bash and clones with git; the alpine base ships neither.
RUN apk add --no-cache git bash

WORKDIR /src

# Only what `bootstrap.sh --fetch` reads. Nothing under apps/, patches/ or
# packages/ belongs here: adding any of it would re-clone on every code change.
COPY upstream.lock.json ./
COPY scripts/bootstrap.sh ./scripts/bootstrap.sh

# The report stays in this stage's layer, so its mtime is when these clones were
# last made — the stamp reads it to say how old the tree in the image is, and a
# deploy can tell a reused clone layer from a fresh fetch without a build log.
RUN BOOTSTRAP_REPORT=/src/build/upstreams.json bash scripts/bootstrap.sh --fetch

FROM node:22-alpine AS verify

RUN apk add --no-cache git bash

# The suite's output is kept as well as printed, so the stamp can quote its
# counts. pipefail makes a failing `npm test` fail the build even through tee —
# without it tee's exit status would be the one that counts.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

WORKDIR /src
RUN mkdir -p /src/build

# The clones, already checked out at their pins. bootstrap.sh still runs below
# and prints `already at <commit>` for each one, so the gate below is the same
# check it always was — it just does not have to fetch to perform it.
COPY --from=upstreams /src/upstream ./upstream
COPY --from=upstreams /src/build/upstreams.json ./build/upstreams.json

# The suites import `node:` builtins and relative paths only, so there is nothing
# to install first: `npm test` reads these files as they are.
COPY package.json package-lock.json upstream.lock.json tsconfig.base.json ./
COPY scripts ./scripts
COPY patches ./patches
COPY apps ./apps
COPY packages ./packages

# BOOTSTRAP_REPORT records which upstreams were cloned, reused or moved, so the
# stamp can say whether a build reused the cache — visible on /health.
RUN BOOTSTRAP_REPORT=/src/build/bootstrap.json bash scripts/bootstrap.sh
RUN npm test 2>&1 | tee /src/build/test.log
RUN node scripts/build-stamp.mjs --test-log /src/build/test.log --out /src/build/build-info.json

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080

# The pins the suite ran against, and the record that it ran at all.
COPY --from=verify /src/upstream.lock.json ./build/upstream.lock.json
COPY --from=verify /src/build/build-info.json ./build/build-info.json

COPY apps/institution/package.json ./
COPY apps/institution/src ./src
COPY apps/institution/public ./public

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/main.ts"]
