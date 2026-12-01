# The institution image: one file, two stages, built from the repository root.
#
# `verify` is the gate the deploy depends on. It fetches the four upstreams at
# the commits in upstream.lock.json, applies the integration patches, and runs
# the suite. Coolify never runs `npm test` on its own, so without this stage a
# stale pin, a patch that no longer applies at the pin, or a failing test still
# reaches production as a running container. Either step exiting non-zero fails
# the build, and a failed build is no image.
#
# It also leaves a stamp (`build/build-info.json`) of what it verified: the pins
# it cloned, the suite counts, and a digest of the sources. The runtime stage
# copies that stamp and `/health` serves it, so a deployment can be checked from
# outside — a stamp with counts in it is proof this stage ran in the image that
# is answering, and an unchanged stamp after a deploy is proof it did not build.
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
FROM node:22-alpine AS verify

# bootstrap.sh is bash and clones with git; the alpine base ships neither.
RUN apk add --no-cache git bash

# The suite's output is kept as well as printed, so the stamp can quote its
# counts. pipefail makes a failing `npm test` fail the build even through tee —
# without it tee's exit status would be the one that counts.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

WORKDIR /src
RUN mkdir -p /src/build

# The suites import `node:` builtins and relative paths only, so there is nothing
# to install first: `npm test` reads these files as they are.
COPY package.json package-lock.json upstream.lock.json tsconfig.base.json ./
COPY scripts ./scripts
COPY patches ./patches
COPY apps ./apps
COPY packages ./packages

RUN bash scripts/bootstrap.sh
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
