import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { parseScriptArgs } from "../shared/script-cli";
import { isSignedBy, sparklePublicKey } from "./sparkle-signature";

// Selective desktop release asset naming and carry-forward.
// Zero external deps (publish runs without `bun install`); uses `gh` alone (no new hosts).

const { dirname, join, resolve } = path;
const PKG = "LifeApp";
const VER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const NAME_RE = /^[A-Za-z0-9._-]+$/u;
const SHA256_RE = /^[0-9a-f]{64}$/iu;
const SHA1_RE = /^[0-9a-f]{40}$/iu;
const DIGEST_RE = /^sha256:(?<hex>[0-9a-f]{64})$/iu;
const POS_INT_RE = /^[1-9]\d*$/u;
const MAC_ARCHIVE = /^Life-.*\.(?:zip|dmg)$/u;
const WIN_BINARY = /^(?:.*\.nupkg|LifeApp.*(?:Setup\.exe|Portable\.zip))$/u;
const RAW_SETUP = `${PKG}-win-Setup.exe`;
const RAW_PORTABLE = `${PKG}-win-Portable.zip`;
/** Life.apk in a release that ships the host alone is an earlier one's: `android-version.ts` steps back past this marker. */
const ANDROID_FILE = "Life.apk";
const ANDROID_UNCHANGED = "Life.apk.unchanged";
const WIN_META = ["assets.win.json", "releases.win.json", "RELEASES"] as const;

export type PlatformResult = "success" | "skipped";

export interface GitHubReleaseClient {
  downloadAsset: (
    repo: string,
    tag: string,
    name: string,
    dest: string
  ) => Promise<void>;
  readRelease: (repo: string, tag: string) => Promise<unknown>;
}

export interface CarryOptions {
  /** The release ships the host alone. */
  carryAndroid?: boolean;
  distDir: string;
  github?: GitHubReleaseClient;
  ghToken?: string;
  macResult: PlatformResult;
  manifestPath?: string;
  previousTag?: string;
  repo?: string;
  sparkleKey?: string;
  version: string;
  windowsResult: PlatformResult;
}

interface ReleaseAsset {
  digest: string;
  label: string;
  name: string;
  size: number;
}

interface CarryCtx {
  assets: Map<string, ReleaseAsset>;
  client: GitHubReleaseClient;
  prevVer: string;
  repo: string;
  sparkleKey: string;
  stageDir: string;
  tag: string;
  version: string;
}

const check = (ok: boolean, msg: string) => {
  if (!ok) {
    throw new Error(msg);
  }
};
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isPosInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;
const onEnoent = <T>(error: unknown, fallback: T): T => {
  if (isRec(error) && error.code === "ENOENT") {
    return fallback;
  }
  throw error;
};
const lstatOrNull = async (p: string) =>
  await lstat(p).catch((error: unknown) => onEnoent(error, null));
const readdirOrEmpty = async (d: string) =>
  await readdir(d).catch((error: unknown) => onEnoent(error, [] as string[]));
const setupOf = (v: string) => `${PKG}-${v}-win-Setup.exe`;
const portableOf = (v: string) => `${PKG}-${v}-win-Portable.zip`;
const fullOf = (v: string) => `${PKG}-${v}-full.nupkg`;

export const expectedPlatformArtifactFiles = (
  platform: "android" | "mac" | "windows",
  version: string
): readonly string[] => {
  if (platform === "mac") {
    return [
      `Life-${version}.zip`,
      `Life-${version}.dmg`,
      "updates/appcast.xml",
    ];
  }
  if (platform === "windows") {
    return [RAW_SETUP, RAW_PORTABLE, fullOf(version), ...WIN_META];
  }
  return ["Life.apk"];
};
/** What changed since one earlier version, `mac-delta.ts`'s file beside the feed: a release has one at most. */
export const isMacDelta = (file: string, version: string) =>
  /^updates\/Life(?<to>\d+\.\d+\.\d+)-\d+\.\d+\.\d+\.delta$/u.exec(file)?.groups
    ?.to === version;
const isSafeName = (n: string) => NAME_RE.test(n) && !n.includes("..");
const withLabel = (f: string, l?: string) =>
  l === undefined ? f : `${f}#${l}`;
