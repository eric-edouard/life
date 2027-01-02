import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SHIPS_LINE } from "../shared/release-markers";

const VERIFIED_TAG_HEADER = new RegExp(
  String.raw`^Life v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\nCommit: [0-9a-f]{40}\nSince: (?:v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|initial commit)\nVoice server contract: (?:changed|unchanged)\n` +
    SHIPS_LINE +
    String.raw`Independent privacy audit: safe\n\n`,
  "u"
);

/** Strips the verified tag metadata header if present, keeping the full untruncated human-approved release notes body. */
export function fullReleaseNotesOf(raw: string): string {
  const normalized = raw.replaceAll(/\r\n?/gu, "\n");
  const body = normalized.replace(VERIFIED_TAG_HEADER, "").trim();
  return body.length === 0 ? "" : `${body}\n`;
}

/**
 * Copies the untruncated release notes into `destDir/release-notes.md`.
 * Writes an empty file only when `LIFE_RELEASE_NOTES_FILE` is unset (local dev builds).
 * Throws if an explicit notes file is missing or yields an empty body so a release build never ships empty notes.
 */
export async function copyReleaseNotes(
  destDir: string,
  sourceFile = process.env.LIFE_RELEASE_NOTES_FILE
): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const dest = join(destDir, "release-notes.md");
  if (sourceFile === undefined || sourceFile === "") {
    await writeFile(dest, "", "utf-8");
    return dest;
  }
  if (!existsSync(sourceFile)) {
    throw new Error(`Release notes file not found: ${sourceFile}`);
  }
  const content = fullReleaseNotesOf(await readFile(sourceFile, "utf-8"));
  if (content === "") {
    throw new Error(`Release notes file is empty: ${sourceFile}`);
  }
  await writeFile(dest, content, "utf-8");
  return dest;
}
