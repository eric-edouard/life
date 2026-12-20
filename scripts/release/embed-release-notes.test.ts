import { describe, expect, test as it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { newestUpdateOf, readFeed } from "@life/server/src/host/windows/update";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { edSignatureOf } from "./check-mac-update";
import {
  embedAppcastReleaseNotes,
  embedReleaseNotesInFeeds,
  embedWindowsReleaseNotes,
  escapeXmlText,
  MAX_FEED_NOTES_CHARS,
  releaseNotesBodyOf,
} from "./embed-release-notes";
import { formatTagMessage, releaseRange, verifiedNotes } from "./release-notes";

const SHA = "a".repeat(40);
const PKG_SHA256 = "b".repeat(64);
const OLD_PKG_SHA256 = "c".repeat(64);
const DELTA_PKG_SHA256 = "d".repeat(64);
const SCRIPT_PATH = join(import.meta.dir, "embed-release-notes.ts");
const APP_PACKAGING_PATH = join(import.meta.dir, "../packaging/app.ts");

const GIT_TEST_FLAGS = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.test",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgSign=false",
];

const sampleApprovedNotes = (
  version = "0.10.0",
  body = "- Faster search\n- Clearer voice summaries",
  opts: { audit?: string; contract?: string; since?: string } = {}
): string =>
  [
    `Life v${version}`,
    `Commit: ${SHA}`,
    `Since: ${opts.since ?? "v0.9.0"}`,
    `Voice server contract: ${opts.contract ?? "unchanged"}`,
    `Independent privacy audit: ${opts.audit ?? "safe"}`,
    "",
    body,
    "",
  ].join("\n");

const sampleAppcast = (
  version = "0.10.0",
  opts: { extraItem?: string; shortVersion?: string; sig?: string } = {}
): string =>
  `<?xml version="1.0" standalone="yes"?>
<rss xmlns:sparkle="https://example.test/xml-namespaces/sparkle" version="2.0">
    <channel>
        <title>Life</title>
${opts.extraItem ?? ""}        <item>
            <title>${version}</title>
            <pubDate>Sun, 20 Dec 2026 12:00:00 +0000</pubDate>
            <sparkle:version>${version}</sparkle:version>
            <sparkle:shortVersionString>${opts.shortVersion ?? version}</sparkle:shortVersionString>
            <sparkle:minimumSystemVersion>14.0</sparkle:minimumSystemVersion>
            <enclosure url="https://example.test/releases/download/v${version}/Life-${version}.zip" length="123456" type="application/octet-stream" sparkle:edSignature="${opts.sig ?? "sig-v0100=="}"/>
        </item>
    </channel>
</rss>
`;

const sampleWindowsFeed = (version = "0.10.0"): string =>
  JSON.stringify(
    {
      Assets: [
        {
          FileName: "LifeApp-0.9.0-full.nupkg",
          PackageId: "LifeApp",
          SHA256: OLD_PKG_SHA256,
          Size: 1000,
          Type: "Full",
          Version: "0.9.0",
        },
        {
          FileName: `LifeApp-${version}-delta.nupkg`,
          PackageId: "LifeApp",
          SHA256: DELTA_PKG_SHA256,
          Size: 250,
          Type: "Delta",
          Version: version,
        },
        {
          FileName: `LifeApp-${version}-full.nupkg`,
          PackageId: "LifeApp",
          SHA256: PKG_SHA256,
          Size: 2048,
          Type: "Full",
          Version: version,
        },
      ],
    },
    null,
    2
  );