const xmlAttr = (tag: string, name: string) =>
  new RegExp(`\\b${name}="(?<val>[^"]+)"`, "u").exec(tag)?.groups?.val?.trim();
const hashMatches = (
  h: { sha1: string; sha256: string; size: number },
  m: { sha1: string; sha256: string; size: number }
) => h.size === m.size && h.sha256 === m.sha256 && h.sha1 === m.sha1;
const xmlEl = (s: string, tag: string) => [
  ...s.matchAll(new RegExp(`<${tag}>(?<val>[^<]+)<\\/${tag}>`, "gu")),
];
const urlOk = (actual: string, repo: string, suffix: string) => {
  const want = `https://github.com/${repo}/releases/download${suffix}`;
  return actual.toLowerCase() === want.toLowerCase() && actual.endsWith(suffix);
};

const parseJson = (raw: string, label: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error });
  }
};

const hashFile = async (p: string) => {
  const [sha256, sha1] = [
    new Bun.CryptoHasher("sha256"),
    new Bun.CryptoHasher("sha1"),
  ];
  let size = 0;
  for await (const chunk of Bun.file(p).stream()) {
    size += chunk.byteLength;
    sha256.update(chunk);
    sha1.update(chunk);
  }
  return { sha1: sha1.digest("hex"), sha256: sha256.digest("hex"), size };
};

const checkFile = async (p: string, label: string) => {
  const info = await lstatOrNull(p);
  const ok =
    info !== null && !info.isSymbolicLink() && info.isFile() && info.size > 0;
  check(ok, `Missing or invalid file: ${label}`);
};

const checkExactFiles = async (dir: string, expected: readonly string[]) => {
  const raw = await readdir(dir);
  const [entries, wanted] = [raw.toSorted(), [...expected].toSorted()];
  check(
    entries.length === wanted.length &&
      entries.every((n, i) => n === wanted[i]),
    `${dir} must contain [${wanted.join(", ")}]`
  );
  await Promise.all(
    wanted.map(async (n) => {
      await checkFile(join(dir, n), n);
    })
  );
};

const parseWindowsFeed = (feedJson: string, expectedVer?: string) => {
  const parsed = parseJson(feedJson, "releases.win.json");
  const list =
    isRec(parsed) && Array.isArray(parsed.Assets) ? parsed.Assets : [];
  const entry: unknown = list.length === 1 ? list[0] : null;
  if (!isRec(entry)) {
    throw new Error("releases.win.json must contain 1 asset");
  }
  const { FileName, PackageId, SHA1, SHA256, Size, Type, Version } = entry;
  const ok =
    PackageId === PKG &&
    Type === "Full" &&
    isStr(Version) &&
    VER_RE.test(Version) &&
    (expectedVer === undefined || Version === expectedVer) &&
    FileName === fullOf(Version) &&
    isStr(SHA256) &&
    SHA256_RE.test(SHA256) &&
    isStr(SHA1) &&
    SHA1_RE.test(SHA1) &&
    isPosInt(Size);
  if (!ok) {
    throw new Error("releases.win.json Full asset invalid");
  }
  return {
    fileName: FileName,
    sha1: SHA1.toLowerCase(),
    sha256: SHA256.toLowerCase(),
    size: Size,
    version: Version,
  };
};

const checkReleasesFile = (
  text: string,
  full: ReturnType<typeof parseWindowsFeed>
) => {
  const lines = text
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .filter(Boolean);
  const parts = lines.length === 1 ? (lines[0] ?? "").split(" ") : [];
  const [sha1 = "", file = "", sz = ""] = parts;
  check(
    parts.length === 3 &&
      SHA1_RE.test(sha1) &&
      sha1.toLowerCase() === full.sha1,
    `RELEASES SHA1 mismatch: "${sha1}"`
  );
  check(
    file === full.fileName && POS_INT_RE.test(sz) && Number(sz) === full.size,
    "RELEASES file or size mismatch"
  );
};

type AssetIndexEntry = Record<string, unknown> & {
  RelativeFileName: string;
  Type: string;
};

const parseIndexEntry = (raw: unknown): AssetIndexEntry => {
  if (
    !isRec(raw) ||
    !isStr(raw.Type) ||
    !isStr(raw.RelativeFileName) ||
    !isSafeName(raw.RelativeFileName)
  ) {
    throw new Error("Invalid assets.win.json entry");
  }
  return { ...raw, RelativeFileName: raw.RelativeFileName, Type: raw.Type };
};

