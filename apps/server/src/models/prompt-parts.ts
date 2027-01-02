import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AddOn } from "../core/add-ons";
import { hasAddOn } from "../core/add-ons";
import { keptReader } from "../core/file-read-cache";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "../core/paths";
import { settings } from "../core/settings";
import { ownerNameOf, parseOwnerEntry } from "../records/people-file";

// Prompt parts (docs/architecture.md, "Prompt parts"): a paragraph of a prompt about a person, a relationship or his
// own life sits between `<!-- part:<add-on> -->` and `<!-- /part -->` (inline, no nesting). The marker lines of a part
// that is on are removed and nothing else; a part that is off is cut out with its text. A prompt's name, not its text,
// keys its cached outputs.

const PART = /<!-- part:(\w+) -->([\s\S]*?)<!-- \/part -->/g;

const keptSource = keptReader((path) => readFileSync(path, "utf8"), 128);
/** A versioned prompt's source, bounded and invalidated by the canonical file stamp. */
const readPromptSource = (prompt: string) =>
  keptSource(join(LIFE_CODE_DIR, "prompts", `${prompt}.md`));

/** The parts a text holds, sorted. */
export const partsIn = (text: string) =>
  [
    ...new Set(
      [...text.matchAll(PART)].flatMap((m) =>
        m[1] !== undefined ? [m[1]] : []
      )
    ),
  ].sort();

/** `text` with its off parts cut out and the markers of the rest removed. */
export const renderedOf = (text: string, keeps: (part: string) => boolean) =>
  text.replace(PART, (_, part: string, body: string) =>
    keeps(part) ? body : ""
  );

/** The part that is on while the owner has said what Life may keep (`mayKeep`, docs/SCHEMA.md): a call part. */
export const MAY_KEEP = "mayKeep";
/** The part on while a history month's call shows a conversation he had in person with the person (`personal/histories.ts`). */
export const IN_PERSON = "inPerson";
/** The part on while at least one meaning wait is open (`memory/observer/meaning-waits.ts`): off, the observer prompt is untouched. */
export const MEANING_WAITS = "meaningWaits";
/** The call parts: parts no add-on switches, on only when the call says so (`on`). */
const CALL_PARTS = new Set([IN_PERSON, MAY_KEEP, MEANING_WAITS]);

const ADD_ONS: Record<AddOn, true> = {
  aboutMe: true,
  histories: true,
  personas: true,
  relationships: true,
};
const isAddOn = (part: string): part is AddOn => Object.hasOwn(ADD_ONS, part);

const isOn = (part: string, on: readonly string[]) =>
  CALL_PARTS.has(part) ? on.includes(part) : isAddOn(part) && hasAddOn(part);

const keptOwnerName = keptReader((file) =>
  ownerNameOf(parseOwnerEntry(readFileSync(file, "utf8")))
);

/**
 * What the owner is called in prompts and in what they write: their `called` in truth/people.yaml, else their name's
 * first word; kept until truth/people.yaml changes so an edit shows at the next call.
 */
export const readOwnerName = (data = OWNER_DATA_DIR) =>
  keptOwnerName(join(data, "truth", "people.yaml"));

/**
 * Said first in every prompt: who `{{owner}}` is, never a pronoun for him in what is written, and anyone else named by
 * their name or who they are to him, never by a family word copied from his notes (his functional pass of 21 Nov 2026).
 */
const OWNER_RULE = `${readPromptSource("owner-rule.v1").trimEnd()}\n\n`;

/**
 * What a call is shown of `prompt` (its name): the owner rule then its file, parts of the add-ons that are off cut
 * out, each call part cut out unless the call has it `on` (`mayKeep`: its context holds his text), `{{owner}}` his
 * name and `{{language}}` the language his memory is written in. A prompt's name, not this text, keys its outputs: its
 * wording changes nothing stored.
 */
export const promptText = (prompt: string, on: readonly string[] = []) =>
  promptTextOf(readPromptSource(prompt), on);

/** `source`, a prompt file's text, as `promptText` shows it: for an eval of a version no longer in `prompts/`. */
export const promptTextOf = (source: string, on: readonly string[] = []) =>
  renderedOf(`${OWNER_RULE}${source}`, (p) => isOn(p, on))
    .replaceAll("{{owner}}", () => readOwnerName())
    .replaceAll("{{language}}", settings().memoryLanguage);

/**
 * An agent's standing text (`prompts/`: an agent service brief, a first turn, an opening, a steer line): not a model call's, so no
 * owner rule; only the parts named in `on` kept, `{{owner}}` his name and each other `{{slot}}` filled from `fills` in
 * one pass. Throws on a slot `fills` lacks.
 */
export const briefText = (
  prompt: string,
  on: readonly string[] = [],
  fills: Record<string, string> = {}
) =>
  renderedOf(readPromptSource(prompt).trimEnd(), (p) =>
    on.includes(p)
  ).replaceAll(/\{\{(\w+)\}\}/g, (_, slot: string) => {
    const fill =
      fills[slot] ?? (slot === "owner" ? readOwnerName() : undefined);
    if (fill === undefined) {
      throw new Error(`${prompt}: no fill for {{${slot}}}`);
    }
    return fill;
  });

/**
 * The name a call's output is stamped with: `prompt` while every add-on part it holds is on, else
 * `<prompt>-without-<its off parts, sorted, joined by "-">`; then `-with-<the call parts it holds that are on, sorted,
 * joined by "-">`. With no call part on, the name is what it was before the call parts existed.
 */
export function promptNameOf(prompt: string, on: readonly string[] = []) {
  const parts = partsIn(readPromptSource(prompt));
  const off = parts.filter((p) => !(CALL_PARTS.has(p) || isOn(p, [])));
  const calls = parts.filter((p) => CALL_PARTS.has(p) && on.includes(p));
  const without =
    off.length === 0 ? prompt : `${prompt}-without-${off.join("-")}`;
  return calls.length === 0 ? without : `${without}-with-${calls.join("-")}`;
}

/**
 * Whether `stamped`, a prompt's name on a stored output, is `base` or a variant of it: a prompt part switched by an
 * add-on is not a new version, so what was made under any variant counts as made by the base.
 */
export const isPromptVersion = (stamped: string, base: string) =>
  stamped === base ||
  stamped.startsWith(`${base}-without-`) ||
  stamped.startsWith(`${base}-with-`);

/** A prompt's stamped name: its family (the name without its version), its version, then any variant. */
const STAMPED = /^(.+)\.v\d+(?:-with(?:out)?-.*)?$/u;

/**
 * Whether `stamped` was made by any version of `base`'s prompt, or a variant of one (`isPromptVersion`): a read whose
 * replies are kept by what they read, not re-read on a bump, so a new version applies to new input only and its older
 * replies still show. Re-reading the past is an explicit backfill.
 */
export const isPromptFamily = (stamped: string, base: string) => {
  const family = STAMPED.exec(stamped)?.[1];
  return family !== undefined && family === STAMPED.exec(base)?.[1];
};

/** Whether `prompt` holds the `mayKeep` sentence: the only prompts a call gives his text to. */
export const hasMayKeep = (prompt: string) =>
  partsIn(readPromptSource(prompt)).includes(MAY_KEEP);