describe("approved release notes body extraction", () => {
  it("keeps verifiedNotes() as full annotated tag while extracting only the human-approved body", () => {
    using dir = testWorkspace();
    const run = (...args: string[]): string =>
      gitOut(dir.path, [...GIT_TEST_FLAGS, ...args]);
    run("init", "-b", "main");
    run("commit", "--allow-empty", "-m", "Start");
    run("tag", "v0.9.0");
    run("commit", "--allow-empty", "-m", "Feature");
    run("tag", "v0.9.1");
    run("update-ref", "refs/remotes/origin/production", "HEAD");

    const { commit, header, version } = releaseRange(
      dir.path,
      undefined,
      false,
      ["v0.9.0"]
    );
    const humanBody = "Highlights:\n- Added instant search\n- Fixed crashes";
    const fullTag = formatTagMessage(header, humanBody).trimEnd();
    run("tag", "-a", version, "-m", fullTag);

    const verified = verifiedNotes(dir.path, version, commit, ["v0.9.0"]);
    expect(verified).toBe(fullTag);
    expect(verified).toContain("Independent privacy audit: safe");
    expect(verified).toContain(`Commit: ${commit}`);

    const body = releaseNotesBodyOf(verified, "0.10.0");
    expect(body).toBe(humanBody);
    expect(body).not.toContain("Commit:");
    expect(body).not.toContain("Since:");
    expect(body).not.toContain("Voice server contract:");
    expect(body).not.toContain("Independent privacy audit:");
  });

  it("supports initial commit baseline and rejects version mismatch, missing audit or empty body", () => {
    const initial = sampleApprovedNotes("0.1.0", "First public release.", {
      contract: "changed",
      since: "initial commit",
    });
    expect(releaseNotesBodyOf(initial, "0.1.0")).toBe("First public release.");

    for (const [notes, version] of [
      [sampleApprovedNotes("0.9.0", "Body"), "0.10.0"],
      [sampleApprovedNotes("0.10.0", "Body", { audit: "unknown" }), "0.10.0"],
      ["Just raw body without header", "0.10.0"],
      [sampleApprovedNotes("0.10.0", "   \n  "), "0.10.0"],
      [
        sampleApprovedNotes(
          "0.10.0",
          "Independent privacy audit: safe\n\nBody"
        ),
        "0.10.0",
      ],
      [
        sampleApprovedNotes("0.10.0", `Life v0.10.0\nCommit: ${SHA}\n\nBody`),
        "0.10.0",
      ],
    ] as const) {
      expect(() => releaseNotesBodyOf(notes, version)).toThrow();
    }
    expect(() =>
      releaseNotesBodyOf(sampleApprovedNotes("0.10.0"), "v0.10.0")
    ).toThrow("numeric release version");
  });

  it("strips disallowed control characters and bounds oversized text without breaking surrogate pairs", () => {
    const dirty = sampleApprovedNotes(
      "0.10.0",
      "Line 1\r\nLine\u0000\u0007\u001B 2\uFFFE"
    );
    expect(releaseNotesBodyOf(dirty, "0.10.0")).toBe("Line 1\nLine 2");

    const longBody = `${"a".repeat(MAX_FEED_NOTES_CHARS - 2)}🎉trailing`;
    const bounded = releaseNotesBodyOf(
      sampleApprovedNotes("0.10.0", longBody),
      "0.10.0"
    );
    expect(bounded.length).toBeLessThanOrEqual(MAX_FEED_NOTES_CHARS);
    expect(bounded.endsWith("…")).toBe(true);
    // Surrogate pair right at the boundary must not leave a lone high surrogate.
    const lastBeforeEllipsis = bounded.charCodeAt(bounded.length - 2);
    expect(lastBeforeEllipsis < 0xd8_00 || lastBeforeEllipsis > 0xdb_ff).toBe(
      true
    );
  });
});

describe("Sparkle appcast.xml release notes embedding", () => {
  it('embeds inert plain-text notes with sparkle:format="plain-text" and preserves signature', () => {
    const olderItem = `        <item>
            <title>0.9.0</title>
            <sparkle:version>0.9.0</sparkle:version>
            <sparkle:shortVersionString>0.9.0</sparkle:shortVersionString>
            <enclosure url="https://example.test/releases/download/v0.9.0/Life-0.9.0.zip" length="1000" type="application/octet-stream" sparkle:edSignature="sig-v090=="/>
        </item>
`;
    const appcast = sampleAppcast("0.10.0", { extraItem: olderItem });
    const rawBody =
      'Fixed <script>alert(1)</script> & <img src="https://example.test/p.png"> ]]> crash';
    const updated = embedAppcastReleaseNotes(appcast, "0.10.0", rawBody);

    expect(updated).toContain(
      `<description sparkle:format="plain-text">${escapeXmlText(rawBody)}</description>`
    );
    expect(updated).not.toContain("<script>");
    expect(updated).not.toContain("<img ");
    expect(updated).not.toContain("<![CDATA[");
    expect(updated).not.toContain("Independent privacy audit:");
    // Older item stays untouched; signature on both items stays intact.
    expect(edSignatureOf(updated, "Life-0.10.0.zip")).toBe("sig-v0100==");
    expect(edSignatureOf(updated, "Life-0.9.0.zip")).toBe("sig-v090==");
    expect(updated.match(/<description\b/gu)).toHaveLength(1);

    // Idempotent replacement if re-run.
    const rerun = embedAppcastReleaseNotes(updated, "0.10.0", "Updated body");
    expect(rerun.match(/<description\b/gu)).toHaveLength(1);
    expect(rerun).toContain(
      '<description sparkle:format="plain-text">Updated body</description>'
    );
    expect(edSignatureOf(rerun, "Life-0.10.0.zip")).toBe("sig-v0100==");
  });

  it("rejects version mismatch, missing signature, duplicate items or external releaseNotesLink", () => {
    const valid = sampleAppcast("0.10.0");
    expect(() =>
      embedAppcastReleaseNotes(
        `${valid}<!-- sparkle-signatures: signed -->`,
        "0.10.0",
        "Notes"
      )
    ).toThrow("before signing");
    expect(() => embedAppcastReleaseNotes(valid, "0.11.0", "Notes")).toThrow(
      "exactly one item"
    );
    expect(() =>
      embedAppcastReleaseNotes(
        sampleAppcast("0.10.0", { shortVersion: "0.9.0" }),
        "0.10.0",
        "Notes"
      )
    ).toThrow("mismatched shortVersionString");
    expect(() =>
      embedAppcastReleaseNotes(
        valid.replace('sparkle:edSignature="sig-v0100=="', ""),
        "0.10.0",
        "Notes"
      )
    ).toThrow("missing sparkle:edSignature");
    expect(() =>
      embedAppcastReleaseNotes(
        valid.replace("Life-0.10.0.zip", "Life-0.9.0.zip"),
        "0.10.0",
        "Notes"
      )
    ).toThrow("does not match Life-0.10.0.zip");
    expect(() =>
      embedAppcastReleaseNotes(
        valid.replace(
          "</item>",
          "<sparkle:releaseNotesLink>https://example.test/notes.html</sparkle:releaseNotesLink></item>"
        ),
        "0.10.0",
        "Notes"
      )
    ).toThrow("external release notes links");
    const duplicate = sampleAppcast("0.10.0", {
      extraItem:
        '<item><sparkle:version>0.10.0</sparkle:version><enclosure url="https://example.test/Life-0.10.0.zip" sparkle:edSignature="dup=="/></item>',
    });
    expect(() =>
      embedAppcastReleaseNotes(duplicate, "0.10.0", "Notes")
    ).toThrow("exactly one item");
  });
});

