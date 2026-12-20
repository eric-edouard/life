import { readFile, writeFile } from "node:fs/promises";

import { parseScriptArgs } from "../shared/script-cli";

// Embeds only the human-approved release notes body (without the generated header, change range, voice contract or
// privacy audit line) into the Mac Sparkle appcast.xml and, when present, Windows Velopack releases.win.json before
// publication. Keeps zero external package dependencies so the publish job runs it without `bun install`.

const MAX_FEED_NOTES_CHARS = 8000;
const PACKAGE_ID = "LifeApp";
const NUMERIC_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/iu;
const AUDIT_LINE = /^independent privacy audit:/imu;
const HEADER_START = /^Life v\d+\.\d+\.\d+\nCommit: [0-9a-f]{40}\b/u;
const SPARKLE_ITEM = /<item\b[^>]*>[\s\S]*?<\/item>/gu;
const SPARKLE_DELTAS = /<sparkle:deltas\b[^>]*>[\s\S]*?<\/sparkle:deltas>/gu;
const SPARKLE_VERSION_ELEMENT = /<sparkle:version>([^<]+)<\/sparkle:version>/u;
const SPARKLE_SHORT_VERSION_ELEMENT =
  /<sparkle:shortVersionString>([^<]+)<\/sparkle:shortVersionString>/u;
const SPARKLE_ENCLOSURE = /<enclosure\b[^>]*\/?>/u;
const SPARKLE_ENCLOSURE_VERSION = /\bsparkle:version="([^"]+)"/u;
const SPARKLE_ENCLOSURE_URL = /\burl="([^"]+)"/u;
const SPARKLE_ENCLOSURE_SIG = /\bsparkle:edSignature="([^"]+)"/u;
const SPARKLE_EXTERNAL_NOTES = /<sparkle:(?:fullR|r)eleaseNotesLink\b/u;
const SPARKLE_DESCRIPTION =
  /<description\b[^>]*>[\s\S]*?<\/description>|<description\b[^>]*\/>/u;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const ASCII_SPACE = 0x20;
const ASCII_TAB = 0x09;
const ASCII_LF = 0x0a;
const ASCII_DEL = 0x7f;
const XML_NONCHAR_FFFE = 0xfffe;
const XML_NONCHAR_FFFF = 0xffff;

const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const assertNumericVersion = (version: string): void => {
  if (!NUMERIC_VERSION.test(version)) {
    throw new Error(`Expected numeric release version x.y.z, got "${version}"`);
  }
};

const sanitizePlainText = (raw: string): string => {
  const normalized = raw.replace(/\r\n?/gu, "\n");
  let out = "";
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const isDisallowed =
      (code < ASCII_SPACE && code !== ASCII_TAB && code !== ASCII_LF) ||
      code === ASCII_DEL ||
      code === XML_NONCHAR_FFFE ||
      code === XML_NONCHAR_FFFF;
    if (!isDisallowed) {
      out += normalized[i];
    }
  }
  return out.trim();
};

const boundPlainText = (
  text: string,
  maxChars = MAX_FEED_NOTES_CHARS
): string => {
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars - 1;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= HIGH_SURROGATE_START && lastCode <= HIGH_SURROGATE_END) {
    end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
};

const validateNotesBody = (body: string): string => {
  const cleaned = boundPlainText(sanitizePlainText(body));
  if (cleaned === "") {
    throw new Error("Approved release notes body is empty");
  }
  if (AUDIT_LINE.test(cleaned) || HEADER_START.test(cleaned)) {
    throw new Error(
      "Release notes body must not include the generated header or privacy audit line"
    );
  }
  return cleaned;
};

/**
 * Extracts only the human-approved release notes body from `verifiedNotes()`'s full annotated tag output for `version`.
 * Fails closed if the verified header, exact version, safe privacy audit or non-empty body is missing.
 */
const releaseNotesBodyOf = (approvedNotes: string, version: string): string => {
  assertNumericVersion(version);
  const normalized = approvedNotes.replace(/\r\n?/gu, "\n");
  const headerPattern = new RegExp(
    `^Life v${escapeRegex(version)}\\n` +
      "Commit: [0-9a-f]{40}\\n" +
      "Since: (?:v(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)|initial commit)\\n" +
      "Voice server contract: (?:changed|unchanged)\\n" +
      "Independent privacy audit: safe\\n\\n",
    "u"
  );
  const match = headerPattern.exec(normalized);
  if (!match) {
    throw new Error(
      `Approved notes do not carry the verified header and safe audit for v${version}`
    );
  }
  return validateNotesBody(normalized.slice(match[0].length));
};