const parseWindowsAssetIndex = (
  json: string,
  ver: string,
  mode: "unversioned-only" | "versioned-only" | "either"
) => {
  const parsed = parseJson(json, "assets.win.json");
  if (!Array.isArray(parsed) || parsed.length !== 3) {
    throw new Error("assets.win.json must have 3 entries");
  }
  const entries = parsed.map(parseIndexEntry);
  const byType = new Map(entries.map((e) => [e.Type, e.RelativeFileName]));
  const [fullName, setupName, portableName] = [
    byType.get("Full"),
    byType.get("Installer"),
    byType.get("Portable"),
  ];
  if (
    byType.size !== 3 ||
    fullName !== fullOf(ver) ||
    setupName === undefined ||
    portableName === undefined
  ) {
    throw new Error("assets.win.json missing or mismatched entries");
  }
  const isVersioned =
    setupName === setupOf(ver) && portableName === portableOf(ver);
  const isUnversioned =
    setupName === RAW_SETUP && portableName === RAW_PORTABLE;
  const ok =
    (mode === "unversioned-only" && isUnversioned) ||
    (mode === "versioned-only" && isVersioned) ||
    (mode === "either" && (isVersioned || isUnversioned));
  check(ok, `assets.win.json Setup/Portable mismatch (${mode})`);
  return { entries, fullName, isVersioned, portableName, setupName };
};

const readWindowsMeta = async (
  dir: string,
  mode: "unversioned-only" | "versioned-only" | "either",
  expectedVer?: string
) => {
  const [feedText, relText, assetsText] = await Promise.all([
    readFile(join(dir, "releases.win.json"), "utf-8"),
    readFile(join(dir, "RELEASES"), "utf-8"),
    readFile(join(dir, "assets.win.json"), "utf-8"),
  ]);
  const fullMeta = parseWindowsFeed(feedText, expectedVer);
  checkReleasesFile(relText, fullMeta);
  return {
    fullMeta,
    index: parseWindowsAssetIndex(assetsText, fullMeta.version, mode),
  };
};

const parseAppcastVersion = (item: string, enc: string): string => {
  const vers = xmlEl(item, "sparkle:version");
  const shorts = xmlEl(item, "sparkle:shortVersionString");
  check(
    vers.length <= 1 && shorts.length <= 1,
    "appcast.xml duplicate version"
  );
  const el = vers[0]?.groups?.val?.trim();
  const attr = xmlAttr(enc, "sparkle:version");
  const ver = el ?? attr ?? "";
  const same = el === undefined || attr === undefined || el === attr;
  check(same && VER_RE.test(ver), `appcast.xml invalid version "${ver}"`);
  const s1 = shorts[0]?.groups?.val?.trim();
  const s2 = xmlAttr(enc, "sparkle:shortVersionString");
  const shortOk =
    (s1 === undefined || s1 === ver) && (s2 === undefined || s2 === ver);
  check(shortOk, "appcast.xml shortVersionString mismatch");
  return ver;
};

const parseAppcast = (xml: string, repo: string) => {
  const items = [...xml.matchAll(/<item\b[^>]*>[\s\S]*?<\/item>/gu)];
  const hasRoot = xml.includes("xmlns:sparkle=") && xml.includes("<channel>");
  check(hasRoot && items.length === 1, "appcast.xml missing Sparkle item");
  const main = (items[0]?.[0] ?? "").replaceAll(
    /<sparkle:deltas\b[^>]*>[\s\S]*?<\/sparkle:deltas>/gu,
    ""
  );
  const encs = [...main.matchAll(/<enclosure\b[^>]*\/?>/gu)];
  const hasExt = /<sparkle:(?:fullR|r)eleaseNotesLink\b/u.test(main);
  check(!hasExt && encs.length === 1, "appcast.xml enclosure invalid");
  const enc = encs[0]?.[0] ?? "";
  const version = parseAppcastVersion(main, enc);
  const url = xmlAttr(enc, "url") ?? "";
  const suffix = `/v${version}/Life-${version}.zip`;
  check(
    urlOk(url, repo, suffix),
    `appcast.xml enclosure URL mismatch: "${url}"`
  );
  const lenRaw = xmlAttr(enc, "length") ?? "";
  const edSignature = xmlAttr(enc, "sparkle:edSignature") ?? "";
  check(
    POS_INT_RE.test(lenRaw) && edSignature !== "",
    "appcast.xml missing length/edSignature"
  );
  return { edSignature, enclosureLength: Number(lenRaw), version };
};

