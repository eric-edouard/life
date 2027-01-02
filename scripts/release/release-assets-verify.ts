// Release asset naming, feed/appcast parsing, hashing, and verification helpers for `release-assets.ts`.
// Zero external deps (publish runs without `bun install`).
import {
  lstat,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { isSignedBy } from "./sparkle-signature";

const { join } = path;

export const PKG = "LifeApp";
export const VER_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
export const TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
export const NAME_RE = /^[A-Za-z0-9._-]+$/u;
export const SHA256_RE = /^[0-9a-f]{64}$/iu;
export const SHA1_RE = /^[0-9a-f]{40}$/iu;
export const DIGEST_RE = /^sha256:(?<hex>[0-9a-f]{64})$/iu;
export const POS_INT_RE = /^[1-9]\d*$/u;
export const MAC_ARCHIVE = /^Life-.*\.(?:zip|dmg)$/u;
export const WIN_BINARY =
  /^(?:.*\.nupkg|LifeApp.*(?:Setup\.exe|Portable\.zip))$/u;
export const RAW_SETUP = `${PKG}-win-Setup.exe`;
export const RAW_PORTABLE = `${PKG}-win-Portable.zip`;
/** Life.apk in a release that ships the host alone is an earlier one's: `android-version.ts` steps back past this marker. */
export const ANDROID_FILE = "Life.apk";
export const ANDROID_UNCHANGED = "Life.apk.unchanged";
export const WIN_META = [
  "assets.win.json",
  "releases.win.json",
  "RELEASES",
] as const;

export const check = (ok: boolean, msg: string): void => {
  if (!ok) {
    throw new Error(msg);
  }
};
export const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isStr = (v: unknown): v is string => typeof v === "string";
export const isPosInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v > 0;
export const onEnoent = <T>(error: unknown, fallback: T): T => {
  if (isRec(error) && error.code === "ENOENT") {
    return fallback;
  }
  throw error;
};
export const lstatOrNull = async (p: string) =>
  await lstat(p).catch((error: unknown) => onEnoent(error, null));
export const readdirOrEmpty = async (d: string) =>
  await readdir(d).catch((error: unknown) => onEnoent(error, [] as string[]));
export const setupOf = (v: string) => `${PKG}-${v}-win-Setup.exe`;
export const portableOf = (v: string) => `${PKG}-${v}-win-Portable.zip`;
export const fullOf = (v: string) => `${PKG}-${v}-full.nupkg`;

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

export const isSafeName = (n: string) => NAME_RE.test(n) && !n.includes("..");
export const withLabel = (f: string, l?: string) =>
  l === undefined ? f : `${f}#${l}`;
export const xmlAttr = (tag: string, name: string) =>
  new RegExp(`\\b${name}="(?<val>[^"]+)"`, "u").exec(tag)?.groups?.val?.trim();
export const hashMatches = (
  h: { sha1: string; sha256: string; size: number },
  m: { sha1: string; sha256: string; size: number }
) => h.size === m.size && h.sha256 === m.sha256 && h.sha1 === m.sha1;
export const xmlEl = (s: string, tag: string) => [
  ...s.matchAll(new RegExp(`<${tag}>(?<val>[^<]+)<\\/${tag}>`, "gu")),
];
export const urlOk = (actual: string, repo: string, suffix: string) => {
  const want = `https://github.com/${repo}/releases/download${suffix}`;
  return actual.toLowerCase() === want.toLowerCase() && actual.endsWith(suffix);
};

export const parseJson = (raw: string, label: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error });
  }
};

export const hashFile = async (p: string) => {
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

export const checkFile = async (p: string, label: string) => {
  const info = await lstatOrNull(p);
  const ok =
    info !== null && !info.isSymbolicLink() && info.isFile() && info.size > 0;
  check(ok, `Missing or invalid file: ${label}`);
};

export const checkExactFiles = async (
  dir: string,
  expected: readonly string[]
) => {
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

export const parseWindowsFeed = (feedJson: string, expectedVer?: string) => {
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

export const checkReleasesFile = (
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

export type AssetIndexEntry = Record<string, unknown> & {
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

export const parseWindowsAssetIndex = (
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

export const readWindowsMeta = async (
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

export const parseAppcast = (xml: string, repo: string) => {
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
export const parseMacDeltas = (xml: string, repo: string, version: string) =>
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
export const checkMacDeltas = async (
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

export const writeAtomic = async (filePath: string, content: string) => {
  const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    await writeFile(tmp, content, "utf-8");
    await rename(tmp, filePath);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
};
