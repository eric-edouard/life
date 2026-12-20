import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { rollbackShape } from "../packaging/rollback-shape";
import { windowsFeedWith } from "../packaging/windows-feed";
import { testWorkspace } from "../shared/test-workspace";
import { checkRollbackShape } from "./check-rollback-shape";
import {
  embedAppcastReleaseNotes,
  embedWindowsReleaseNotes,
} from "./embed-release-notes";

function archive(
  file: string,
  member: string,
  shape: string,
  duplicate = false
) {
  const result = Bun.spawnSync([
    "python3",
    "-c",
    `
import sys, zipfile, plistlib
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    if sys.argv[1].endswith(".nupkg"):
        archive.writestr("LifeApp.nuspec", "<package><metadata><id>LifeApp</id><version>1.0.0</version></metadata></package>")
    else:
        archive.writestr("Life.app/Contents/Info.plist", plistlib.dumps({"CFBundleVersion":"1.0.0"}))
    for _ in range(int(sys.argv[4])):
        archive.writestr(sys.argv[2], sys.argv[3])
`,
    file,
    member,
    shape,
    duplicate ? "2" : "1",
  ]);
  if (!result.success) {
    throw new Error(result.stderr.toString());
  }
  return readFileSync(file);
}

test("final feeds bind the exact signed ZIP and Full package to the source shape", async () => {
  using dir = testWorkspace();
  const version = "1.0.0";
  const repo = "example/app";
  const shape = rollbackShape();
  const other = "0".repeat(64);
  const mac = join(dir.path, "updates");
  mkdirSync(mac);
  const appcast = join(mac, "appcast.xml");
  const pair = generateKeyPairSync("ed25519");
  const key = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  function writeMac(value: string, duplicate = false) {
    const zip = archive(
      join(dir.path, "Life-1.0.0.zip"),
      "Life.app/Contents/Resources/rollback-shape.txt",
      value,
      duplicate
    );
    const signature = sign(null, zip, pair.privateKey).toString("base64");
    const xml = `<rss xmlns:sparkle="urn:sparkle"><channel>
<item>
<sparkle:version>1.0.0</sparkle:version>
<enclosure url="https://github.com/example/app/releases/download/v1.0.0/Life-1.0.0.zip" length="${zip.length}" sparkle:edSignature="${signature}"/>
</item>
</channel></rss>`;
    writeFileSync(appcast, embedAppcastReleaseNotes(xml, version, "Notes"));
  }
  const check = (windows = "skipped") =>
    checkRollbackShape(dir.path, version, repo, windows, key);
  writeMac(other);
  await expect(check()).rejects.toThrow("Wrong rollback resource");
  writeMac(shape, true);
  await expect(check()).rejects.toThrow("exactly one");
  writeMac(shape);
  await check();
  const xml = readFileSync(appcast, "utf-8");
  writeFileSync(appcast, xml.replace(shape, other));
  await expect(check()).rejects.toThrow("Wrong appcast");
  writeFileSync(
    appcast,
    xml.replace('sparkle:edSignature="', 'sparkle:edSignature="AAAA')
  );
  await expect(check()).rejects.toThrow("signature");
  writeFileSync(appcast, xml);
  const win = join(dir.path, "windows");
  mkdirSync(win);
  const feed = join(win, "releases.win.json");
  function writeWindows(value: string) {
    const name = "LifeApp-1.0.0-full.nupkg";
    const bytes = archive(
      join(win, name),
      "lib/app/resources/rollback-shape.txt",
      value
    );
    const asset = {
      FileName: name,
      PackageId: "LifeApp",
      SHA256: createHash("sha256").update(bytes).digest("hex"),
      Size: bytes.length,
      Type: "Full",
      Version: version,
    };
    const unsigned = windowsFeedWith(
      JSON.stringify({ Assets: [asset] }),
      version,
      { RollbackShape: shape }
    );
    expect(unsigned).toContain(`"RollbackShape": "${shape}"`);
    expect(unsigned).not.toContain("ReleaseNotes");
    writeFileSync(feed, unsigned);
  }
  writeWindows(other);
  await expect(check("success")).rejects.toThrow("Wrong rollback resource");
  writeWindows(shape);
  await check("success");
  const windowsOnly = () =>
    checkRollbackShape(dir.path, version, repo, "success", key, "skipped");
  await expect(windowsOnly()).rejects.toThrow("Unexpected Mac assets");
  const json = embedWindowsReleaseNotes(
    readFileSync(feed, "utf-8"),
    version,
    "Notes"
  );
  writeFileSync(feed, json);
  await check("success");
  rmSync(mac, { recursive: true });
  rmSync(join(dir.path, `Life-${version}.zip`));
  await windowsOnly();
  writeFileSync(
    feed,
    json.replace(/"SHA256": "[a-f0-9]+"/u, `"SHA256": "${other}"`)
  );
  await expect(check("success")).rejects.toThrow("Wrong Full package digest");
  writeFileSync(feed, json.replace(shape, other));
  await expect(check("success")).rejects.toThrow("Wrong Full package metadata");
});
