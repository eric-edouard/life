import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import type { CarryOptions, GitHubReleaseClient } from "./release-assets";
import {
  carryReleaseAssets,
  isMacDelta,
  nameWindowsReleaseAssets,
} from "./release-assets";

const { join } = path;
const REPO = "example-org/life";
const SCRIPT_PATH = join(import.meta.dir, "release-assets.ts");
const enc = (s: string) => Buffer.from(s, "utf-8");
const sha256Of = (d: Uint8Array | string) =>
  new Bun.CryptoHasher("sha256").update(d).digest("hex");
const sha1Of = (d: Uint8Array | string) =>
  new Bun.CryptoHasher("sha1").update(d).digest("hex");

interface SyntheticAsset {
  browser_download_url: string;
  digest: string;
  id: number;
  label: string;
  name: string;
  size: number;
  state: string;
}

interface SyntheticReleasePayload {
  assets: SyntheticAsset[];
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  tag_name: string;
}

const makeKeyPair = async () => {
  const pair = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]);
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey)
  );
  return {
    publicKeyBase64: Buffer.from(rawPub).toString("base64"),
    sign: async (data: Uint8Array) =>
      Buffer.from(
        await crypto.subtle.sign(
          "Ed25519",
          pair.privateKey,
          new Uint8Array(data)
        )
      ).toString("base64"),
  };
};

const buildWindowsFiles = (
  version: string,
  opts: {
    bom?: boolean;
    notes?: string;
    rollbackShape?: string;
    versioned?: boolean;
  } = {}
) => {
  const { bom = true, notes, rollbackShape, versioned = false } = opts;
  const fullName = `LifeApp-${version}-full.nupkg`;
  const setupName = versioned
    ? `LifeApp-${version}-win-Setup.exe`
    : "LifeApp-win-Setup.exe";
  const portableName = versioned
    ? `LifeApp-${version}-win-Portable.zip`
    : "LifeApp-win-Portable.zip";
  const fullBytes = enc(`nupkg-payload-${version}`);
  const [sha256, sha1] = [
    sha256Of(fullBytes).toUpperCase(),
    sha1Of(fullBytes).toUpperCase(),
  ];
  const fullEntry: Record<string, unknown> = {
    FileName: fullName,
    PackageId: "LifeApp",
    SHA1: sha1,
    SHA256: sha256,
    Size: fullBytes.byteLength,
    Type: "Full",
    Version: version,
    ...(rollbackShape === undefined ? {} : { RollbackShape: rollbackShape }),
    ...(notes === undefined ? {} : { ReleaseNotes: notes }),
  };
  return {
    files: {
      [fullName]: fullBytes,
      [portableName]: enc(`portable-payload-${version}`),
      RELEASES: enc(
        `${bom ? "\uFEFF" : ""}${sha1} ${fullName} ${fullBytes.byteLength}`
      ),
      [setupName]: enc(`setup-payload-${version}`),
      "assets.win.json": enc(
        JSON.stringify([
          { RelativeFileName: setupName, Type: "Installer" },
          { RelativeFileName: fullName, Type: "Full" },
          { RelativeFileName: portableName, Type: "Portable" },
        ])
      ),
      "releases.win.json": enc(JSON.stringify({ Assets: [fullEntry] })),
    } as Record<string, Buffer<ArrayBuffer>>,
  };
};

const writeFiles = async (
  dir: string,
  files: Record<string, Uint8Array | string>
) => {
  await mkdir(dir, { recursive: true });
  await Promise.all(
    Object.entries(files).map(async ([name, content]) => {
      await writeFile(join(dir, name), content);
    })
  );
};

