#!/bin/bash
# The three apps the Mac update rehearsal updates between (rehearse-mac-update.ts), on a disposable runner only:
#   mac-rehearsal-builds.sh <out>
# 1.0.0 is installed; 1.0.1 stores data differently and can be told to fail; 1.0.2 stores it as 1.0.0 does.
# This checkout alone lifts two locks: the recovery switch, and the signing team, which an ad hoc build doesn't have.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && $(uname) == Darwin ]] || { echo "Only run on a disposable Mac runner." >&2; exit 1; }
out=$1
mkdir -p "$out"
swift=apps/mac/Sources/MacRecovery/Transaction.swift
admission=apps/server/src/host/updates/startup-admission.ts

perl -0pi -e 's/recoveryProven = false/recoveryProven = true/ or die "switch moved"' $swift
perl -0pi -e 's/(    public static func )team(\(_ url: URL, app: Bool\) throws -> String \{\n)/$1team$2        _ = try FileManager.default.attributesOfItem(atPath: url.path)\n        return "rehearsal"\n    }\n\n$1signedTeam$2/ or die "team check moved"' $swift

# An update key for this run alone: Sparkle's format is the Ed25519 seed.
read -r seed LIFE_SPARKLE_KEY < <(bun -e '
  import { generateKeyPairSync } from "node:crypto";
  const { d, x } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  console.log([d, x].map((part) => Buffer.from(String(part), "base64url").toString("base64")).join(" "));
')
export LIFE_SPARKLE_KEY LIFE_APPCAST_URL=https://localhost:8443/appcast.xml

build() {
  local version=$1 dir="$out/$1"
  LIFE_VERSION=$version bun scripts/packaging/app.ts "$RUNNER_TEMP/dist"
  mkdir -p "$dir"
  ditto -c -k --norsrc --keepParent "$RUNNER_TEMP/dist/Life.app" "$dir/Life-$version.zip"
  apps/mac/Frameworks/bin/generate_appcast --download-url-prefix https://localhost:8443/ --ed-key-file - "$dir" <<<"$seed"
  VERSION=$version FEED="$dir/appcast.xml" bun -e '
    import { embedAppcastReleaseNotes } from "./scripts/release/embed-release-notes";
    const { FEED = "", VERSION = "" } = process.env;
    await Bun.write(FEED, embedAppcastReleaseNotes(await Bun.file(FEED).text(), VERSION, "A rehearsal."));
  '
  local shape
  shape=$(tr -d '[:space:]' <"$RUNNER_TEMP/dist/Life.app/Contents/Resources/rollback-shape.txt")
  grep -q "$shape" "$dir/appcast.xml" || { echo "The feed of $version doesn't carry its store shape" >&2; exit 1; }
  echo "$shape" >"$dir/shape"
}

build 1.0.0
build 1.0.2
# How stores convert is part of the store shape, so this also makes 1.0.1 one that stores data differently.
perl -0pi -e '
  s/(    if \(!staged && \(pendingCount > 0)/    await rehearseFailure("before");\n$1/ or die "admission moved";
  s/(    let step = 0;\n)/    await rehearseFailure("after");\n$1/ or die "admission moved";
' $admission
cat >>$admission <<'TS'

async function rehearseFailure(at: string): Promise<void> {
  const flag = join(LIFE_STATE_DIR, "rehearse-failure");
  if (existsSync(flag) && readFileSync(flag, "utf8") === at) {
    // Time to look at Life while it may not write yet.
    await Bun.sleep(at === "before" ? 45_000 : 0);
    throw new Error(`Rehearsed failure ${at} the write boundary`);
  }
}
TS
build 1.0.1
[[ $(<"$out/1.0.0/shape") == "$(<"$out/1.0.2/shape")" ]] || { echo "1.0.2 should store data as 1.0.0 does" >&2; exit 1; }
[[ $(<"$out/1.0.0/shape") != "$(<"$out/1.0.1/shape")" ]] || { echo "1.0.1 should store data differently" >&2; exit 1; }
