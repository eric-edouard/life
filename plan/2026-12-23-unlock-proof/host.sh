#!/bin/bash
# Runs the proof in a throwaway VM (tart), never on this Mac: `host.sh up`, `host.sh prove` (both ways, every case, a
# verdict each), `host.sh down`. One case: `host.sh ax plain`. Only when the Mac's owner gave the slot. Needs `tart` (not
# installed today: `brew install cirruslabs/cli/tart`) and 55 GB free: the image downloads 34 GB and unpacks to 41.
set -eu
cd "$(dirname "$0")"
VM=unlock-proof
IMAGE=ghcr.io/cirruslabs/macos-golden-gate-base:latest # macOS 27.3, 15 Dec 2026
AT=/Users/admin/proof
# A way ships only with PASS on every one of these. SKIP is not PASS.
MUST="plain field-hidden question-mark help-open other-focus wrong half-typed ended-midway log display-asleep azerty caps-lock by-hand-halfway not-locked accents long"
MORE="killed-midway wrong-twice"
inside() { tart exec "$VM" "$@"; }
one() { inside bash "$AT/guest.sh" "$@" || echo "FAIL $* | the script stopped"; }
case ${1:-} in
up)
  if ! tart list --quiet | grep -qx "$VM"; then
    FREE=$(df -g "$HOME" | awk 'NR==2 {print $4}')
    [ "$FREE" -ge 55 ] || { echo "$FREE GB free, 55 needed"; exit 1; }
    tart clone "$IMAGE" "$VM"
  fi
  tart run --no-graphics "$VM" >/dev/null 2>&1 &
  for _ in {1..60}; do inside true 2>/dev/null && break; sleep 2; done
  inside sw_vers; inside csrutil status
  case $(inside sw_vers -productVersion) in 27.*) ;; *) echo "not macOS 27"; exit 1 ;; esac
  inside mkdir -p "$AT"
  for f in probe.swift guest.sh remove-old-install.sh removal-cases.sh; do tart exec -i "$VM" tee "$AT/$f" < "$f" >/dev/null; done
  inside swiftc -O "$AT/probe.swift" -o "$AT/probe"
  # Accessibility for the probe and what starts it: the user's own session, never root.
  for client in "$AT/probe" /bin/bash "$(inside sh -c 'readlink -f "$(command -v tart-guest-agent)"')"; do
    inside sudo -n sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
      "INSERT OR REPLACE INTO access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier) VALUES ('kTCCServiceAccessibility','$client',1,2,4,1,'UNUSED');"
  done
  inside sudo -n launchctl kickstart -k system/com.apple.tccd || true
  inside "$AT/probe" state | grep "trusted=true" || { echo "the probe has no Accessibility"; exit 1; }
  one ax prepare | tee /dev/stderr | grep -q "^PASS" || { echo "a locked VM doesn't ask for its password"; exit 1; }
  ;;
prove)
  for way in ax keys; do
    MISSING=""
    for name in $MUST $MORE; do
      LINE=$(one "$way" "$name" | tail -1); echo "$LINE"
      case " $MUST " in *" $name "*) case $LINE in PASS*) ;; *) MISSING="$MISSING $name" ;; esac ;; esac
    done
    [ -z "$MISSING" ] && echo "== $way may ship" || echo "== $way may not ship:$MISSING"
  done
  one ax verify; inside sudo -n bash "$AT/removal-cases.sh"
  one ax waiting; one ax other-user # last: it leaves the VM at the login window
  ;;
down) tart stop "$VM" || true; tart delete "$VM" ;;
removal) inside sudo -n bash "$AT/removal-cases.sh" ;;
ax | keys) one "$@" ;;
*) echo "up | prove | <ax|keys> <case> | removal | down"; echo "must pass: $MUST" ;;
esac
