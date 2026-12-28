#!/bin/sh
# Publishes the documentation at https://hostedbyme.app/docs from a clean checkout of main.
# The site is the gh-pages branch of eric-edouard/hostedbyme; only its docs/ folder is replaced.
set -eu
cd "$(dirname "$0")"
git fetch -q origin main
[ -z "$(git status --porcelain)" ] || { echo "Commit or remove your changes first."; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Check out origin/main first."; exit 1; }
bun install --frozen-lockfile --ignore-scripts
bun scripts/generate-reference.ts --check
bun run build
# Nothing personal goes online: the same scan as the repository's own guard, over the built pages.
(cd .. && LIFE_OWNER_DATA_DIR="${LIFE_OWNER_DATA_DIR:-$HOME/Life}" bun -e 'import { scanDirectory } from "./scripts/gates/scrub-check.ts"; const { clean, findings } = await scanDirectory("docs-site/dist"); if (!clean) { console.error(findings); process.exit(1); }')
site=$(mktemp -d)
trap 'rm -rf "$site"' EXIT
git clone -q --depth 1 --branch gh-pages https://github.com/eric-edouard/hostedbyme.git "$site"
rm -rf "$site/docs"
cp -R dist "$site/docs"
git -C "$site" add docs
git -C "$site" diff --cached --quiet && { echo "Already up to date."; exit 0; }
git -C "$site" commit -qm "Publish the documentation from life@$(git rev-parse --short HEAD)"
git -C "$site" push -q origin gh-pages
echo "Published. GitHub Pages shows it in about a minute."