/** The feed's small downloads, by file name. */
const parseMacDeltas = (xml: string, repo: string, version: string) =>
  [
    ...xml.matchAll(
      /<sparkle:deltas\b[^>]*>(?<list>[\s\S]*?)<\/sparkle:deltas>/gu
    ),
  ]
    .flatMap((m) => [
      ...(m.groups?.list ?? "").matchAll(/<enclosure\b[^>]*\/?>/gu),
    ])
    .map(([tag]) => {
      const name = `Life${version}-${xmlAttr(tag, "sparkle:deltaFrom") ?? ""}.delta`;
      const [url, length] = [xmlAttr(tag, "url"), xmlAttr(tag, "length")];
      check(
        isMacDelta(`updates/${name}`, version) &&
          urlOk(url ?? "", repo, `/v${version}/${name}`) &&
          POS_INT_RE.test(length ?? ""),
        `appcast.xml small download invalid: "${url ?? ""}"`
      );
      return {
        edSignature: xmlAttr(tag, "sparkle:edSignature") ?? "",
        length: Number(length),
        name,
      };
    });

/** The small downloads beside the feed are the ones it names, whole and signed. Gives their names. */
const checkMacDeltas = async (
  dist: string,
  repo: string,
  version: string,
  sparkleKey: string
) => {
  const updates = join(dist, "updates");
  const deltas = parseMacDeltas(
    await readFile(join(updates, "appcast.xml"), "utf-8"),
    repo,
    version
  );
  check(deltas.length <= 1, "appcast.xml has more than one small download");
  await checkExactFiles(updates, [
    "appcast.xml",
    ...deltas.map(({ name }) => name),
  ]);
  for (const { edSignature, length, name } of deltas) {
    const bytes = await readFile(join(updates, name));
    const isWhole =
      bytes.byteLength === length &&
      (await isSignedBy(bytes, edSignature, sparkleKey).catch(() => false));
    check(isWhole, `${name} is not the file appcast.xml signs`);
  }
  return deltas.map(({ name }) => name);
};

const writeAtomic = async (filePath: string, content: string) => {
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    await writeFile(tmp, content, "utf-8");
    await rename(tmp, filePath);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
};

/** Renames fresh Windows Setup/Portable to versioned filenames and syncs assets.win.json. */
export const nameWindowsReleaseAssets = async (options: {
  dir: string;
  version: string;
}) => {
  const { dir, version } = options;
  check(VER_RE.test(version), `Invalid version "${version}"`);
  const fullName = fullOf(version);
  await checkExactFiles(dir, [
    ...expectedPlatformArtifactFiles("windows", version),
  ]);
  const [{ fullMeta: m, index }, h] = await Promise.all([
    readWindowsMeta(dir, "unversioned-only", version),
    hashFile(join(dir, fullName)),
  ]);
  check(hashMatches(h, m), `${fullName} bytes do not match releases.win.json`);
  const [setupName, portableName] = [setupOf(version), portableOf(version)];
  const map = new Map([
    ["Installer", setupName],
    ["Portable", portableName],
  ]);
  const updated = index.entries.map((e) => {
    const next = map.get(e.Type);
    return next === undefined ? e : { ...e, RelativeFileName: next };
  });
  await Promise.all([
    rename(join(dir, RAW_SETUP), join(dir, setupName)),
    rename(join(dir, RAW_PORTABLE), join(dir, portableName)),
  ]);
  const assetsFile = join(dir, "assets.win.json");
  await writeAtomic(assetsFile, JSON.stringify(updated));
  return { assetsFile, fullName, portableName, setupName, version };
};

const runGh = async (
  args: string[],
  ghToken: string,
  timeoutMs: number
): Promise<string> => {
  const child = Bun.spawn(["gh", ...args], {
    env: { ...process.env, GH_TOKEN: ghToken },
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
    windowsHide: true,
  });
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    child.kill();
  }, timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    check(!state.timedOut, `gh ${args[0] ?? ""} timed out`);
    check(
      code === 0,
      `gh ${args[0] ?? ""} failed (${code}): ${stderr.trim() || "no stderr"}`
    );
    return stdout;
  } finally {
    clearTimeout(timer);
  }
};

