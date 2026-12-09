#!/usr/bin/env bash
set -euo pipefail
unset GITHUB_TOKEN GH_TOKEN
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec bun "$ROOT/scripts/close-epic.ts" "$@"
