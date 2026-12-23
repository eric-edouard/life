#!/bin/bash
# Runs the proof in a throwaway VM (tart), never on this Mac: `host.sh up`, then `host.sh <case>...` (a minute or less
# each), `host.sh removal`, `host.sh down`. Only when the Mac's owner gave the slot. Needs `tart` (not installed today:
# `brew install cirruslabs/cli/tart`) and the image, whose SIP is off, so the VM can grant its own Accessibility.
set -eu
cd "$(dirname "$0")"
VM=unlock-proof
IMAGE=ghcr.io/cirruslabs/macos-tahoe-base:latest
AT=/Users/admin/proof
CASES="plain field-hidden display-asleep question-mark help-open azerty caps-lock wrong wrong-twice half-typed by-hand-halfway not-locked verify accents long"
inside() { tart exec "$VM" "$@"; }
case ${1:-} in
up)
  tart list --quiet | grep -qx "$VM" || tart clone "$IMAGE" "$VM"
  tart run --no-graphics "$VM" >/dev/null 2>&1 &
  for _ in {1..60}; do inside true 2>/dev/null && break; sleep 2; done
  inside mkdir -p "$AT"
  for f in probe.swift guest.sh remove-old-install.sh removal-cases.sh; do tart exec -i "$VM" tee "$AT/$f" < "$f" >/dev/null; done
  inside swiftc -O "$AT/probe.swift" -o "$AT/probe"
  # Accessibility for the probe and what starts it: the user's own session, never root.
  for client in "$AT/probe" /bin/bash "$(inside sh -c 'readlink -f "$(command -v tart-guest-agent)"')"; do
    inside sudo -n sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
      "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier) VALUES ('kTCCServiceAccessibility','$client',1,2,4,1,'UNUSED');"
  done
  inside sudo -n launchctl kickstart -k system/com.apple.tccd || true
  inside sw_vers; inside "$AT/probe" state
  ;;
down) tart stop "$VM" || true; tart delete "$VM" ;;
removal) inside sudo -n bash "$AT/removal-cases.sh" ;;
"" | list) echo "$CASES" ;;
*) for name in "$@"; do inside bash "$AT/guest.sh" "$name"; done ;;
esac