const createGhClient = (token = ""): GitHubReleaseClient => {
  check(token.trim() !== "", "GH_TOKEN is required to carry assets");
  return {
    downloadAsset: async (repo, tag, name, dest) => {
      check(isSafeName(name), `Unsafe asset name "${name}"`);
      const base = ["release", "download", tag, "-R", repo, "-p", name];
      await runGh([...base, "-O", dest, "--clobber"], token, 10 * 60_000);
    },
    readRelease: async (repo, tag) => {
      const raw = await runGh(
        ["api", `repos/${repo}/releases/tags/${tag}`],
        token,
        60_000
      );
      return parseJson(raw, `release ${tag}`);
    },
  };
};

const parseAssetRecord = (
  item: unknown,
  repo: string,
  tag: string
): ReleaseAsset => {
  if (!isRec(item)) {
    throw new Error("GitHub asset metadata malformed");
  }
  const { browser_download_url: url, digest, label, name, size, state } = item;
  if (
    !isStr(name) ||
    !isSafeName(name) ||
    !isStr(url) ||
    !isStr(state) ||
    !isPosInt(size)
  ) {
    throw new Error("GitHub asset metadata malformed");
  }
  check(state === "uploaded", `Asset "${name}" is not uploaded`);
  check(
    urlOk(url, repo, `/${tag}/${name}`),
    `Asset "${name}" has unexpected download URL`
  );
  return {
    digest: isStr(digest) ? digest : "",
    label: isStr(label) ? label.trim() : "",
    name,
    size,
  };
};

const validatePublishedRelease = (raw: unknown, repo: string, tag: string) => {
  if (
    !isRec(raw) ||
    raw.tag_name !== tag ||
    raw.draft !== false ||
    raw.prerelease !== false ||
    !isStr(raw.published_at) ||
    raw.published_at === "" ||
    !Array.isArray(raw.assets)
  ) {
    throw new Error(
      `Previous release ${tag} must be a published public release`
    );
  }
  const byName = new Map<string, ReleaseAsset>();
  for (const item of raw.assets) {
    const asset = parseAssetRecord(item, repo, tag);
    check(!byName.has(asset.name), `Duplicate asset "${asset.name}"`);
    byName.set(asset.name, asset);
  }
  return byName;
};

const sha256OfAsset = (a: ReleaseAsset): string => {
  const hex = DIGEST_RE.exec(a.digest)?.groups?.hex;
  if (hex === undefined) {
    throw new Error(`Asset "${a.name}" missing sha256 digest`);
  }
  return hex.toLowerCase();
};

const requireAsset = (ctx: CarryCtx, name: string): ReleaseAsset => {
  const found = ctx.assets.get(name);
  if (found === undefined) {
    throw new Error(`Previous release ${ctx.tag} missing "${name}"`);
  }
  return found;
};

const checkOrder = (ctx: CarryCtx, carried: string, platform: string) => {
  check(
    Bun.semver.order(carried, ctx.prevVer) <= 0,
    `Carried ${platform} ${carried} is newer than previous release v${ctx.prevVer}`
  );
  check(
    Bun.semver.order(carried, ctx.version) < 0,
    `Carried ${platform} ${carried} must be older than ${ctx.version}`
  );
};

const dlVerified = async (ctx: CarryCtx, asset: ReleaseAsset, dest: string) => {
  const want = sha256OfAsset(asset);
  await ctx.client.downloadAsset(ctx.repo, ctx.tag, asset.name, dest);
  await checkFile(dest, asset.name);
  const actual = await hashFile(dest);
  check(actual.size === asset.size, `Downloaded "${asset.name}" size mismatch`);
  check(
    actual.sha256 === want,
    `Downloaded "${asset.name}" sha256 does not match release digest`
  );
  return actual;
};

