# syntax=docker/dockerfile:1
# The web relay, `hostedbyme` on Fly (relay.ts). Built from the repo root, which the root `.dockerignore` narrows to
# what it reads: `fly deploy -a hostedbyme --remote-only --config apps/web-relay/fly.toml .`

FROM oven/bun:1 AS build
WORKDIR /src
COPY . /src
# Its sources alone, outside the workspace (whose `catalog:` versions need the root manifest), with the two packages
# installed at the versions `bun.lock` resolved.
RUN mkdir /build && cp apps/web-relay/*.ts /build/ && cd /build \
    && echo '{"type":"module"}' > package.json \
    && bun add @number0/iroh@1.2.0 zod@4.6.7 \
    && bun build relay.ts --target=bun --outdir /app --external @number0/iroh \
    && bun build cli.ts --target=bun --outfile /app/cli.js \
    && cp -r node_modules /app/node_modules

FROM oven/bun:1
WORKDIR /app
COPY --from=build /app /app
EXPOSE 80 443
CMD ["bun", "/app/relay.js"]
