import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { ARTIFACTS_DIR } from "../../core/paths";
import { ArtifactId, ArtifactRevisionId } from "../../wire/artifact-wire";
import type { StoredArtifactRevision } from "./artifact-store";
import {
  artifactLockOf,
  latestRevisionOf,
  readArtifactRevision,
} from "./artifact-store";

// Which artifacts are public (`published.json`): a random link token, the artifact it opens and the one revision shown.
// `publish_web_page` and `take_down_web_page` write it; `GET /p/:token` (`host/http/artifact-routes.ts`) reads it.

/** 128 random bits: a link nobody can guess. */
const TOKEN_BYTES = 16;

const Token = z.string().regex(/^[0-9a-f]{32}$/);

const Publications = z.record(
  Token,
  z.strictObject({
    artifactId: ArtifactId,
    publishedAt: z.iso.datetime(),
    revisionId: ArtifactRevisionId,
  })
);
export type Publications = z.infer<typeof Publications>;

const fileOf = (baseDir: string) => join(baseDir, "published.json");

/** What is public now, by link token. An unreadable file throws: a write over it would break his links. */
export const readPublications = (baseDir = ARTIFACTS_DIR): Publications =>
  existsSync(fileOf(baseDir))
    ? Publications.parse(readJson<unknown>(fileOf(baseDir)))
    : {};

const entryOf = (all: Publications, artifactId: string) =>
  Object.entries(all).find(([, p]) => p.artifactId === artifactId);

/** Shows `revisionId` (none: the latest) at the artifact's link, the same link when it already has one. Undefined when that revision can't be read whole. */
export function publishArtifact(
  artifactId: string,
  revisionId?: string,
  baseDir = ARTIFACTS_DIR
): { digest: string; revisionId: string; token: string } | undefined {
  mkdirSync(baseDir, { mode: 0o700, recursive: true });
  return withSyncLock(artifactLockOf(baseDir), () => {
    const wanted = revisionId ?? latestRevisionOf(artifactId, baseDir);
    const read =
      wanted === undefined
        ? undefined
        : readArtifactRevision(artifactId, wanted, baseDir);
    if (read?.ok !== true) {
      return undefined;
    }
    const all = readPublications(baseDir);
    const token =
      entryOf(all, artifactId)?.[0] ?? randomBytes(TOKEN_BYTES).toString("hex");
    const { manifest } = read.revision;
    all[token] = {
      artifactId: manifest.artifactId,
      publishedAt: clock().toISOString(),
      revisionId: manifest.revisionId,
    };
    writeJson(fileOf(baseDir), all);
    return { digest: manifest.digest, revisionId: manifest.revisionId, token };
  });
}

/** Takes the artifact's link down for good: publishing it again makes a new one. Whether it was public. */
export function takeDownArtifact(
  artifactId: string,
  baseDir = ARTIFACTS_DIR
): boolean {
  mkdirSync(baseDir, { mode: 0o700, recursive: true });
  return withSyncLock(artifactLockOf(baseDir), () => {
    const all = readPublications(baseDir);
    const token = entryOf(all, artifactId)?.[0];
    if (token === undefined) {
      return false;
    }
    writeJson(
      fileOf(baseDir),
      Object.fromEntries(Object.entries(all).filter(([t]) => t !== token))
    );
    return true;
  });
}

/** The revision link token `token` shows now, its digests checked, or none: also when the list can't be read. */
export function readPublishedRevision(
  token: string,
  baseDir = ARTIFACTS_DIR
): StoredArtifactRevision | undefined {
  if (!Token.safeParse(token).success) {
    return undefined;
  }
  let all: Publications;
  try {
    all = readPublications(baseDir);
  } catch {
    return undefined;
  }
  const shown = all[token];
  const read =
    shown && readArtifactRevision(shown.artifactId, shown.revisionId, baseDir);
  return read?.ok === true ? read.revision : undefined;
}