const checkLocalState = async (
  dist: string,
  ver: string,
  mac: PlatformResult,
  win: PlatformResult
) => {
  const appcast = join(dist, "updates", "appcast.xml");
  if (mac === "success") {
    const [zip, dmg] = [`Life-${ver}.zip`, `Life-${ver}.dmg`];
    await Promise.all([
      checkFile(join(dist, zip), zip),
      checkFile(join(dist, dmg), dmg),
      checkFile(appcast, "appcast.xml"),
    ]);
    const list = await readdir(dist);
    const hasStray = list.some(
      (n) => MAC_ARCHIVE.test(n) && n !== zip && n !== dmg
    );
    check(!hasStray, `Unexpected Mac archives in ${dist}`);
  } else {
    const [existing, appInfo] = await Promise.all([
      readdirOrEmpty(dist),
      lstatOrNull(appcast),
    ]);
    const hasMac = existing.some((n) => MAC_ARCHIVE.test(n));
    check(
      !hasMac,
      `MAC_RESULT=skipped but ${dist} already contains Mac archives`
    );
    check(appInfo === null, "MAC_RESULT=skipped but appcast.xml exists");
  }
  const winDir = join(dist, "windows");
  if (win === "success") {
    const want = [fullOf(ver), setupOf(ver), portableOf(ver), ...WIN_META];
    await checkExactFiles(winDir, want);
    const idx = await readFile(join(winDir, "assets.win.json"), "utf-8");
    parseWindowsAssetIndex(idx, ver, "versioned-only");
  } else {
    const winEntries = await readdirOrEmpty(winDir);
    check(
      winEntries.length === 0,
      `WINDOWS_RESULT=skipped but ${winDir} is not empty`
    );
  }
};

const stageCarriedMac = async (ctx: CarryCtx) => {
  const { assets, repo, sparkleKey, stageDir, tag } = ctx;
  const appcastPath = join(stageDir, "updates", "appcast.xml");
  await mkdir(dirname(appcastPath), { recursive: true });
  await dlVerified(ctx, requireAsset(ctx, "appcast.xml"), appcastPath);
  const xml = await readFile(appcastPath, "utf-8");
  const appcast = parseAppcast(xml, repo);
  checkOrder(ctx, appcast.version, "macOS");
  const [zipName, dmgName] = [
    `Life-${appcast.version}.zip`,
    `Life-${appcast.version}.dmg`,
  ];
  const ambig = [...assets.keys()].some(
    (n) => MAC_ARCHIVE.test(n) && n !== zipName && n !== dmgName
  );
  check(!ambig, `Ambiguous Mac assets on ${tag}`);
  const [zipAsset, dmgAsset] = [
    requireAsset(ctx, zipName),
    requireAsset(ctx, dmgName),
  ];
  check(
    zipAsset.size === appcast.enclosureLength,
    "appcast.xml length mismatch"
  );
  const zipPath = join(stageDir, zipName);
  await dlVerified(ctx, zipAsset, zipPath);
  const bytes = await readFile(zipPath);
  const okSig = await isSignedBy(bytes, appcast.edSignature, sparkleKey).catch(
    () => false
  );
  check(okSig, `Carried ${zipName} fails Sparkle EdDSA signature verification`);
  await dlVerified(ctx, dmgAsset, join(stageDir, dmgName));
  const deltas = parseMacDeltas(xml, repo, appcast.version);
  for (const { name } of deltas) {
    await dlVerified(
      ctx,
      requireAsset(ctx, name),
      join(stageDir, "updates", name)
    );
  }
  await checkMacDeltas(stageDir, repo, appcast.version, sparkleKey);
  return {
    deltas: deltas.map(({ name }) => name),
    dmgName,
    version: appcast.version,
    zipName,
  };
};

const winLabelOf = (a: ReleaseAsset, versioned: string, isVer: boolean) => {
  const ok = a.label === "" || a.label === versioned;
  check(ok, `Asset "${a.name}" label "${a.label}" != "${versioned}"`);
  return isVer ? undefined : versioned;
};

