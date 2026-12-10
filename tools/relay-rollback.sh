#!/bin/sh
# Puts a relay's previous release back, its image and that commit's fly.toml together, so an old image never runs
# behind a newer config: `tools/relay-rollback.sh apps/web-relay` (or apps/push-relay), from the repo root.
# Each deploy labels its image with its commit (tools/release-main.sh `--image-label`). "Now" is the newest release,
# finished or not: after a failed deploy the last good release comes back. It deploys nothing when there is
# no earlier finished release, or that release's image names no commit (see the relay's fly.toml).
set -eu
folder=${1:?usage: tools/relay-rollback.sh apps/<relay>}
app=$(sed -n 's/^app = "\(.*\)"$/\1/p' "$folder/fly.toml")
image=$(fly releases -a "$app" --image --json |
  jq -er '.[0].ImageRef as $now | [.[] | select(.Status == "complete") | .ImageRef] | map(select(. != $now))[0]') || {
  echo "no earlier finished release of $app" >&2
  exit 1
}
sha=${image##*:}
if ! printf %s "$sha" | grep -Eqx '[0-9a-f]{40}'; then
  echo "the previous release of $app ($image) names no commit: restore it by hand, see $folder/fly.toml" >&2
  exit 1
fi
config=$(mktemp)
git show "$sha:$folder/fly.toml" >"$config"
exec fly deploy -a "$app" --rollback --image "$image" --config "$config"
