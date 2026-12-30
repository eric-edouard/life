import { readFile, writeFile } from "node:fs/promises";

import { sliceWellFormedOf } from "../../apps/server/src/core/clip-words";
import { rollbackShape } from "../packaging/rollback-shape";
import { windowsFeedWith } from "../packaging/windows-feed";
import { parseScriptArgs } from "../shared/script-cli";
import { SHIPS_LINE } from "./release-only";

// Embeds only the human-approved release notes body (without the generated header, change range, voice contract or
// privacy audit line) into the Mac Sparkle appcast.xml and, when present, Windows Velopack releases.win.json before
// publication. Keeps zero external package dependencies so the publish job runs it without `bun install`.

const MAX_FEED_NOTES_CHARS = 8000;
const NUMERIC_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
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
const ASCII_SPACE = 0x20;
const ASCII_TAB = 0x09;
const ASCII_LF = 0x0a;
const ASCII_DEL = 0x7f;
const XML_NONCHAR_FFFE = 0xff_fe;
const XML_NONCHAR_FFFF = 0xff_ff;

const escapeRegex = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const assertNumericVersion = (version: string): void => {
  if (!NUMERIC_VERSION.test(version)) {
    throw new Error(`Expected numeric release version x.y.z, got "${version}"`);
  }
};

const sanitizePlainText = (raw: string): string => {
  const normalized = raw.replaceAll(/\r\n?/gu, "\n");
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
  return `${sliceWellFormedOf(text, maxChars - 1).trimEnd()}…`;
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
  const normalized = approvedNotes.replaceAll(/\r\n?/gu, "\n");
  const headerPattern = new RegExp(
    `^Life v${escapeRegex(version)}\\n` +
      "Commit: [0-9a-f]{40}\\n" +
      "Since: (?:v(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)|initial commit)\\n" +
      `Voice server contract: (?:changed|unchanged)\\n${SHIPS_LINE}` +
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
  if (element !== undefined && element !== "") {
    return element;
  }
  const enclosure = SPARKLE_ENCLOSURE.exec(mainItem)?.[0] ?? "";
  return SPARKLE_ENCLOSURE_VERSION.exec(enclosure)?.[1]?.trim();
};

const validateAppcastItem = (itemText: string, version: string): string => {
  const mainItem = itemText.replace(SPARKLE_DELTAS, "");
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
  if (enclosure === undefined || enclosure === "") {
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
  if (signature === undefined || signature === "") {
    throw new Error(
      `appcast.xml item for ${version} is missing sparkle:edSignature`
    );
  }
  return enclosure;
};

const insertAppcastDescription = (
  itemText: string,
  safeBody: string,
  storedShape: string
): string => {
  const shape = `<sparkle:rollbackShape>${storedShape}</sparkle:rollbackShape>`;
  const prefixShape = itemText.includes(shape) ? "" : `${shape}\n            `;
  const description = `${prefixShape}<description sparkle:format="plain-text">${escapeXmlText(safeBody)}</description>`;
  if (SPARKLE_DESCRIPTION.test(itemText)) {
    return itemText.replace(SPARKLE_DESCRIPTION, () => description);
  }
  const closeIndex = itemText.lastIndexOf("</item>");
  const beforeClose = itemText.slice(0, closeIndex);
  const lineStart = beforeClose.lastIndexOf("\n");
  const itemIndent = lineStart === -1 ? "" : beforeClose.slice(lineStart + 1);
  const childIndent = `${itemIndent}    `;
  const prefix =
    lineStart === -1 ? `${beforeClose}\n` : beforeClose.slice(0, lineStart + 1);
  return `${prefix}${childIndent}${description}\n${itemIndent}</item>`;
};

/**
 * Embeds inert escaped plain-text release notes into the matching version's `<item>` of a Sparkle `appcast.xml`,
 * using Sparkle's `sparkle:format="plain-text"` attribute and preserving the signed `<enclosure>` unchanged.
 */
const embedAppcastReleaseNotes = (
  appcastXml: string,
  version: string,
  notesBody: string,
  storedShape = rollbackShape()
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
    if (itemVersionOf(text) === version) {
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
  const enclosure = validateAppcastItem(target.text, version);
  const updatedItem = insertAppcastDescription(
    target.text,
    safeBody,
    storedShape
  );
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
  return windowsFeedWith(feedJson, version, { ReleaseNotes: safeBody });
};

interface EmbedFeedsOptions {
  appcastFile?: string;
  notesFile: string;
  version: string;
  windowsFeedFile?: string;
}

const embedReleaseNotesInFeeds = async (
  options: EmbedFeedsOptions
): Promise<{ body: string; updatedWindows: boolean }> => {
  const approvedNotes = await readFile(options.notesFile, "utf-8");
  const body = releaseNotesBodyOf(approvedNotes, options.version);

  if (options.appcastFile !== undefined) {
    const appcast = await readFile(options.appcastFile, "utf-8");
    const updatedAppcast = embedAppcastReleaseNotes(
      appcast,
      options.version,
      body
    );
    await writeFile(options.appcastFile, updatedAppcast, "utf8");
  }

  if (options.windowsFeedFile !== undefined) {
    const winFeed = await readFile(options.windowsFeedFile, "utf-8");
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
      "Usage: bun scripts/release/embed-release-notes.ts --version <x.y.z> --notes <approved-notes.md> [--appcast <appcast.xml>] [--windows <releases.win.json>]",
  });
  const { version } = values;
  const notesFile = values.notes;
  const appcastFile = values.appcast;
  const windowsFeedFile = values.windows;
  if (
    version === undefined ||
    version === "" ||
    notesFile === undefined ||
    notesFile === "" ||
    appcastFile === "" ||
    windowsFeedFile === "" ||
    (appcastFile === undefined && windowsFeedFile === undefined)
  ) {
    throw new Error("--version, --notes and at least one feed are required");
  }
  await embedReleaseNotesInFeeds({
    appcastFile,
    notesFile,
    version,
    windowsFeedFile,
  });
  process.stdout.write(
    `embedded release notes for v${version} into ${[appcastFile, windowsFeedFile].filter(Boolean).join(" and ")}\n`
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