describe("Windows releases.win.json release notes embedding", () => {
  it("sets plain-string ReleaseNotes only on the matching LifeApp Full asset and preserves integrity", async () => {
    const body = "What's new:\n- Safer updates & <plain> text";
    const updated = embedWindowsReleaseNotes(
      sampleWindowsFeed("0.10.0"),
      "0.10.0",
      body
    );
    const parsed = JSON.parse(updated) as {
      Assets: {
        FileName: string;
        PackageId: string;
        ReleaseNotes?: string;
        SHA256: string;
        Size: number;
        Type: string;
        Version: string;
      }[];
    };
    const oldFull = parsed.Assets.find((a) => a.Version === "0.9.0");
    const delta = parsed.Assets.find((a) => a.Type === "Delta");
    const full = parsed.Assets.find(
      (a) => a.Type === "Full" && a.Version === "0.10.0"
    );
    expect(oldFull?.ReleaseNotes).toBeUndefined();
    expect(delta?.ReleaseNotes).toBeUndefined();
    expect(full?.ReleaseNotes).toBe(body);
    expect(full?.SHA256).toBe(PKG_SHA256);
    expect(full?.Size).toBe(2048);
    expect(full?.FileName).toBe("LifeApp-0.10.0-full.nupkg");

    // Existing Windows feed reader still accepts the updated feed cleanly.
    using dir = testWorkspace();
    await writeFile(join(dir.path, "releases.win.json"), updated);
    const assets = await readFeed(dir.path);
    expect(newestUpdateOf("0.9.0", assets)?.Version).toBe("0.10.0");
  });

  it("rejects missing matching Full asset, Delta-only feed, wrong PackageId or missing hashes", () => {
    expect(() =>
      embedWindowsReleaseNotes(sampleWindowsFeed("0.9.0"), "0.10.0", "Notes")
    ).toThrow("exactly one LifeApp Full asset");
    const deltaOnly = JSON.stringify({
      Assets: [
        {
          FileName: "LifeApp-0.10.0-delta.nupkg",
          PackageId: "LifeApp",
          SHA256: DELTA_PKG_SHA256,
          Size: 100,
          Type: "Delta",
          Version: "0.10.0",
        },
      ],
    });
    expect(() =>
      embedWindowsReleaseNotes(deltaOnly, "0.10.0", "Notes")
    ).toThrow("exactly one LifeApp Full asset");
    const badHash = JSON.stringify({
      Assets: [
        {
          FileName: "LifeApp-0.10.0-full.nupkg",
          PackageId: "LifeApp",
          SHA256: "not-a-hash",
          Size: 100,
          Type: "Full",
          Version: "0.10.0",
        },
      ],
    });
    expect(() => embedWindowsReleaseNotes(badHash, "0.10.0", "Notes")).toThrow(
      "integrity fields"
    );
    expect(() => embedWindowsReleaseNotes("{bad", "0.10.0", "Notes")).toThrow(
      "valid JSON"
    );
  });
});

