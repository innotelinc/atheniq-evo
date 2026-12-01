# The Coolify image for atheniq.institute and registrar.atheniq.institute.
#
# Coolify builds this from the repository root rather than from
# ./apps/institution, because the first stage has to run the bootstrap the deploy
# depends on: fetch the four upstreams at the commits in upstream.lock.json,
# apply the integration patches, and run the suite. Coolify never runs `npm test`
# on its own, so without this stage a stale pin or a patch that no longer applies
# still reaches production as a running container.
#
# The `runtime` stage is the deployed image and mirrors apps/institution/Dockerfile,
# which the dev Compose file and CI build with the ./apps/institution context.
# Keep the two in step.

FROM node:22-alpine AS verify

# bootstrap.sh is bash and clones with git; the alpine base ships neither.
RUN apk add --no-cache git bash

WORKDIR /src

# The suites import `node:` builtins and relative paths only, so there is nothing
# to install first: `npm test` reads these files as they are.
COPY package.json package-lock.json upstream.lock.json tsconfig.base.json ./
COPY scripts ./scripts
COPY patches ./patches
COPY apps ./apps
COPY packages ./packages

# Either step exiting non-zero fails the build, and a failed build is no image:
# the stale pin or broken patch never becomes a container.
RUN bash scripts/bootstrap.sh
RUN npm test

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080

# Docker builds only the stages the final image depends on, so this copy is what
# keeps `verify` in the build at all — without it the gate is skipped and the
# image builds green no matter what the pins say. It also leaves the deployed
# image able to name the pins its suite ran against.
COPY --from=verify /src/upstream.lock.json ./build/upstream.lock.json

COPY apps/institution/package.json ./
COPY apps/institution/src ./src
COPY apps/institution/public ./public

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/main.ts"]
