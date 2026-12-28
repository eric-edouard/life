#!/bin/sh
# Publishes the documentation of main at https://hostedbyme.app/docs, from any checkout on the owner's computer.
# It builds a fresh copy of main, so no local file can reach the site. The site is the gh-pages branch of
# eric-edouard/hostedbyme; only its docs/ folder is replaced.
set -eu
owner_data=${LIFE_OWNER_DATA_DIR:-$HOME/Life}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q --depth 1 --branch main https://github.com/eric-edouard/life.git "$work/life"
cd "$work/life"
bun install --frozen-lockfile --ignore-scripts
cd docs-site
bun install --frozen-lockfile --ignore-scripts
env -u DOCS_BASE -u SITE bun run build
env -u NODE_ENV LIFE_OWNER_DATA_DIR="$owner_data" bun scripts/scan-site.ts dist "$owner_data"
git clone -q --depth 1 --branch gh-pages https://github.com/eric-edouard/hostedbyme.git "$work/site"
rm -rf "$work/site/docs"
cp -R dist "$work/site/docs"
git -C "$work/site" add docs
git -C "$work/site" diff --cached --quiet && { echo "Already up to date."; exit 0; }
git -C "$work/site" commit -qm "Publish the documentation from life@$(git rev-parse --short HEAD)"
git -C "$work/site" push -q origin gh-pages
echo "Published. GitHub Pages shows it in about a minute."
