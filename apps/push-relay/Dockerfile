# syntax=docker/dockerfile:1
# The push relay, `life-push` on Fly (relay.ts), which holds the app's APNs key, so a user's own server never does
# (SECURITY.md, "What leaves the Mac"). Built from the repo root, which the root `.dockerignore` narrows to what it
# reads: `fly deploy -a life-push --remote-only --config apps/push-relay/fly.toml .`
# Reproducible: the base image by digest, and zod from `image/bun.lock` (frozen), whose version `image.test.ts` keeps
# equal to the workspace's.

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS build
WORKDIR /src
COPY . /src
# Its sources alone, outside the workspace, whose `catalog:` versions need the root manifest. A wider import fails here,
# not on Fly: the folder imports nothing outside itself (`scripts/gates/imports.test.ts`).
RUN mkdir /build && cp apps/push-relay/*.ts apps/push-relay/image/package.json apps/push-relay/image/bun.lock /build/ \
    && cd /build && bun install --frozen-lockfile --production \
    && bun build relay.ts --target=bun --outfile /app/relay.js

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
COPY --from=build /app/relay.js /app/relay.js
EXPOSE 8080
CMD ["bun", "/app/relay.js"]