const makeSyntheticRelease = async (params: {
  appcastExtra?: string;
  labels?: Record<string, string>;
  macVersion: string;
  repo?: string;
  sign: (data: Uint8Array) => Promise<string>;
  tag: string;
  winNotes?: string;
  winVersion: string;
  winVersioned?: boolean;
}) => {
  const {
    appcastExtra = "",
    labels = {},
    macVersion,
    repo = REPO,
    sign,
    tag,
    winNotes,
    winVersion,
    winVersioned = false,
  } = params;
  const [zipBytes, dmgBytes] = [
    enc(`mac-zip-${macVersion}`),
    enc(`mac-dmg-${macVersion}`),
  ];
  const sig = await sign(zipBytes);
  const appcastXml = [
    '<?xml version="1.0" standalone="yes"?>',
    '<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0"><channel><item>',
    `<sparkle:version>${macVersion}</sparkle:version><sparkle:shortVersionString>${macVersion}</sparkle:shortVersionString>`,
    `<enclosure url="https://github.com/${repo}/releases/download/v${macVersion}/Life-${macVersion}.zip" length="${zipBytes.byteLength}" sparkle:edSignature="${sig}"/>`,
    appcastExtra,
    "</item></channel></rss>",
  ].join("\n");
  const win = buildWindowsFiles(winVersion, {
    notes: winNotes,
    rollbackShape: winNotes === undefined ? undefined : "b".repeat(64),
    versioned: winVersioned,
  });
  const files = new Map<string, Buffer<ArrayBuffer>>([
    ["appcast.xml", enc(appcastXml)],
    [`Life-${macVersion}.zip`, zipBytes],
    [`Life-${macVersion}.dmg`, dmgBytes],
    ...Object.entries(win.files),
  ]);
  let id = 100;
  const assets: SyntheticAsset[] = [...files.entries()].map(([name, bytes]) => {
    id += 1;
    return {
      browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
      digest: `sha256:${sha256Of(bytes)}`,
      id,
      label: labels[name] ?? "",
      name,
      size: bytes.byteLength,
      state: "uploaded",
    };
  });
  const release: SyntheticReleasePayload = {
    assets,
    draft: false,
    prerelease: false,
    published_at: "2026-12-20T16:56:27Z",
    tag_name: tag,
  };
  const downloads: string[] = [];
  const client: GitHubReleaseClient = {
    downloadAsset: async (_repo, _tag, name, destPath) => {
      downloads.push(name);
      const bytes = files.get(name);
      if (!bytes) {
        throw new Error(`Missing fake asset bytes for ${name}`);
      }
      await writeFile(destPath, bytes);
    },
    readRelease: async (_repo, requestedTag) => {
      await Promise.resolve();
      if (requestedTag !== release.tag_name) {
        throw new Error(`Unexpected tag ${requestedTag}`);
      }
      return release;
    },
  };
  return { client, downloads, files, release };
};

/** What the feed says of the small download from `from`, and its bytes. */
const makeDelta = async (
  version: string,
  from: string,
  sign: (data: Uint8Array) => Promise<string>
) => {
  const bytes = enc(`mac-delta-${from}-${version}`);
  const name = `Life${version}-${from}.delta`;
  const xml = `<sparkle:deltas><enclosure url="https://github.com/${REPO}/releases/download/v${version}/${name}" sparkle:deltaFrom="${from}" length="${bytes.byteLength}" type="application/octet-stream" sparkle:edSignature="${await sign(bytes)}"/></sparkle:deltas>`;
  return { bytes, name, xml };
};

const writeFreshMac = async (distDir: string, version: string) => {
  await mkdir(join(distDir, "updates"), { recursive: true });
  await Promise.all([
    writeFile(join(distDir, `Life-${version}.zip`), `fresh-zip-${version}`),
    writeFile(join(distDir, `Life-${version}.dmg`), `fresh-dmg-${version}`),
    writeFile(
      join(distDir, "updates", "appcast.xml"),
      `<rss>fresh-${version}</rss>`
    ),
  ]);
};

const writeFreshWindows = async (
  distDir: string,
  version: string,
  versioned = true
) => {
  await writeFiles(
    join(distDir, "windows"),
    buildWindowsFiles(version, { versioned }).files
  );
};

