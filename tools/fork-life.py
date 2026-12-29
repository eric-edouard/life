"""Print a one-time git patch for a fresh fork. Only public values belong here."""

import argparse
import difflib
import re
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)


def setting(name, pattern):
    def checked(value):
        if not re.fullmatch(pattern, value):
            raise argparse.ArgumentTypeError(f"invalid {name}")
        return value

    parser.add_argument("--" + name, type=checked, required=True)


label = r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?"
setting("domain", rf"{label}(?:\.{label})+")
setting("web", label)
setting("push", label)
setting("relay-public-id", "[a-f0-9]{64}")
setting("repo", r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9_.-]*")
setting("team", "[A-Z0-9]{10}")
setting("app", r"[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+")
parser.add_argument("--android-signer", help="release certificate SHA-256, lowercase hex")
args = parser.parse_args()
if args.android_signer is not None and not re.fullmatch("[a-f0-9]{64}", args.android_signer):
    parser.error("invalid Android certificate fingerprint")
if args.web == args.push:
    parser.error("use distinct Fly app names")

android = "apps/android/app/src/main/kotlin/com/ericedouard/life/"
host = "apps/server/src/host/"
originals = {}
changes = {}


def replace(old, new, *paths):
    if not old or old.lower() == new.lower():
        parser.error(f"choose your own value for {old}")
    for path in paths:
        if path not in originals:
            originals[path] = Path(path).read_text(encoding="utf-8")
        before = changes.get(path, originals[path])
        if old not in before:
            parser.error(f"expected {old} in {path}. Start from an unmodified checkout.")
        changes[path] = before.replace(old, new)


web = "apps/web-relay/fly.toml"
push = "apps/push-relay/fly.toml"
project = "apps/ios/project.yml"
replace("hostedbyme.app", args.domain, web, "apps/web-relay/names.ts",
        host + "http/web-address.ts", host + "http/web-address-rules.ts",
        host + "backups/move-handoff.ts", host + "windows/setup/setup-address.js",
        "apps/server/src/wire/settings/mac-step-catalog.ts",
        "apps/mac/Sources/LifeApp/SetupSteps/AddressStep.swift",
        "apps/ios/Life/Onboarding/Day/PairPage.swift", "apps/ios/Life/Settings/PairingCard.swift",
        "apps/ios/Life/Settings/Areas/PrivacyPage.swift",
        android + "pairing/PairingSheet.kt", android + "settings/SettingsPages.kt")
replace('app = "hostedbyme"', f'app = "{args.web}"', web)
replace("6394f1cf329c6a087cea52b1307f3e53b71e365950dd81126a03fd5344ff8a69",
        args.relay_public_id, host + "connector/mac-link.ts")
replace("life-push", args.push, push, "apps/voice-server/src/services.ts")
replace("FA22AU429R", args.team, project)
replace("com.ericedouard.life", args.app, project, push, "scripts/packaging/catalyst.ts",
        "apps/web-relay/android-attest.ts", "apps/android/release/check.sh",
        "apps/android/release/try.sh")
signer = "apps/android/release/signer.sha256"
# Without an Android build, no certificate should match the relay's default.
replace(Path(signer).read_text().strip(), args.android_signer or "0" * 64,
        signer, "apps/web-relay/android-attest.ts")
replace('applicationId = "com.ericedouard.life"', f'applicationId = "{args.app}"',
        "apps/android/app/build.gradle.kts")
replace("feedback@ericedouard.com", "feedback@" + args.domain, "apps/server/src/core/life-names.ts")
replace("eric-edouard/life", args.repo, host + "status/pilot-build.ts",
        host + "status/android-version.ts", "apps/ios/Life/Settings/UpdatesPage.swift",
        android + "update/NewVersion.kt", android + "update/UpdatesPage.kt")
replace(r"eric-edouard\/life", args.repo.replace(".", r"\.").replace("/", r"\/"),
        host + "status/android-version.ts")

for path, after in changes.items():
    original = originals[path]
    print("".join(difflib.unified_diff(original.splitlines(True), after.splitlines(True),
                                       "a/" + path, "b/" + path)), end="")
