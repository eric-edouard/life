#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -d .understand-anything ]; then
  echo "The viewer would open a different graph. Use a checkout without .understand-anything." >&2
  exit 1
fi
if [ ! -f "$HOME/.understand-anything-plugin/packages/core/dist/index.js" ]; then
  echo "Set up the Understand Anything parser first. See openspec/README.md." >&2
  exit 1
fi
case "${1:-}" in
  --guide) bun scripts/gen/product-map.mjs; exec open .ua/product-map.html ;;
  --full) bun scripts/gen/product-map.mjs --full; shift ;;
  *) bun scripts/gen/product-map.mjs ;;
esac
exec npx --yes https://github.com/Egonex-AI/Understand-Anything/releases/download/v2.9.8/understand-anything-viewer.tgz "$PWD" "$@"
