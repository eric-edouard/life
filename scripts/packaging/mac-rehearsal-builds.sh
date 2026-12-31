#!/bin/bash
# The three apps the Mac update rehearsal updates between (rehearse-mac-update.ts), on a disposable runner only:
#   mac-rehearsal-builds.sh <out>
# 1.0.0 is installed; 1.0.1 stores data differently and can be told to fail; 1.0.2 stores it as 1.0.0 does.
# An ad hoc build has no signing team, so there, in this checkout alone, the team check gives a constant; with
# LIFE_SIGN_IDENTITY (release.yml's signed rehearsal) the real check stays.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $(uname) == Darwin ]] || { echo "Only run on a disposable Mac runner." >&2; exit 1; }
out=$1
mkdir -p "$out"
swift=apps/mac/Sources/MacRecovery/Transaction.swift
admission=apps/server/src/host/updates/startup-admission.ts

[[ -n ${LIFE_SIGN_IDENTITY:-} ]] ||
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
  # Rehearsal runners still use Xcode 26.3 (no 26.5 Catalyst SDK or xcodegen).
  LIFE_VERSION=$version LIFE_SKIP_CATALYST=1 bun scripts/packaging/app.ts "$RUNNER_TEMP/dist"
  mkdir -p "$dir"
  ditto -c -k --norsrc --keepParent "$RUNNER_TEMP/dist/Life.app" "$dir/Life-$version.zip"
  apps/mac/Frameworks/bin/generate_appcast --download-url-prefix https://localhost:8443/ --ed-key-file - "$dir" <<<"$seed"
  # As a public release does: what changed since the version installed first.
  if [[ $version != 1.0.0 ]]; then
    SEED=$seed OLD="$out/1.0.0/Life-1.0.0.zip" NEW="$dir/Life-$version.zip" FEED="$dir" \
      LIFE_OWNER_DATA_DIR="$RUNNER_TEMP/no-life" /usr/bin/time -l bun -e '
      import { addMacDelta } from "./scripts/release/mac-delta";
      const { FEED = "", NEW = "", OLD = "", SEED = "" } = process.env;
      const urlPrefix = "https://localhost:8443/";
      const delta = await addMacDelta({ previousZip: OLD, signingKey: SEED, updates: FEED, urlPrefix, zip: NEW });
      if (delta === undefined) throw new Error("no small download");
    '
    ls -l "$dir"
  fi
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
    // The first try leaves time to look at Life while it may not write yet. Later ones fail at once: two processes try
    // in turn, and one still trying would hide that the other failed.
    const seen = `${flag}-seen`;
    if (at === "before" && !existsSync(seen)) {
      await Bun.write(seen, "");
      await Bun.sleep(45_000);
    }
    throw new Error(`Rehearsed failure ${at} the write boundary`);
  }
}
TS
build 1.0.1
[[ $(<"$out/1.0.0/shape") == "$(<"$out/1.0.2/shape")" ]] || { echo "1.0.2 should store data as 1.0.0 does" >&2; exit 1; }
[[ $(<"$out/1.0.0/shape") != "$(<"$out/1.0.1/shape")" ]] || { echo "1.0.1 should store data differently" >&2; exit 1; }
# macOS keeps a permission or a Keychain item for whoever satisfies the requirement of the app it was given to.
if [[ -n ${LIFE_SIGN_IDENTITY:-} ]]; then
  for version in 1.0.0 1.0.1; do ditto -x -k "$out/$version/Life-$version.zip" "$RUNNER_TEMP/signed-$version"; done
  for part in "" /Contents/Helpers/life /Contents/Helpers/LifeRecovery; do
    old="$RUNNER_TEMP/signed-1.0.0/Life.app$part" new="$RUNNER_TEMP/signed-1.0.1/Life.app$part"
    for pair in "$old|$new" "$new|$old"; do
      rule=$(codesign -d -r- "${pair%|*}" 2>/dev/null | sed -n 's/^designated => //p') || { echo "No requirement read from ${pair%|*}" >&2; exit 1; }
      [[ $rule == *"subject.OU"* ]] || { echo "No team in the requirement of Life.app$part" >&2; exit 1; }
      codesign --verify -R="$rule" "${pair#*|}" || { echo "Life.app$part isn't the same app to macOS" >&2; exit 1; }
    done
  done
  rm -rf "$RUNNER_TEMP"/signed-*
  echo "macOS sees the same app in every version, both ways"
fi
