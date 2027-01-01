// TestFlight's archive and IPA, as two commands so testflight.ts can keep the symbols in between:
//   bun scripts/release/testflight-ipa.ts archive|export --source <tree> --out <folder> --build <number> --marketing <version>
// `archive --launch-checked <sha>` skips the launch gate, only while `--source` is exactly that commit.
// The archive is unsigned, like the phone installer's: no development profile, so no Xcode account. `--source`'s own
// entitlements go on ad hoc, and Xcode's export signs for the App Store with the App Store Connect key `asc` uses.
import { homedir } from "node:os";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs, timedStep } from "../shared/script-cli";
import { verifyFirstDictation } from "./first-dictation-check";
import { otaTargetsOf } from "./install-phone-ota";
import { archivePhone } from "./phone-archive";
import {
  declaredEntitlements,
  signAdHoc,
  verifyExportedEntitlements,
} from "./phone-ci-archive";
import { exitForLaunchError } from "./phone-launch-check";
import { isCleanCommit } from "./testflight-launch-check";
import { readIosProjectConfig, RELEASE_TIMEOUT } from "./testflight-state";

const KEY_ID = "key_id";
const ISSUER_ID = "issuer_id";
const PRIVATE_KEY_PATH = "private_key_path";
const AscConfigSchema = z.object({
  [ISSUER_ID]: z.string().min(1),
  [KEY_ID]: z.string().min(1),
  [PRIVATE_KEY_PATH]: z.string().min(1),
});

/** Xcode finds or makes the App Store profiles itself: `asc`'s key stands in for a signed-in account. */
const appStoreExportOptions = (
  teamId: string
): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>destination</key>
  <string>export</string>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
  <key>method</key>
  <string>app-store-connect</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>stripSwiftSymbols</key>
  <false/>
  <key>teamID</key>
  <string>${Bun.escapeHTML(teamId)}</string>
</dict>
</plist>
`;

const exportIpa = async (out: string, teamId: string): Promise<void> => {
  const key = AscConfigSchema.parse(
    await Bun.file(join(homedir(), ".asc/config.json")).json()
  );
  const optionsPath = join(out, "ExportOptions.plist");
  await Bun.write(optionsPath, appStoreExportOptions(teamId));
  const result = await exec(
    [
      "xcodebuild",
      "-exportArchive",
      "-archivePath",
      join(out, "Life.xcarchive"),
      "-exportPath",
      out,
      "-exportOptionsPlist",
      optionsPath,
      "-allowProvisioningUpdates",
      "-authenticationKeyPath",
      key[PRIVATE_KEY_PATH],
      "-authenticationKeyID",
      key[KEY_ID],
      "-authenticationKeyIssuerID",
      key[ISSUER_ID],
      "-quiet",
    ],
    { timeout: RELEASE_TIMEOUT }
  );
  if (result.code !== 0) {
    // These words reach a mail and a repair brief: neither the command line nor the key's ids go with them.
    const said = [key[PRIVATE_KEY_PATH], key[KEY_ID], key[ISSUER_ID]].reduce(
      (text, id) => text.replaceAll(id, "[signing key]"),
      result.stderr
    );
    throw new Error(`App Store export failed: ${said.trim().slice(-1500)}`);
  }
};

const run = async (
  action: string | undefined,
  input: {
    build: string;
    launchChecked?: string;
    marketing: string;
    out: string;
    source: string;
  }
): Promise<void> => {
  const { build, launchChecked, marketing, out, source } = input;
  const ios = join(source, "apps/ios");
  const { bundleId, developmentTeam } = await readIosProjectConfig(source);
  const declared = await declaredEntitlements(
    otaTargetsOf(bundleId),
    { baseBundleId: bundleId, teamId: developmentTeam },
    ios
  );
  if (action === "archive") {
    const archivePath = join(out, "Life.xcarchive");
    await timedStep("first dictation check", () =>
      verifyFirstDictation(source)
    );
    await archivePhone({
      archivePath,
      build,
      configuration: "Release",
      derived: join(out, "derived"),
      ios,
      isLaunchChecked:
        launchChecked !== undefined && isCleanCommit(source, launchChecked),
      marketingVersion: marketing,
      packages: join(out, "packages"),
    });
    await signAdHoc(
      join(archivePath, "Products/Applications/Life.app"),
      declared
    );
  } else if (action === "export") {
    await timedStep("App Store export", () => exportIpa(out, developmentTeam));
    await verifyExportedEntitlements(join(out, "Life.ipa"), declared);
  } else {
    throw new Error(`Unknown action ${action}: expected archive or export`);
  }
};

if (import.meta.main) {
  const text = { type: "string" } as const;
  const {
    positionals: [action],
    values: {
      build = "",
      "launch-checked": launchChecked,
      marketing = "",
      out = "",
      source = "",
    },
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      build: text,
      "launch-checked": text,
      marketing: text,
      out: text,
      source: text,
    },
    usage:
      "usage: bun scripts/release/testflight-ipa.ts archive|export --source <tree> --out <folder> --build <number> --marketing <version> [--launch-checked <sha>]",
  });
  if ([build, marketing, out, source].includes("")) {
    throw new Error("--source, --out, --build and --marketing are required");
  }
  try {
    await run(action, { build, launchChecked, marketing, out, source });
  } catch (error) {
    exitForLaunchError(error);
    throw error;
  }
}
