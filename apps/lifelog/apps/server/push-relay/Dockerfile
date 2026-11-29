# syntax=docker/dockerfile:1
# The push relay, `life-push` on Fly: lifelog's `push-relay.ts`, which holds the app's APNs key, so a user's own server
# never does (SECURITY.md, "What leaves the Mac"). Built from the repo root, which is where Life's modules are:
# `fly deploy -a life-push --remote-only --config apps/lifelog/apps/server/push-relay/fly.toml .`

FROM oven/bun:1 AS build
WORKDIR /src

# The build context whole, which the root `.dockerignore` allowlist already narrows to what the entry point reads and
# nothing else: its two modules, the two of Life's core they import (the clock, and the push schema, whose only
# dependency is zod), and the app's project.yml, where the topic comes from.
COPY . /src

# `@life/server/src/core/*` as the code names it, and the one package installed: zod, at the version `bun.lock` resolved
# for the catalog's range.
RUN mkdir -p node_modules/@life \
    && ln -s /src/apps/server node_modules/@life/server \
    && bun add zod@4.6.7

# A wider import than these fails here, not on Fly: the bundle holds no archive code.
RUN bun build apps/lifelog/apps/server/src/push-relay.ts --target=bun --outfile /app/push-relay.js

FROM oven/bun:1
COPY --from=build /app/push-relay.js /app/push-relay.js
EXPOSE 8080
CMD ["bun", "/app/push-relay.js"]
