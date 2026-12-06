import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { type AddOn, hasAddOn } from "../core/add-ons";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "../core/paths";
import { settings } from "../core/settings";
import { firstNameOf, ownerIn, PeopleFile } from "../records/truth";

// Prompt parts (docs/architecture.md, "Prompt parts"): a paragraph of a prompt about a person, a relationship or his
// own life sits between `<!-- part:<add-on> -->` and `<!-- /part -->` (inline, no nesting). The marker lines of a part
// that is on are removed and nothing else; a part that is off is cut out with its text. A prompt's name, not its text,
// keys its cached outputs.

const PART = /<!-- part:(\w+) -->([\s\S]*?)<!-- \/part -->/g;

const sources = new Map<string, string>();
/** A prompt's file as written, by its name (`prompts/<name>.md`); throws when there is none. */
const sourceOf = (prompt: string) => {
  let text = sources.get(prompt);
  if (text === undefined) {
    text = readFileSync(join(LIFE_CODE_DIR, "prompts", `${prompt}.md`), "utf8");
    sources.set(prompt, text);
  }
  return text;
};

/** The parts a text holds, sorted. */
export const partsIn = (text: string) =>
  [...new Set([...text.matchAll(PART)].map((m) => m[1] as string))].sort();

/** `text` with its off parts cut out and the markers of the rest removed. */
export const renderedOf = (text: string, keeps: (part: string) => boolean) =>
  text.replace(PART, (_, part: string, body: string) =>
    keeps(part) ? body : ""
  );

/** The part that is on while the owner has said what Life may keep (`mayKeep`, docs/SCHEMA.md): a call part. */
export const MAY_KEEP = "mayKeep";
/** The part on while a history month's call shows a conversation he had in person with the person (`personal/histories.ts`). */
export const IN_PERSON = "inPerson";
/** The call parts: parts no add-on switches, on only when the call says so (`on`). */
const CALL_PARTS = [IN_PERSON, MAY_KEEP];

const isOn = (part: string, on: readonly string[]) =>
  CALL_PARTS.includes(part) ? on.includes(part) : hasAddOn(part as AddOn);

/**
 * What the owner is called in prompts and in what they write: their `called` in truth/people.yaml, else their name's
 * first word; read at each call so an edit of truth/ shows at the next.
 */
export const readOwnerName = (data = OWNER_DATA_DIR) => {
  const owner = ownerIn(
    PeopleFile.parse(
      parse(readFileSync(join(data, "truth", "people.yaml"), "utf8"))
    ).people
  );
  return owner.called ?? firstNameOf(owner.name);
};

/**
 * Said first in every prompt: who `{{owner}}` is, never a pronoun for him in what is written, and anyone else named by
 * their name or who they are to him, never by a family word copied from his notes (his functional pass of 21 Nov 2026).
 */
const OWNER_RULE = `{{owner}} is the person whose memory this is: \`me\` in lines, \`person:me\` in refs. In everything you write, name {{owner}} (unless these instructions say to write to {{owner}} as "you": then always "you", never the name); never write he, him, his, she, her, they or "the owner" for {{owner}}, not even later in a sentence that already named {{owner}}: "{{owner}} told Ana that {{owner}} would call {{owner}}'s father". In your own words, name anyone else by their name or by who they are to {{owner}} ("{{owner}}'s father"), never by a family word copied from notes, to-dos, chats or a ref's id ("Mum", "Dad", "Grandpa", \`person:dad\`); quotes, nicknames asked for and names as written stay as they are.\n\n`;

/**
 * What a call is shown of `prompt` (its name): the owner rule then its file, parts of the add-ons that are off cut
 * out, each call part cut out unless the call has it `on` (`mayKeep`: its context holds his text), `{{owner}}` his
 * name and `{{language}}` the language his memory is written in. A prompt's name, not this text, keys its outputs: its
 * wording changes nothing stored.
 */
export const promptText = (prompt: string, on: readonly string[] = []) =>
  renderedOf(`${OWNER_RULE}${sourceOf(prompt)}`, (p) => isOn(p, on))
    .replaceAll("{{owner}}", readOwnerName())
    .replaceAll("{{language}}", settings().memoryLanguage);

/**
 * An agent's standing text (`prompts/`: a desk brief, a first turn, an opening, a steer line): not a model call's, so no
 * owner rule; only the parts named in `on` kept, `{{owner}}` his name and each other `{{slot}}` filled from `fills` in
 * one pass. Throws on a slot `fills` lacks.
 */
export const briefText = (
  prompt: string,
  on: readonly string[] = [],
  fills: Record<string, string> = {}
) => {
  const all: Record<string, string> = { ...fills, owner: readOwnerName() };
  return renderedOf(sourceOf(prompt).trimEnd(), (p) => on.includes(p)).replace(
    /\{\{(\w+)\}\}/g,
    (_, slot: string) => {
      const fill = all[slot];
      if (fill === undefined) {
        throw new Error(`${prompt}: no fill for {{${slot}}}`);
      }
      return fill;
    }
  );
};

/**
 * The name a call's output is stamped with: `prompt` while every add-on part it holds is on, else
 * `<prompt>-without-<its off parts, sorted, joined by "-">`; then `-with-<the call parts it holds that are on, sorted,
 * joined by "-">`. With no call part on, the name is what it was before the call parts existed.
 */
export function promptNameOf(prompt: string, on: readonly string[] = []) {
  const parts = partsIn(sourceOf(prompt));
  const off = parts.filter((p) => !(CALL_PARTS.includes(p) || isOn(p, [])));
  const calls = parts.filter((p) => CALL_PARTS.includes(p) && on.includes(p));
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
  partsIn(sourceOf(prompt)).includes(MAY_KEEP);