/** Escapes plain text for XML element character data so no raw tags, HTML or CDATA breakouts can appear. */
const escapeXmlText = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const itemVersionOf = (itemXml: string): string | undefined => {
  const mainItem = itemXml.replace(SPARKLE_DELTAS, "");
  const element = SPARKLE_VERSION_ELEMENT.exec(mainItem)?.[1]?.trim();
  if (element) {
    return element;
  }
  const enclosure = SPARKLE_ENCLOSURE.exec(mainItem)?.[0] ?? "";
  return SPARKLE_ENCLOSURE_VERSION.exec(enclosure)?.[1]?.trim();
};

/**
 * Embeds inert escaped plain-text release notes into the matching version's `<item>` of a Sparkle `appcast.xml`,
 * using Sparkle's `sparkle:format="plain-text"` attribute and preserving the signed `<enclosure>` unchanged.
 */
const embedAppcastReleaseNotes = (
  appcastXml: string,
  version: string,
  notesBody: string
): string => {
  assertNumericVersion(version);
  if (appcastXml.includes("sparkle-signatures")) {
    throw new Error("Embed release notes before signing the appcast feed");
  }
  const safeBody = validateNotesBody(notesBody);
  if (
    !(
      appcastXml.includes("xmlns:sparkle=") &&
      appcastXml.includes("<channel>") &&
      appcastXml.includes("</channel>")
    )
  ) {
    throw new Error("appcast.xml is missing the Sparkle namespace or channel");
  }

  const matches: { index: number; text: string }[] = [];
  for (const found of appcastXml.matchAll(SPARKLE_ITEM)) {
    const text = found[0];
    if (itemVersionOf(text) === version && found.index !== undefined) {
      matches.push({ index: found.index, text });
    }
  }
  if (matches.length !== 1) {
    throw new Error(
      `appcast.xml must contain exactly one item for version ${version}, found ${matches.length}`
    );
  }

  const target = matches[0];
  if (!target) {
    throw new Error(`appcast.xml has no item for version ${version}`);
  }
  const mainItem = target.text.replace(SPARKLE_DELTAS, "");
  const shortVersion =
    SPARKLE_SHORT_VERSION_ELEMENT.exec(mainItem)?.[1]?.trim();
  if (shortVersion !== undefined && shortVersion !== version) {
    throw new Error(
      `appcast.xml item for ${version} has mismatched shortVersionString "${shortVersion}"`
    );
  }
  if (SPARKLE_EXTERNAL_NOTES.test(mainItem)) {
    throw new Error(
      `appcast.xml item for ${version} must not reference external release notes links`
    );
  }
  const enclosure = SPARKLE_ENCLOSURE.exec(mainItem)?.[0];
  if (!enclosure) {
    throw new Error(`appcast.xml item for ${version} has no enclosure`);
  }
  const url = SPARKLE_ENCLOSURE_URL.exec(enclosure)?.[1] ?? "";
  const expectedZip = `Life-${version}.zip`;
  if (!(url === expectedZip || url.endsWith(`/${expectedZip}`))) {
    throw new Error(
      `appcast.xml enclosure URL "${url}" does not match ${expectedZip}`
    );
  }
  const signature = SPARKLE_ENCLOSURE_SIG.exec(enclosure)?.[1]?.trim();
  if (!signature) {
    throw new Error(
      `appcast.xml item for ${version} is missing sparkle:edSignature`
    );
  }

  const description = `<description sparkle:format="plain-text">${escapeXmlText(safeBody)}</description>`;
  let updatedItem: string;
  if (SPARKLE_DESCRIPTION.test(target.text)) {
    updatedItem = target.text.replace(SPARKLE_DESCRIPTION, () => description);
  } else {
    const closeIndex = target.text.lastIndexOf("</item>");
    const beforeClose = target.text.slice(0, closeIndex);
    const lineStart = beforeClose.lastIndexOf("\n");
    const itemIndent = lineStart === -1 ? "" : beforeClose.slice(lineStart + 1);
    const childIndent = `${itemIndent}    `;
    const prefix =
      lineStart === -1
        ? `${beforeClose}\n`
        : beforeClose.slice(0, lineStart + 1);
    updatedItem = `${prefix}${childIndent}${description}\n${itemIndent}</item>`;
  }

  if (!updatedItem.includes(enclosure)) {
    throw new Error(
      "appcast.xml enclosure changed while embedding release notes"
    );
  }

  return (
    appcastXml.slice(0, target.index) +
    updatedItem +
    appcastXml.slice(target.index + target.text.length)
  );
};