describe("embed-release-notes CLI and Mac-only / failure modes", () => {
  it("embeds into both feeds when Windows feed is given and supports Mac-only without Windows feed", async () => {
    using dir = testWorkspace();
    const notesPath = join(dir.path, "approved-notes.md");
    const appcastPath = join(dir.path, "appcast.xml");
    const winPath = join(dir.path, "releases.win.json");

    await writeFile(
      notesPath,
      sampleApprovedNotes("0.10.0", "- Better Mac & Windows updates")
    );
    await writeFile(appcastPath, sampleAppcast("0.10.0"));
    await writeFile(winPath, sampleWindowsFeed("0.10.0"));

    const both = execSyncResult([
      process.execPath,
      SCRIPT_PATH,
      "--version",
      "0.10.0",
      "--notes",
      notesPath,
      "--appcast",
      appcastPath,
      "--windows",
      winPath,
    ]);
    expect(both.code).toBe(0);
    const appcastAfter = await readFile(appcastPath, "utf-8");
    expect(appcastAfter).toContain(
      '<description sparkle:format="plain-text">- Better Mac &amp; Windows updates</description>'
    );
    expect(appcastAfter).not.toContain("Independent privacy audit:");
    const winAfter = JSON.parse(await readFile(winPath, "utf-8")) as {
      Assets: { ReleaseNotes?: string; Type: string; Version: string }[];
    };
    expect(
      winAfter.Assets.find((a) => a.Type === "Full" && a.Version === "0.10.0")
        ?.ReleaseNotes
    ).toBe("- Better Mac & Windows updates");

    const winOnly = execSyncResult([
      process.execPath,
      SCRIPT_PATH,
      "--version",
      "0.10.0",
      "--notes",
      notesPath,
      "--windows",
      winPath,
    ]);
    expect(winOnly.code).toBe(0);
    expect(await readFile(appcastPath, "utf8")).toBe(appcastAfter);
    // Mac-only release: omitting --windows succeeds even when no Windows feed exists.
    using macOnly = testWorkspace();
    const macNotes = join(macOnly.path, "approved-notes.md");
    const macAppcast = join(macOnly.path, "appcast.xml");
    await writeFile(macNotes, sampleApprovedNotes("0.10.0", "Mac only fix"));
    await writeFile(macAppcast, sampleAppcast("0.10.0"));
    const macOnlyRes = await embedReleaseNotesInFeeds({
      appcastFile: macAppcast,
      notesFile: macNotes,
      version: "0.10.0",
    });
    expect(macOnlyRes.updatedWindows).toBe(false);
    expect(await readFile(macAppcast, "utf-8")).toContain(
      '<description sparkle:format="plain-text">Mac only fix</description>'
    );
  });

  it("fails closed when notes or an expected Windows feed are missing", async () => {
    using dir = testWorkspace();
    const missingNotes = execSyncResult([
      process.execPath,
      SCRIPT_PATH,
      "--version",
      "0.10.0",
      "--notes",
      join(dir.path, "missing-notes.md"),
      "--appcast",
      join(dir.path, "appcast.xml"),
    ]);
    expect(missingNotes.code).not.toBe(0);

    const notesPath = join(dir.path, "approved-notes.md");
    const appcastPath = join(dir.path, "appcast.xml");
    await writeFile(notesPath, sampleApprovedNotes("0.10.0", "Valid notes"));
    await writeFile(appcastPath, sampleAppcast("0.10.0"));
    const missingWin = execSyncResult([
      process.execPath,
      SCRIPT_PATH,
      "--version",
      "0.10.0",
      "--notes",
      notesPath,
      "--appcast",
      appcastPath,
      "--windows",
      join(dir.path, "missing-releases.win.json"),
    ]);
    expect(missingWin.code).not.toBe(0);
    expect(missingWin.stderr).toContain("missing-releases.win.json");
  });

  it("keeps Mac Sparkle Info.plist hourly default and disables silent auto-installs", async () => {
    const packaging = await readFile(APP_PACKAGING_PATH, "utf-8");
    expect(packaging).toContain(
      "<key>SUScheduledCheckInterval</key><integer>3600</integer>"
    );
    expect(packaging).toContain("<key>SUAllowsAutomaticUpdates</key><false/>");
    expect(packaging).toContain("<key>SUAutomaticallyUpdate</key><false/>");
    // Automatic checks are enabled only after Supervisor reads settings.updateChecks.
    expect(packaging).not.toContain("<key>SUEnableAutomaticChecks</key>");
  });
});