const stageCarriedWindows = async (ctx: CarryCtx) => {
  const metaAssets = WIN_META.map((n) => [n, requireAsset(ctx, n)] as const);
  const winStage = join(ctx.stageDir, "windows");
  await mkdir(winStage, { recursive: true });
  await Promise.all(
    metaAssets.map(async ([n, a]) => {
      await dlVerified(ctx, a, join(winStage, n));
    })
  );
  const { fullMeta: m, index } = await readWindowsMeta(winStage, "either");
  const { fullName, isVersioned, portableName, setupName } = index;
  checkOrder(ctx, m.version, "Windows");
  const keep = new Set([fullName, setupName, portableName]);
  const ambig = [...ctx.assets.keys()].some(
    (n) => WIN_BINARY.test(n) && !keep.has(n)
  );
  check(!ambig, `Ambiguous Windows assets on ${ctx.tag}`);
  const fullGh = requireAsset(ctx, fullName);
  const setupGh = requireAsset(ctx, setupName);
  const portGh = requireAsset(ctx, portableName);
  const metaOk = fullGh.size === m.size && sha256OfAsset(fullGh) === m.sha256;
  check(metaOk, `${fullName} metadata mismatch`);
  const setupLabel = winLabelOf(setupGh, setupOf(m.version), isVersioned);
  const portableLabel = winLabelOf(portGh, portableOf(m.version), isVersioned);
  const h = await dlVerified(ctx, fullGh, join(winStage, fullName));
  check(hashMatches(h, m), `Downloaded ${fullName} feed mismatch`);
  await Promise.all([
    dlVerified(ctx, setupGh, join(winStage, setupName)),
    dlVerified(ctx, portGh, join(winStage, portableName)),
  ]);
  return {
    fullName,
    portableLabel,
    portableName,
    setupLabel,
    setupName,
    version: m.version,
  };
};

/** A previous release whose Android job failed has no file: then neither does this one, and the desktops still ship. */
const stageCarriedAndroid = async (ctx: CarryCtx) => {
  const asset = ctx.assets.get(ANDROID_FILE);
  if (asset === undefined) {
    return [];
  }
  await dlVerified(ctx, asset, join(ctx.stageDir, ANDROID_FILE));
  await writeFile(
    join(ctx.stageDir, ANDROID_UNCHANGED),
    `This release leaves the Android app as it was in ${ctx.tag}.\n`
  );
  return [ANDROID_FILE, ANDROID_UNCHANGED];
};

const runCarryStage = async (opts: CarryOptions, sparkleKey: string) => {
  const { distDir, macResult, version, windowsResult } = opts;
  const [repo, tag] = [opts.repo ?? "", opts.previousTag ?? ""];
  const validIds =
    REPO_RE.test(repo) && !repo.includes("..") && TAG_RE.test(tag);
  check(validIds, "Invalid GITHUB_REPOSITORY or PREVIOUS_TAG");
  const prevVer = tag.slice(1);
  check(
    Bun.semver.order(prevVer, version) < 0,
    `PREVIOUS_TAG (${tag}) must be strictly older than ${version}`
  );
  const client = opts.github ?? createGhClient(opts.ghToken);
  const rawRelease = await client.readRelease(repo, tag);
  const assets = validatePublishedRelease(rawRelease, repo, tag);
  const parentDir = dirname(resolve(distDir));
  await mkdir(parentDir, { recursive: true });
  const stageDir = await mkdtemp(join(parentDir, ".release-assets-stage-"));
  try {
    const ctx: CarryCtx = {
      assets,
      client,
      prevVer,
      repo,
      sparkleKey,
      stageDir,
      tag,
      version,
    };
    const mac =
      macResult === "skipped" ? await stageCarriedMac(ctx) : undefined;
    const win =
      windowsResult === "skipped" ? await stageCarriedWindows(ctx) : undefined;
    const android =
      opts.carryAndroid === true ? await stageCarriedAndroid(ctx) : [];
    await mkdir(distDir, { recursive: true });
    if (mac) {
      await mkdir(join(distDir, "updates"), { recursive: true });
      const files = [
        mac.zipName,
        mac.dmgName,
        ...["appcast.xml", ...mac.deltas].map((name) => join("updates", name)),
      ];
      await Promise.all(
        files.map(async (rel) => {
          await rename(join(stageDir, rel), join(distDir, rel));
        })
      );
    }
    if (win) {
      const target = join(distDir, "windows");
      await rm(target, { force: true, recursive: true });
      await rename(join(stageDir, "windows"), target);
    }
    await Promise.all(
      android.map(async (name) => {
        await rename(join(stageDir, name), join(distDir, name));
      })
    );
    return { android, mac, win };
  } finally {
    await rm(stageDir, { force: true, recursive: true });
  }
};