const runCli = async (args: string[], env?: Record<string, string>) => {
  const proc = Bun.spawn([process.execPath, SCRIPT_PATH, ...args], {
    env: env ?? process.env,
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stderr, stdout };
};

describe("nameWindowsReleaseAssets", () => {
  it("renames Setup and Portable to versioned filenames and keeps assets.win.json in sync", async () => {
    using dir = testWorkspace();
    const out = join(dir.path, "releases");
    await writeFiles(
      out,
      buildWindowsFiles("0.15.0", { bom: true, rollbackShape: "a".repeat(64) })
        .files
    );
    const [feedBefore, relBefore, nupkgBefore, setupBefore, portableBefore] =
      await Promise.all([
        readFile(join(out, "releases.win.json")),
        readFile(join(out, "RELEASES")),
        readFile(join(out, "LifeApp-0.15.0-full.nupkg")),
        readFile(join(out, "LifeApp-win-Setup.exe")),
        readFile(join(out, "LifeApp-win-Portable.zip")),
      ]);

    const result = await nameWindowsReleaseAssets({
      dir: out,
      version: "0.15.0",
    });
    expect(result).toStrictEqual({
      assetsFile: join(out, "assets.win.json"),
      fullName: "LifeApp-0.15.0-full.nupkg",
      portableName: "LifeApp-0.15.0-win-Portable.zip",
      setupName: "LifeApp-0.15.0-win-Setup.exe",
      version: "0.15.0",
    });
    const outFiles = await readdir(out);
    expect(outFiles.toSorted()).toStrictEqual([
      "LifeApp-0.15.0-full.nupkg",
      "LifeApp-0.15.0-win-Portable.zip",
      "LifeApp-0.15.0-win-Setup.exe",
      "RELEASES",
      "assets.win.json",
      "releases.win.json",
    ]);
    expect(await readFile(join(out, "LifeApp-0.15.0-win-Setup.exe"))).toEqual(
      setupBefore
    );
    expect(
      await readFile(join(out, "LifeApp-0.15.0-win-Portable.zip"))
    ).toEqual(portableBefore);
    expect(await readFile(join(out, "releases.win.json"))).toEqual(feedBefore);
    expect(await readFile(join(out, "RELEASES"))).toEqual(relBefore);
    expect(await readFile(join(out, "LifeApp-0.15.0-full.nupkg"))).toEqual(
      nupkgBefore
    );
    const indexText = await readFile(join(out, "assets.win.json"), "utf-8");
    expect(JSON.parse(indexText)).toStrictEqual([
      { RelativeFileName: "LifeApp-0.15.0-win-Setup.exe", Type: "Installer" },
      { RelativeFileName: "LifeApp-0.15.0-full.nupkg", Type: "Full" },
      { RelativeFileName: "LifeApp-0.15.0-win-Portable.zip", Type: "Portable" },
    ]);
  });

  it("refuses mismatches in feed version, nupkg digest, RELEASES, assets.win.json, or stray files", async () => {
    using dir = testWorkspace();
    const makeCase = async (name: string) => {
      const target = join(dir.path, name);
      await writeFiles(target, buildWindowsFiles("0.15.0").files);
      return target;
    };

    const badVer = await makeCase("bad-version");
    await expect(
      nameWindowsReleaseAssets({ dir: badVer, version: "0.16.0" })
    ).rejects.toThrow("must contain");

    const badFeed = await makeCase("bad-feed");
    const rawFeed = await readFile(join(badFeed, "releases.win.json"), "utf-8");
    await writeFile(
      join(badFeed, "releases.win.json"),
      rawFeed.replace(
        /"SHA256":"[0-9A-F]{64}"/u,
        `"SHA256":"${"0".repeat(64)}"`
      )
    );
    await expect(
      nameWindowsReleaseAssets({ dir: badFeed, version: "0.15.0" })
    ).rejects.toThrow("do not match releases.win.json");

    const badRel = await makeCase("bad-releases");
    await writeFile(
      join(badRel, "RELEASES"),
      `${"f".repeat(40)} LifeApp-0.15.0-full.nupkg 20`
    );
    await expect(
      nameWindowsReleaseAssets({ dir: badRel, version: "0.15.0" })
    ).rejects.toThrow("RELEASES SHA1");

    const badIdx = await makeCase("bad-index");
    await writeFile(
      join(badIdx, "assets.win.json"),
      JSON.stringify([
        { RelativeFileName: "LifeApp-0.15.0-win-Setup.exe", Type: "Installer" },
        { RelativeFileName: "LifeApp-0.15.0-full.nupkg", Type: "Full" },
        { RelativeFileName: "LifeApp-win-Portable.zip", Type: "Portable" },
      ])
    );
    await expect(
      nameWindowsReleaseAssets({ dir: badIdx, version: "0.15.0" })
    ).rejects.toThrow("Setup/Portable mismatch");

    const stray = await makeCase("stray");
    await writeFile(join(stray, "extra.txt"), "stray");
    await expect(
      nameWindowsReleaseAssets({ dir: stray, version: "0.15.0" })
    ).rejects.toThrow("must contain");
  });
});

describe("carryReleaseAssets", () => {
  it("carries legacy unversioned Windows files byte-for-byte with gh release create labels", async () => {
    using dir = testWorkspace();
    const dist = join(dir.path, "dist");
    const keys = await makeKeyPair();
    const prev = await makeSyntheticRelease({
      labels: {
        "LifeApp-win-Portable.zip": "LifeApp-0.14.0-win-Portable.zip",
        "LifeApp-win-Setup.exe": "LifeApp-0.14.0-win-Setup.exe",
      },
      macVersion: "0.14.0",
      sign: keys.sign,
      tag: "v0.14.0",
      winVersion: "0.14.0",
    });
    await writeFreshMac(dist, "0.15.0");

    const result = await carryReleaseAssets({
      distDir: dist,
      github: prev.client,
      macResult: "success",
      previousTag: "v0.14.0",
      repo: REPO,
      sparkleKey: keys.publicKeyBase64,
      version: "0.15.0",
      windowsResult: "skipped",
    });
    expect(result.carriedMac).toBe(false);
    expect(result.carriedWindows).toBe(true);
    expect(result.windowsVersion).toBe("0.14.0");
    expect(prev.downloads.toSorted()).toStrictEqual([
      "LifeApp-0.14.0-full.nupkg",
      "LifeApp-win-Portable.zip",
      "LifeApp-win-Setup.exe",
      "RELEASES",
      "assets.win.json",
      "releases.win.json",
    ]);
    const copied = await Promise.all(
      prev.downloads.map(async (name) => ({
        bytes: await readFile(join(dist, "windows", name)),
        name,
      }))
    );
    for (const { bytes, name } of copied) {
      expect(bytes).toEqual(prev.files.get(name) ?? Buffer.alloc(0));
    }
    const manifestText = await readFile(result.manifestPath, "utf-8");
    expect(manifestText.trim().split("\n")).toStrictEqual([
      join(dist, "Life-0.15.0.zip"),
      join(dist, "Life-0.15.0.dmg"),
      join(dist, "updates", "appcast.xml"),
      join(dist, "windows", "LifeApp-0.14.0-full.nupkg"),
      `${join(dist, "windows", "LifeApp-win-Portable.zip")}#LifeApp-0.14.0-win-Portable.zip`,
      `${join(dist, "windows", "LifeApp-win-Setup.exe")}#LifeApp-0.14.0-win-Setup.exe`,
      join(dist, "windows", "RELEASES"),
      join(dist, "windows", "assets.win.json"),
      join(dist, "windows", "releases.win.json"),
    ]);
  });

  it("a small Mac download ships beside its feed, whole and signed, or nothing ships", async () => {
    using dir = testWorkspace();
    const keys = await makeKeyPair();
    const delta = await makeDelta("1.9.0", "1.8.0", keys.sign);
    const ship = async (
      name: string,
      files: Record<string, Uint8Array | string>
    ) => {
      const distDir = join(dir.path, name, "dist");
      await writeFreshMac(distDir, "1.9.0");
      await writeFiles(join(distDir, "updates"), files);
      await writeFreshWindows(distDir, "1.9.0");
      const { assetArgs } = await carryReleaseAssets({
        distDir,
        macResult: "success",
        repo: REPO,
        sparkleKey: keys.publicKeyBase64,
        version: "1.9.0",
        windowsResult: "success",
      });
      return { assetArgs, distDir };
    };
    expect(isMacDelta(`updates/${delta.name}`, "1.9.0")).toBe(true);
    for (const other of [delta.name, "updates/Life1.8.0-1.7.0.delta"]) {
      expect(isMacDelta(other, "1.9.0")).toBe(false);
    }
    const feed = `<rss>${delta.xml}</rss>`;
    const { assetArgs, distDir } = await ship("whole", {
      "appcast.xml": feed,
      [delta.name]: delta.bytes,
    });
    expect(assetArgs).toHaveLength(10);
    expect(assetArgs[3]).toBe(join(distDir, "updates", delta.name));

    await expect(ship("missing", { "appcast.xml": feed })).rejects.toThrow(
      "must contain"
    );
    await expect(ship("unlisted", { [delta.name]: "x" })).rejects.toThrow(
      "must contain"
    );
    const changed = Buffer.from(delta.bytes);
    changed[0] = 0;
    await expect(
      ship("changed", { "appcast.xml": feed, [delta.name]: changed })
    ).rejects.toThrow("is not the file appcast.xml signs");
    await expect(
      ship("elsewhere", {
        "appcast.xml": feed.replace("https://github.com", "https://evil.test"),
        [delta.name]: delta.bytes,
      })
    ).rejects.toThrow("small download invalid");
  });

  it("an unchanged Mac carries its small download too", async () => {
    using dir = testWorkspace();
    const keys = await makeKeyPair();
    const delta = await makeDelta("1.8.0", "1.7.0", keys.sign);
    const prev = await makeSyntheticRelease({
      appcastExtra: delta.xml,
      macVersion: "1.8.0",
      sign: keys.sign,
      tag: "v1.8.0",
      winVersion: "1.8.0",
    });
    prev.files.set(delta.name, delta.bytes);
    prev.release.assets.push({
      browser_download_url: `https://github.com/${REPO}/releases/download/v1.8.0/${delta.name}`,
      digest: `sha256:${sha256Of(delta.bytes)}`,
      id: 1,
      label: "",
      name: delta.name,
      size: delta.bytes.byteLength,
      state: "uploaded",
    });
    const distDir = join(dir.path, "dist");
    await writeFreshWindows(distDir, "1.9.0");
    const { assetArgs } = await carryReleaseAssets({
      distDir,
      github: prev.client,
      macResult: "skipped",
      previousTag: "v1.8.0",
      repo: REPO,
      sparkleKey: keys.publicKeyBase64,
      version: "1.9.0",
      windowsResult: "success",
    });
    expect(assetArgs).toContain(join(distDir, "updates", delta.name));
    expect(await readFile(join(distDir, "updates", delta.name))).toEqual(
      delta.bytes
    );
  });

  it("a release of the host alone carries the previous Android file beside its marker, or neither", async () => {
    using dir = testWorkspace();
    const keys = await makeKeyPair();
    const prev = await makeSyntheticRelease({
      macVersion: "1.8.0",
      sign: keys.sign,
      tag: "v1.8.0",
      winVersion: "1.8.0",
    });
    const carry = async (name: string) => {
      const distDir = join(dir.path, name, "dist");
      await writeFreshMac(distDir, "1.9.0");
      await writeFreshWindows(distDir, "1.9.0");
      const { assetArgs } = await carryReleaseAssets({
        carryAndroid: true,
        distDir,
        github: prev.client,
        macResult: "success",
        previousTag: "v1.8.0",
        repo: REPO,
        sparkleKey: keys.publicKeyBase64,
        version: "1.9.0",
        windowsResult: "success",
      });
      return { assetArgs, distDir };
    };
    // Its Android job had failed: the desktops still ship.
    expect((await carry("none")).assetArgs).toHaveLength(9);

    const apk = enc("signed-apk");
    const asset = {
      browser_download_url: `https://github.com/${REPO}/releases/download/v1.8.0/Life.apk`,
      digest: `sha256:${sha256Of(apk)}`,
      id: 1,
      label: "",
      name: "Life.apk",
      size: apk.byteLength,
      state: "uploaded",
    };
    prev.files.set("Life.apk", apk);
    prev.release.assets.push(asset);
    const { assetArgs, distDir } = await carry("carried");
    expect(assetArgs).toHaveLength(11);
    expect(assetArgs.slice(-2)).toEqual([
      join(distDir, "Life.apk"),
      join(distDir, "Life.apk.unchanged"),
    ]);
    expect(await readFile(join(distDir, "Life.apk"))).toEqual(apk);
    expect(
      (await readFile(join(distDir, "Life.apk.unchanged"))).byteLength
    ).toBeGreaterThan(0);

    asset.digest = `sha256:${"0".repeat(64)}`;
    await expect(carry("tampered")).rejects.toThrow("does not match");
  });

  it("carries versioned Windows, skipped Mac, chained phone-only skips, and fresh-both cleanly", async () => {
    using dir = testWorkspace();
    const keys = await makeKeyPair();

    const distVer = join(dir.path, "ver", "dist");
    const prevVer = await makeSyntheticRelease({
      macVersion: "0.15.0",
      sign: keys.sign,
      tag: "v0.15.0",
      winNotes: "Windows fixes",
      winVersion: "0.15.0",
      winVersioned: true,
    });
    await writeFreshMac(distVer, "0.16.0");
    const resVer = await carryReleaseAssets({
      distDir: distVer,
      github: prevVer.client,
      macResult: "success",
      previousTag: "v0.15.0",
      repo: REPO,
      sparkleKey: keys.publicKeyBase64,
      version: "0.16.0",
      windowsResult: "skipped",
    });
    expect(resVer.assetArgs.some((arg) => arg.includes("#"))).toBe(false);
    expect(
      await readFile(join(distVer, "windows", "releases.win.json"))
    ).toEqual(prevVer.files.get("releases.win.json") ?? Buffer.alloc(0));

    const distMac = join(dir.path, "mac-skip", "dist");
    const prevMac = await makeSyntheticRelease({
      appcastExtra: `<sparkle:rollbackShape>${"c".repeat(64)}</sparkle:rollbackShape><description sparkle:format="plain-text">Old notes</description>`,
      macVersion: "0.14.0",
      sign: keys.sign,
      tag: "v0.14.0",
      winVersion: "0.14.0",
    });
    await writeFreshWindows(distMac, "0.15.0", true);
    const resMac = await carryReleaseAssets({
      distDir: distMac,
      github: prevMac.client,
      macResult: "skipped",
      previousTag: "v0.14.0",
      repo: REPO,
      sparkleKey: keys.publicKeyBase64,
      version: "0.15.0",
      windowsResult: "success",
    });
    expect(resMac.carriedMac).toBe(true);
    expect(resMac.carriedWindows).toBe(false);
    expect(await readFile(join(distMac, "updates", "appcast.xml"))).toEqual(
      prevMac.files.get("appcast.xml") ?? Buffer.alloc(0)
    );

    const distPhone = join(dir.path, "phone-only", "dist");
    const prevChained = await makeSyntheticRelease({
      labels: {
        "LifeApp-win-Portable.zip": "LifeApp-0.14.0-win-Portable.zip",
        "LifeApp-win-Setup.exe": "LifeApp-0.14.0-win-Setup.exe",
      },
      macVersion: "0.14.0",
      sign: keys.sign,
      tag: "v0.15.0",
      winVersion: "0.14.0",
    });
    const resPhone = await carryReleaseAssets({
      distDir: distPhone,
      github: prevChained.client,
      macResult: "skipped",
      previousTag: "v0.15.0",
      repo: REPO,
      sparkleKey: keys.publicKeyBase64,
      version: "0.16.0",
      windowsResult: "skipped",
    });
    expect(resPhone.macVersion).toBe("0.14.0");
    expect(resPhone.windowsVersion).toBe("0.14.0");
    expect(resPhone.assetArgs).toHaveLength(9);

    const distBoth = join(dir.path, "both-fresh", "dist");
    await writeFreshMac(distBoth, "0.15.0");
    await writeFreshWindows(distBoth, "0.15.0", true);
    const unused: GitHubReleaseClient = {
      downloadAsset: async () => {
        await Promise.resolve();
        throw new Error("should not download");
      },
      readRelease: async () => {
        await Promise.resolve();
        throw new Error("should not query");
      },
    };
    const resBoth = await carryReleaseAssets({
      distDir: distBoth,
      github: unused,
      macResult: "success",
      version: "0.15.0",
      windowsResult: "success",
    });
    expect(resBoth.carriedMac).toBe(false);
    expect(resBoth.carriedWindows).toBe(false);
    expect(resBoth.assetArgs).toHaveLength(9);
  });

  it("refuses tampered bytes, bad signatures, missing assets, non-public tags, and mismatches without dirtying dist", async () => {
    using dir = testWorkspace();
    const keys = await makeKeyPair();
    const otherKeys = await makeKeyPair();
    type Rel = Awaited<ReturnType<typeof makeSyntheticRelease>>;
    const freshPrev = async (
      overrides: Partial<Parameters<typeof makeSyntheticRelease>[0]> = {}
    ) =>
      await makeSyntheticRelease({
        macVersion: "0.14.0",
        sign: keys.sign,
        tag: "v0.14.0",
        winVersion: "0.14.0",
        ...overrides,
      });
    const setAsset = (r: Rel, name: string, bytes: Buffer<ArrayBuffer>) => {
      r.files.set(name, bytes);
      const a = r.release.assets.find((x) => x.name === name);
      if (a) {
        a.size = bytes.byteLength;
        a.digest = `sha256:${sha256Of(bytes)}`;
      }
    };
    const runBad = async (
      name: string,
      pattern: string,
      mutate?: (r: Rel) => void,
      relOpts: Partial<Parameters<typeof makeSyntheticRelease>[0]> = {},
      carryOpts: Partial<CarryOptions> = {}
    ) => {
      const r = await freshPrev(relOpts);
      mutate?.(r);
      const distDir = carryOpts.distDir ?? join(dir.path, name, "dist");
      await expect(
        carryReleaseAssets({
          distDir,
          github: r.client,
          macResult: "skipped",
          previousTag: "v0.14.0",
          repo: REPO,
          sparkleKey: keys.publicKeyBase64,
          version: "0.15.0",
          windowsResult: "skipped",
          ...carryOpts,
        })
      ).rejects.toThrow(pattern);
      return distDir;
    };

    const badDirs = await Promise.all([
      runBad("draft", "published public release", (r) => {
        r.release.draft = true;
      }),
      runBad("tampered-size", "size mismatch", (r) => {
        r.files.set("Life-0.14.0.dmg", enc("tampered-dmg-0.14"));
      }),
      runBad("tampered-sha", "does not match release digest", (r) => {
        r.files.set("Life-0.14.0.dmg", enc("XXX-dmg-0.14.0"));
      }),
      runBad("wrong-sig", "Sparkle EdDSA signature verification", undefined, {
        sign: otherKeys.sign,
      }),
      runBad(
        "bad-url",
        "enclosure URL mismatch",
        (r) => {
          for (const a of r.release.assets) {
            a.browser_download_url = `https://github.com/${REPO}/releases/download/v0.14.0/${a.name}`;
          }
        },
        { repo: "evil-org/life" }
      ),
      runBad("missing-rel", 'missing "RELEASES"', (r) => {
        r.release.assets = r.release.assets.filter(
          (a) => a.name !== "RELEASES"
        );
      }),
      runBad("bad-label", 'label "LifeApp-0.13.0-win-Setup.exe"', undefined, {
        labels: { "LifeApp-win-Setup.exe": "LifeApp-0.13.0-win-Setup.exe" },
      }),
      runBad("no-digest", "missing sha256 digest", (r) => {
        const a = r.release.assets.find((x) => x.name === "Life-0.14.0.dmg");
        if (a) {
          a.digest = "";
        }
      }),
      runBad("same-tag", "strictly older", undefined, undefined, {
        previousTag: "v0.15.0",
      }),
      runBad("mixed-idx", "Setup/Portable mismatch", (r) => {
        setAsset(
          r,
          "assets.win.json",
          enc(
            JSON.stringify([
              {
                RelativeFileName: "LifeApp-0.14.0-win-Setup.exe",
                Type: "Installer",
              },
              { RelativeFileName: "LifeApp-0.14.0-full.nupkg", Type: "Full" },
              {
                RelativeFileName: "LifeApp-win-Portable.zip",
                Type: "Portable",
              },
            ])
          )
        );
      }),
      runBad("bad-win-rel", "RELEASES SHA1", (r) => {
        const sz = r.files.get("LifeApp-0.14.0-full.nupkg")?.byteLength ?? 1;
        setAsset(
          r,
          "RELEASES",
          enc(`${"0".repeat(40)} LifeApp-0.14.0-full.nupkg ${sz}`)
        );
      }),
      runBad("newer-emb", "newer than previous release", undefined, {
        macVersion: "0.14.1",
      }),
      runBad("extra-mac", "Ambiguous Mac assets", (r) => {
        const extra = enc("extra");
        r.release.assets.push({
          browser_download_url: `https://github.com/${REPO}/releases/download/v0.14.0/Life-0.13.0.zip`,
          digest: `sha256:${sha256Of(extra)}`,
          id: 999,
          label: "",
          name: "Life-0.13.0.zip",
          size: extra.byteLength,
          state: "uploaded",
        });
      }),
      runBad("unuploaded", "is not uploaded", (r) => {
        const a = r.release.assets.find(
          (x) => x.name === "LifeApp-win-Setup.exe"
        );
        if (a) {
          a.state = "starter";
        }
      }),
      runBad("bad-host", "unexpected download URL", (r) => {
        const a = r.release.assets.find((x) => x.name === "appcast.xml");
        if (a) {
          a.browser_download_url =
            "https://evil.example.test/releases/download/v0.14.0/appcast.xml";
        }
      }),
    ]);
    expect([existsSync(badDirs[1]), existsSync(badDirs[5])]).toStrictEqual([
      false,
      false,
    ]);

    const preexistingDist = join(dir.path, "preexisting", "dist");
    await writeFreshMac(preexistingDist, "0.15.0");
    await runBad(
      "preexisting",
      "already contains Mac archives",
      undefined,
      undefined,
      { distDir: preexistingDist }
    );

    const unnamedDist = join(dir.path, "unnamed-win", "dist");
    await writeFreshMac(unnamedDist, "0.15.0");
    await writeFreshWindows(unnamedDist, "0.15.0", false);
    await expect(
      carryReleaseAssets({
        distDir: unnamedDist,
        macResult: "success",
        version: "0.15.0",
        windowsResult: "success",
      })
    ).rejects.toThrow("must contain");
  });
});

describe("release-assets CLI", () => {
  it("runs name-windows and carry end-to-end with a fake gh binary", async () => {
    using dir = testWorkspace();
    const winDir = join(dir.path, "win-fresh");
    await writeFiles(winDir, buildWindowsFiles("0.15.0").files);

    const named = await runCli([
      "name-windows",
      "--dir",
      winDir,
      "--version",
      "0.15.0",
    ]);
    expect(named.code, named.stderr).toBe(0);
    expect(named.stdout).toContain("LifeApp-0.15.0-win-Setup.exe");

    const dist = join(dir.path, "dist");
    await writeFreshMac(dist, "0.15.0");
    const fixtureDir = join(dir.path, "gh-fixture");
    const binDir = join(dir.path, "bin");
    await mkdir(fixtureDir, { recursive: true });
    await mkdir(binDir, { recursive: true });

    const keys = await makeKeyPair();
    const prev = await makeSyntheticRelease({
      labels: {
        "LifeApp-win-Portable.zip": "LifeApp-0.14.0-win-Portable.zip",
        "LifeApp-win-Setup.exe": "LifeApp-0.14.0-win-Setup.exe",
      },
      macVersion: "0.14.0",
      sign: keys.sign,
      tag: "v0.14.0",
      winVersion: "0.14.0",
    });
    await writeFile(
      join(fixtureDir, "release.json"),
      JSON.stringify(prev.release)
    );
    await Promise.all(
      [...prev.files.entries()].map(async ([name, bytes]) => {
        await writeFile(join(fixtureDir, name), bytes);
      })
    );

    const fakeGh = join(binDir, "gh");
    await writeFile(
      fakeGh,
      [
        "#!/bin/sh",
        "set -eu",
        `FIXTURE="${fixtureDir}"`,
        'if [ "$1" = "api" ]; then cat "$FIXTURE/release.json"; exit 0; fi',
        'if [ "$1" = "release" ] && [ "$2" = "download" ]; then',
        '  pattern=""; out=""; shift 2',
        "  while [ $# -gt 0 ]; do",
        '    case "$1" in -p|--pattern) pattern="$2"; shift 2 ;; -O|--output) out="$2"; shift 2 ;; *) shift ;; esac',
        "  done",
        '  cp "$FIXTURE/$pattern" "$out"; exit 0',
        "fi",
        "exit 1",
        "",
      ].join("\n")
    );
    await chmod(fakeGh, 0o755);

    const manifest = join(dir.path, "release-assets.txt");
    const carried = await runCli(
      ["carry", "--dist", dist, "--manifest", manifest],
      {
        ...process.env,
        GITHUB_REPOSITORY: REPO,
        GH_TOKEN: "test-token",
        LIFE_VERSION: "0.15.0",
        MAC_RESULT: "success",
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        PREVIOUS_TAG: "v0.14.0",
        WINDOWS_RESULT: "skipped",
      }
    );
    expect(carried.code, carried.stderr).toBe(0);
    expect(carried.stdout).toContain("windows=carried v0.14.0");
    const manifestText = await readFile(manifest, "utf-8");
    expect(manifestText).toContain("#LifeApp-0.14.0-win-Setup.exe");
    expect(manifestText).toContain("#LifeApp-0.14.0-win-Portable.zip");

    const missingToken = await runCli(
      ["carry", "--dist", join(dir.path, "d2")],
      {
        GITHUB_REPOSITORY: REPO,
        LIFE_VERSION: "0.15.0",
        MAC_RESULT: "skipped",
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        PREVIOUS_TAG: "v0.14.0",
        WINDOWS_RESULT: "skipped",
      }
    );
    expect(missingToken.code).not.toBe(0);
    expect(missingToken.stderr).toContain("GH_TOKEN");
  });

  it("imports cleanly under bun --no-install in a clean directory with no node_modules", async () => {
    const cleanRoot = await mkdtemp(join(tmpdir(), "life-release-assets-"));
    try {
      const releaseDir = join(cleanRoot, "scripts/release");
      const sharedDir = join(cleanRoot, "scripts/shared");
      await mkdir(releaseDir, { recursive: true });
      await mkdir(sharedDir, { recursive: true });
      const repoScripts = join(import.meta.dir, "..");
      const releaseFiles = (await readdir(join(repoScripts, "release"))).filter(
        (name: string): boolean => name.endsWith(".ts")
      );
      await Promise.all([
        ...releaseFiles.map((name: string) =>
          copyFile(join(repoScripts, "release", name), join(releaseDir, name))
        ),
        copyFile(
          join(repoScripts, "shared/script-cli.ts"),
          join(sharedDir, "script-cli.ts")
        ),
      ]);
      const res = Bun.spawnSync(
        [
          process.execPath,
          "--no-install",
          "-e",
          "await import('./scripts/release/release-assets.ts')",
        ],
        { cwd: cleanRoot, stderr: "pipe", stdout: "pipe" }
      );
      expect(res.exitCode, new TextDecoder().decode(res.stderr)).toBe(0);
    } finally {
      await rm(cleanRoot, { force: true, recursive: true });
    }
  });
});
