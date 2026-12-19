# syntax=docker/dockerfile:1
# The push relay, `life-push` on Fly (relay.ts), which holds the app's APNs key, so a user's own server never does
# (SECURITY.md, "What leaves the Mac"). Built from this folder alone (`.dockerignore` leaves out the tests), from the
# repo root: `fly deploy apps/push-relay -a life-push --remote-only --image-label $(git rev-parse HEAD)`
# Reproducible: the base image by digest, and zod from `image/bun.lock` (frozen), whose version `image.test.ts` keeps
# equal to the workspace's.

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /build
# Its sources alone, outside the workspace, whose `catalog:` versions need the root manifest. A wider import fails here,
# not on Fly: the folder imports nothing outside itself (`scripts/gates/imports.test.ts`).
COPY *.ts image/package.json image/bun.lock ./
RUN bun install --frozen-lockfile --production \
    && bun build relay.ts --target=bun --outfile /app/relay.js

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
COPY --from=build /app/relay.js /app/relay.js
EXPOSE 8080
CMD ["bun", "/app/relay.js"]
