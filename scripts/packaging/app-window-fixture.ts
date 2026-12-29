import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CATALYST_BUNDLE_ID, CATALYST_EMBED_REL } from "./catalyst";

// A made-up signed Life.app and what macOS's tools say of it, for the tests of what may be released or offered.

export const COMMIT = "a".repeat(40);
export const VERSION = "1.6.1";
const TEAM = "ABCDE12345";
const CERTIFICATE = "a made-up certificate";

/** What is wrong with its window: each alone must keep the app out. */
export interface WindowFaults {
  keychain?: boolean;
  missing?: boolean;
  notarized?: boolean;
  profile?: boolean;
  signer?: string;
  stamp?: string;
  /** The team that signed it: none when empty. */
  team?: string;
  version?: string;
}

/** Writes the window's files in `app`; the function returned answers for the tools that read them. */
export async function madeUpWindow(app: string, faults: WindowFaults = {}) {
  const window = join(app, CATALYST_EMBED_REL);
  const contents = join(window, "Contents");
  if (faults.missing !== true) {
    await mkdir(join(contents, "Resources"), { recursive: true });
    await writeFile(join(contents, "Info.plist"), "");
    await writeFile(
      join(contents, "Resources", "build-stamp.txt"),
      `${faults.stamp ?? COMMIT.slice(0, 10)}\n`
    );
    if (faults.profile !== false) {
      await writeFile(join(contents, "embedded.provisionprofile"), "");
    }
  }
  const team = faults.team ?? TEAM;
  const group = `<key>keychain-access-groups</key><array><string>${TEAM}.${CATALYST_BUNDLE_ID}</string></array>`;
  const infoOf = (key: string, isWindow: boolean) => {
    if (key === "CFBundleIdentifier") {
      return isWindow ? CATALYST_BUNDLE_ID : "app.life.mac";
    }
    if (key === "LSMinimumSystemVersion") {
      return isWindow ? "26.5" : "14.0";
    }
    return isWindow ? (faults.version ?? VERSION) : VERSION;
  };
  return async (cmd: string[]): Promise<string> => {
    const line = cmd.join(" ");
    const isWindow = line.includes(CATALYST_EMBED_REL);
    if (line.includes("PlistBuddy")) {
      return `${infoOf(cmd[2]?.replace("Print :", "") ?? "", isWindow)}\n`;
    }
    if (line.startsWith("security cms")) {
      const certificate = Buffer.from(CERTIFICATE).toString("base64");
      return `<plist><dict><key>DeveloperCertificates</key><array><data>${certificate}</data></array>
<key>Entitlements</key><dict><key>com.apple.application-identifier</key><string>${TEAM}.${CATALYST_BUNDLE_ID}</string>
<key>keychain-access-groups</key><array><string>${TEAM}.*</string></array></dict>
<key>TeamIdentifier</key><array><string>${TEAM}</string></array></dict></plist>`;
    }
    if (line.includes("--entitlements")) {
      return `<plist><dict>${faults.keychain === false ? "" : group}</dict></plist>`;
    }
    const prefix = /--extract-certificates=(\S+)/u.exec(line)?.[1];
    if (prefix !== undefined) {
      await writeFile(`${prefix}0`, faults.signer ?? CERTIFICATE);
    }
    if (isWindow && line.includes("--verify")) {
      if (team === "") {
        throw new Error("code object is not signed at all");
      }
      const isRefused =
        (line.includes("subject.OU") && !line.includes(`"${team}"`)) ||
        (line.includes("-R=notarized") && faults.notarized === false);
      if (isRefused) {
        throw new Error("code failed to satisfy specified code requirement(s)");
      }
    }
    return "";
  };
}
