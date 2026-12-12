#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -d .understand-anything ]; then
  echo "This checkout uses legacy graph storage. Use /understand-dashboard directly." >&2
  exit 1
fi
if [ "${1:-}" = --guide ]; then
  bun scripts/gen/product-map.mjs
  exec open .ua/product-map.html
fi
if [ ! -f .ua/meta.json ] || [ ! -f .ua/knowledge-graph.json ]; then
  echo 'Generate a native map first. See openspec/README.md under Explore locally.' >&2
  exit 1
fi
exec npx --yes https://github.com/Egonex-AI/Understand-Anything/releases/download/v2.9.8/understand-anything-viewer.tgz "$PWD" "$@"
