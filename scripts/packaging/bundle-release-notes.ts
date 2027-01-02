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
 * Copies the approved untruncated `release-notes.md` into `destDir/release-notes.md`.
 * Falls back cleanly to an empty `release-notes.md` on local builds or `workflow_dispatch` rehearsals where
 * `LIFE_RELEASE_NOTES_FILE` is unset or absent.
 */
export async function copyReleaseNotes(
  destDir: string,
  sourceFile = process.env.LIFE_RELEASE_NOTES_FILE
): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const dest = join(destDir, "release-notes.md");
  const content =
    sourceFile !== undefined && sourceFile !== "" && existsSync(sourceFile)
      ? fullReleaseNotesOf(await readFile(sourceFile, "utf-8"))
      : "";
  await writeFile(dest, content, "utf-8");
  return dest;
}