interface VelopackFeed {
  Assets?: unknown;
  [key: string]: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Embeds plain-text release notes as `ReleaseNotes` on the matching `LifeApp` `Full` asset in Windows
 * `releases.win.json`, preserving every other asset and all integrity fields (`SHA256`, `Size`, `FileName`).
 */
const embedWindowsReleaseNotes = (
  feedJson: string,
  version: string,
  notesBody: string
): string => {
  assertNumericVersion(version);
  const safeBody = validateNotesBody(notesBody);
  let parsed: unknown;
  try {
    parsed = JSON.parse(feedJson);
  } catch (error: unknown) {
    throw new Error("releases.win.json is not valid JSON", { cause: error });
  }
  if (!(isRecord(parsed) && Array.isArray((parsed as VelopackFeed).Assets))) {
    throw new Error("releases.win.json is missing an Assets array");
  }

  const assets = (parsed as { Assets: unknown[] }).Assets;
  const matching = assets.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      entry.PackageId === PACKAGE_ID &&
      entry.Type === "Full" &&
      entry.Version === version
  );
  if (matching.length !== 1) {
    throw new Error(
      `releases.win.json must contain exactly one ${PACKAGE_ID} Full asset for version ${version}, found ${matching.length}`
    );
  }

  const asset = matching[0];
  if (!asset) {
    throw new Error(`releases.win.json has no Full asset for ${version}`);
  }
  if (
    typeof asset.FileName !== "string" ||
    asset.FileName.trim() === "" ||
    typeof asset.SHA256 !== "string" ||
    !SHA256_HEX.test(asset.SHA256) ||
    typeof asset.Size !== "number" ||
    !Number.isInteger(asset.Size) ||
    asset.Size <= 0
  ) {
    throw new Error(
      `releases.win.json Full asset for ${version} is missing valid integrity fields`
    );
  }

  asset.ReleaseNotes = safeBody;
  return `${JSON.stringify(parsed, null, 2)}\n`;
};

interface EmbedFeedsOptions {
  appcastFile: string;
  notesFile: string;
  version: string;
  windowsFeedFile?: string;
}

const embedReleaseNotesInFeeds = async (
  options: EmbedFeedsOptions
): Promise<{ body: string; updatedWindows: boolean }> => {
  const approvedNotes = await readFile(options.notesFile, "utf8");
  const body = releaseNotesBodyOf(approvedNotes, options.version);

  const appcast = await readFile(options.appcastFile, "utf8");
  const updatedAppcast = embedAppcastReleaseNotes(
    appcast,
    options.version,
    body
  );
  await writeFile(options.appcastFile, updatedAppcast, "utf8");

  if (options.windowsFeedFile !== undefined) {
    const winFeed = await readFile(options.windowsFeedFile, "utf8");
    const updatedWinFeed = embedWindowsReleaseNotes(
      winFeed,
      options.version,
      body
    );
    await writeFile(options.windowsFeedFile, updatedWinFeed, "utf8");
    return { body, updatedWindows: true };
  }

  return { body, updatedWindows: false };
};

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      appcast: { type: "string" },
      notes: { type: "string" },
      version: { type: "string" },
      windows: { type: "string" },
    },
    usage:
      "Usage: bun scripts/release/embed-release-notes.ts --version <x.y.z> --notes <approved-notes.md> --appcast <appcast.xml> [--windows <releases.win.json>]",
  });
  const version = values.version;
  const notesFile = values.notes;
  const appcastFile = values.appcast;
  const windowsFeedFile = values.windows;
  if (!(version && notesFile && appcastFile)) {
    throw new Error("--version, --notes and --appcast are required");
  }
  const result = await embedReleaseNotesInFeeds({
    appcastFile,
    notesFile,
    version,
    windowsFeedFile,
  });
  console.log(
    `embedded release notes for v${version} into appcast${result.updatedWindows ? " and releases.win.json" : " (Mac-only)"}`
  );
}

export {
  embedAppcastReleaseNotes,
  embedReleaseNotesInFeeds,
  embedWindowsReleaseNotes,
  escapeXmlText,
  MAX_FEED_NOTES_CHARS,
  releaseNotesBodyOf,
};
