#!/usr/bin/env bash
set -euo pipefail
unset GITHUB_TOKEN GH_TOKEN
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
exec bun "$ROOT/scripts/doors/close-epic.ts" "$@"
