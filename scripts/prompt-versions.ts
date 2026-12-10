// The prompt files' frozen record, `prompts/versions.json`: each version file's digest and its re-check, checked by
// `scripts/prompt-versions.test.ts` and shown per prompt in docs/prompts.md.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

/** A prompt file's frozen record in `prompts/versions.json`: its text's digest, the cases re-run when it was made (or
 * `none: <why>`), and the script that runs its stage's cases, when it has one. */
export interface PromptVersion {
  rechecked?: string;
  sha256?: string;
  suite?: string;
}

/** Each prompt file's record: an edit is a new version file, never a change to a recorded one. */
export const readPromptVersions = (): Record<string, PromptVersion> =>
  JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "prompts", "versions.json"), "utf8")
  );

export const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The matters thread still edits its prompts in place until its rebuild lands: their digests go unchecked (counted). */
export const EDITED_IN_PLACE = /^memory-matter-/;

/**
 * What is wrong with the record: a file with no entry or no re-check, a file edited in place, an entry with no file, a
 * suite that names no script, or a stage with a suite that re-checked none.
 */
export const versionProblemsOf = (
  files: { file: string; text: string }[],
  versions: Record<string, PromptVersion>,
  isThere = (path: string) => existsSync(join(LIFE_CODE_DIR, path))
) => [
  ...files.flatMap(({ file, text }) => {
    const v = versions[file];
    if (!v) {
      return [`${file}: no entry in prompts/versions.json`];
    }
    return [
      ...(v.rechecked ? [] : [`${file}: no rechecked`]),
      ...(v.sha256 === digestOf(text) || EDITED_IN_PLACE.test(file)
        ? []
        : [`${file}: edited in place (make a new version file)`]),
      ...(v.suite && !isThere(v.suite)
        ? [`${file}: suite ${v.suite} is no file`]
        : []),
      ...(v.suite && v.rechecked?.startsWith("none")
        ? [`${file}: has a suite (${v.suite}) but re-checked none`]
        : []),
    ];
  }),
  ...Object.keys(versions)
    .filter((f) => !files.some((x) => x.file === f))
    .map((f) => `${f}: an entry with no file`),
];
