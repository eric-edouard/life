# syntax=docker/dockerfile:1
# The web relay, `hostedbyme` on Fly (relay.ts). Built from this folder alone (`.dockerignore` leaves out the tests),
# from the repo root: `fly deploy apps/web-relay -a hostedbyme --remote-only --image-label $(git rev-parse HEAD)`
# Reproducible: the base image by digest, and the two packages from `image/bun.lock` (frozen), whose versions
# `image.test.ts` keeps equal to the workspace's.

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS build
WORKDIR /build
# Its sources alone, outside the workspace, whose `catalog:` versions need the root manifest.
COPY *.ts image/package.json image/bun.lock ./
RUN bun install --frozen-lockfile --production \
    && bun build relay.ts --target=bun --outdir /app --external @number0/iroh \
    && bun build cli.ts --target=bun --outfile /app/cli.js \
    && cp -r node_modules /app/node_modules

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
WORKDIR /app
COPY --from=build /app /app
EXPOSE 80 443 8080
CMD ["bun", "/app/relay.js"]
