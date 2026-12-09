# syntax=docker/dockerfile:1
# The web relay, `hostedbyme` on Fly (relay.ts). Built from the repo root, which the root `.dockerignore` narrows to
# what it reads: `fly deploy -a hostedbyme --remote-only --config apps/web-relay/fly.toml .`
# Reproducible: the base image by digest, and the two packages from `image/bun.lock` (frozen), whose versions
# `image.test.ts` keeps equal to the workspace's.

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS build
WORKDIR /src
COPY . /src
# Its sources alone, outside the workspace, whose `catalog:` versions need the root manifest.
RUN mkdir /build && cp apps/web-relay/*.ts apps/web-relay/image/package.json apps/web-relay/image/bun.lock /build/ \
    && cd /build && bun install --frozen-lockfile --production \
    && bun build relay.ts --target=bun --outdir /app --external @number0/iroh \
    && bun build cli.ts --target=bun --outfile /app/cli.js \
    && cp -r node_modules /app/node_modules

FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895
WORKDIR /app
COPY --from=build /app /app
EXPOSE 80 443
CMD ["bun", "/app/relay.js"]