/** Carries verified desktop downloads/feeds for skipped platforms and writes the gh release create manifest. */
export const carryReleaseAssets = async (options: CarryOptions) => {
  const {
    distDir,
    macResult,
    sparkleKey = sparklePublicKey,
    version,
    windowsResult,
  } = options;
  check(VER_RE.test(version), `Invalid version "${version}"`);
  await checkLocalState(distDir, version, macResult, windowsResult);
  const { android, mac, win } =
    options.carryAndroid === true ||
    macResult === "skipped" ||
    windowsResult === "skipped"
      ? await runCarryStage(options, sparkleKey)
      : { android: [], mac: undefined, win: undefined };
  const [macVersion, windowsVersion] = [
    mac?.version ?? version,
    win?.version ?? version,
  ];
  const deltas =
    mac?.deltas ??
    (await checkMacDeltas(distDir, options.repo ?? "", version, sparkleKey));
  const wp = (f: string) => join(distDir, "windows", f);
  const assetArgs = [
    join(distDir, `Life-${macVersion}.zip`),
    join(distDir, `Life-${macVersion}.dmg`),
    join(distDir, "updates", "appcast.xml"),
    ...deltas.map((name) => join(distDir, "updates", name)),
    wp(win?.fullName ?? fullOf(version)),
    withLabel(wp(win?.portableName ?? portableOf(version)), win?.portableLabel),
    withLabel(wp(win?.setupName ?? setupOf(version)), win?.setupLabel),
    ...WIN_META.toSorted().map(wp),
    ...android.map((name) => join(distDir, name)),
  ];
  const manifestPath =
    options.manifestPath ?? join(distDir, "release-assets.txt");
  await mkdir(dirname(resolve(manifestPath)), { recursive: true });
  await writeAtomic(manifestPath, `${assetArgs.join("\n")}\n`);
  return {
    assetArgs,
    carriedMac: mac !== undefined,
    carriedWindows: win !== undefined,
    macVersion,
    manifestPath,
    windowsVersion,
  };
};

const parseResultEnv = (
  raw: string | undefined,
  name: string
): PlatformResult => {
  if (raw === "success" || raw === "skipped") {
    return raw;
  }
  throw new Error(`${name} must be "success" or "skipped", got "${raw ?? ""}"`);
};

const RELEASE_ASSETS_USAGE =
  "Usage:\n  bun scripts/release/release-assets.ts name-windows [--dir <path>] [--version <x.y.z>]\n  bun scripts/release/release-assets.ts carry [--dist <path>] [--manifest <path>]";

const STR = { type: "string" } as const;

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: { dir: STR, dist: STR, manifest: STR, version: STR },
    usage: RELEASE_ASSETS_USAGE,
  });
  const [cmd, ...extra] = positionals;
  const okCmd =
    extra.length === 0 && (cmd === "name-windows" || cmd === "carry");
  check(okCmd, `Expected "name-windows" or "carry"\n${RELEASE_ASSETS_USAGE}`);
  const { env } = process;
  const ver = values.version ?? env.LIFE_VERSION ?? "";
  let msg: string;
  if (cmd === "name-windows") {
    const dir = values.dir ?? join("dist", "windows", "releases");
    const r = await nameWindowsReleaseAssets({ dir, version: ver });
    msg = `named Windows assets for v${r.version}: ${r.setupName}, ${r.portableName}\n`;
  } else {
    const r = await carryReleaseAssets({
      carryAndroid: env.MOBILE === "false",
      distDir: values.dist ?? "dist",
      ghToken: env.GH_TOKEN,
      macResult: parseResultEnv(env.MAC_RESULT, "MAC_RESULT"),
      manifestPath: values.manifest,
      previousTag: env.PREVIOUS_TAG,
      repo: env.GITHUB_REPOSITORY,
      version: ver,
      windowsResult: parseResultEnv(env.WINDOWS_RESULT, "WINDOWS_RESULT"),
    });
    const m = `${r.carriedMac ? "carried" : "fresh"} v${r.macVersion}`;
    const w = `${r.carriedWindows ? "carried" : "fresh"} v${r.windowsVersion}`;
    msg = `prepared release assets (mac=${m}, windows=${w}) -> ${r.manifestPath}\n`;
  }
  process.stdout.write(msg);
}
