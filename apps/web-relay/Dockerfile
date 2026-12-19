# syntax=docker/dockerfile:1
# The web relay, `hostedbyme` on Fly (relay.ts). Built from this folder alone (`.dockerignore` leaves out the tests),
# from the repo root: `fly deploy apps/web-relay -a hostedbyme --remote-only --image-label $(git rev-parse HEAD)`
# Reproducible: the base image by digest, and the two packages from `image/bun.lock` (frozen), whose versions
# `image.test.ts` keeps equal to the workspace's.

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /build
# Its sources alone, outside the workspace, whose `catalog:` versions need the root manifest.
COPY *.ts image/package.json image/bun.lock ./
RUN bun install --frozen-lockfile --production \
    && bun build relay.ts --target=bun --outdir /app --external @number0/iroh \
    && bun build cli.ts --target=bun --outfile /app/cli.js \
    && cp -r node_modules /app/node_modules

FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
WORKDIR /app
COPY --from=build /app /app
EXPOSE 80 443 8080
CMD ["bun", "/app/relay.js"]
