import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { SIGN_IN_FILES } from "../../core/paths";
import type { FetchedFile } from "./signed-in-page";

// The files a worker saved from a site he signed in to, one folder per card or kept sign-in, readable by his user alone.
// Each folder goes with the browser it came from, with a sign-out, and when the gateway starts.

/** A file saved from the site, where it waits until it is forgotten. */
export interface SavedFile {
  path: string;
  size: number;
  type: string;
}

/** File name endings by type; anything else is `.bin`. */
const ENDINGS: Record<string, string> = {
  "application/json": "json",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "image/jpeg": "jpg",
  "image/png": "png",
  "text/csv": "csv",
  "text/html": "html",
  "text/plain": "txt",
};

/** Deletes the files saved under `owner` (a card's or a kept sign-in's id), or all of them with none. */
export const forgetSignInFiles = async (owner?: string): Promise<void> => {
  await rm(owner === undefined ? SIGN_IN_FILES : join(SIGN_IN_FILES, owner), {
    force: true,
    recursive: true,
  });
};

/** Writes `bytes` as the next saved file of `owner`. */
export const keepFile = async (
  owner: string,
  { bytes, type }: FetchedFile
): Promise<SavedFile> => {
  const folder = join(SIGN_IN_FILES, owner);
  await mkdir(folder, { mode: 0o700, recursive: true });
  const bare = type.split(";")[0]?.trim().toLowerCase() ?? "";
  const path = join(
    folder,
    `file-${clock().getTime().toString(36)}-${randomUUID().slice(0, 8)}.${ENDINGS[bare] ?? "bin"}`
  );
  await writeFile(path, bytes, { mode: 0o600 });
  return { path, size: bytes.length, type: bare };
};
