import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { SituationPart } from "../../records/situation";
import { hasDeletedSince } from "../corrections/corrections";
import { begin, inputsOf, readsOf } from "../runs/run";
import { unsupportedNumbersOf } from "../units/quote-check";
import type { PagePass } from "./page-pass";
import { pageFileOf, writePageParts } from "./page-pass";

// The person now (docs/glossary.md): the top of a person's or organization's page, where things stand and the last
// days, written from the texts the page shows. The texts stay the truth; it is kept under the digest of exactly what it
// was written from. When only the texts moved on, the last one shows until the next is written (`isStanding`); a
// deletion, a source of it no longer theirs, or a changed instruction, hidden source or add-on takes it along at once.
// Host builds the input (`host/matters/person-now-inputs.ts`) and gives it to the pass, to the check before writing and
// to the read that serves it.

export const PERSON_NOW_DIR = join(VISUALS_STATE_DIR, "people");
export const PERSON_NOW_PROMPT = "person-now.v2";

/** One hung call must not hold every later page. */
const TIMEOUT_MS = 3 * MIN;

/** What the first screen and Lately hold (the prompt asks for no more). */
const MOST_ROWS = 3;
const MOST_DAYS = 5;

/** One text Life already wrote, under what it is (`label`); `name`, whose it is when not the subject's own. */
export interface PersonNowText {
  label: "project" | "situation";
  name?: string;
  passages: SituationPart[];
}

/** All it rests on, and its key: his standing instructions (`instructions`) are in it, the clock is not. */
export interface PersonNowInput {
  instructions?: string;
  kind: "organization" | "person";
  name: string;
  /**
   * What decides which texts may show, never told; it counts only once they moved on: the add-ons on, the sources he
   * hid, its projects, and the situation prompt's variant in force.
   */
  shownUnder: {
    addOns: readonly string[];
    hiddenSources: readonly string[];
    projects: readonly string[];
    situationPrompt: string;
  };
  texts: PersonNowText[];
}

const Words = z.string().trim();
const OptionalWords = z.preprocess((v) => v ?? "", Words);
const Row = z.object({
  /** Null too for one ahead with only a month told ("in February") or an omitted/blank date. */
  date: z.preprocess(
    (v) => (v === "" || v === undefined ? null : v),
    z.iso.date().nullable()
  ),
  kind: z.enum(["coming", "todo", "open"]),
  text: OptionalWords,
  title: Words.min(1),
});
const LatelyDay = z.object({
  date: z.iso.date(),
  /** Covered on his phone until he taps it; a reply that leaves it out or sends null reads as private. */
  isPrivate: z.preprocess((v) => v ?? true, z.boolean()),
  text: OptionalWords,
  title: Words.min(1),
});

/** What the page starts with, as the call replies, the file keeps and his phone gets it (`personNow`). */
const PersonNow = z.object({
  headline: Words.min(1),
  lately: z.array(LatelyDay).default([]),
  rows: z.array(Row).default([]),
  text: Words.min(1),
});
export type PersonNow = z.infer<typeof PersonNow>;

const KeptPersonNow = z.object({
  /** What its situation text cites: all of it must still be theirs for it to stand for a newer text. */
  cites: z.array(z.string()),
  generatedAt: z.string().min(1),
  inputHash: z.string().min(1),
  personNow: PersonNow,
  /** When its input was last read: a deletion since stops it standing for a newer text. */
  readAt: z.iso.datetime(),
  /** The digest of its input without the texts. */
  rulesHash: z.string().min(1),
  schemaVersion: z.literal(2),
});
type KeptPersonNow = z.infer<typeof KeptPersonNow>;

/** What the call is told of its input: what decides its texts says nothing about them. */
const toldOf = ({ shownUnder: _, ...told }: PersonNowInput) => told;

export const personNowHashOf = (input: PersonNowInput) =>
  inputsOf(PERSON_NOW_PROMPT, toldOf(input));
const rulesHashOf = (input: PersonNowInput) =>
  inputsOf(PERSON_NOW_PROMPT, { ...input, texts: [] });

/** The texts' words a number may come from: never a ref's digits. */
const supportOf = (input: PersonNowInput) => [
  input.name,
  ...(input.instructions === undefined ? [] : [input.instructions]),
  ...input.texts.flatMap((t) => [
    ...(t.name === undefined ? [] : [t.name]),
    ...t.passages.map((p) => p.markdown.replaceAll(/\]\(life:[^)]*\)/gu, "]")),
  ]),
];

/** A reply checked: its shape, no day of Lately ahead of `today`, and no long number its texts don't hold. Throws why not. */
export function checkedPersonNow(
  reply: unknown,
  input: PersonNowInput,
  today: string
): PersonNow {
  const now = PersonNow.parse(reply);
  if (now.lately.some((d) => d.date > today)) {
    throw new Error("a day of Lately is in the future");
  }
  const words = [now, ...now.rows, ...now.lately].flatMap((x) => [
    "headline" in x ? x.headline : x.title,
    x.text,
  ]);
  if (
    unsupportedNumbersOf(words, [today.slice(0, 4)], supportOf(input)).length >
    0
  ) {
    throw new Error("it states a number its texts don't hold");
  }
  return {
    ...now,
    lately: now.lately
      .toSorted((a, b) => b.date.localeCompare(a.date))
      .slice(0, MOST_DAYS),
    rows: now.rows.slice(0, MOST_ROWS),
  };
}

const readKept = (ref: string, dir: string) =>
  KeptPersonNow.safeParse(readJson(pageFileOf(dir, ref))).data;

/** Whether all of `cites` may still show on `ref`'s page; host knows (`standingPartsOf`). */
export type CitesStand = (ref: string, cites: string[]) => boolean;

/** Whether what was written from an older text may still show: the same rules, nothing he deleted since, all it cites still theirs. */
const isStanding = (
  kept: KeptPersonNow,
  ref: string,
  input: PersonNowInput,
  citesStand: CitesStand
) =>
  kept.rulesHash === rulesHashOf(input) &&
  !hasDeletedSince(new Date(kept.readAt)) &&
  citesStand(ref, kept.cites);

/** What his phone may show for `input`: written from exactly it, or the last one, still standing; undefined for neither. */
export function readPersonNow(
  ref: string,
  input: PersonNowInput,
  citesStand: CitesStand,
  dir = PERSON_NOW_DIR
): PersonNow | undefined {
  const kept = readKept(ref, dir);
  return kept &&
    (kept.inputHash === personNowHashOf(input) ||
      isStanding(kept, ref, input, citesStand))
    ? kept.personNow
    : undefined;
}

/** Writes the person now of each of `subjects` whose input has none yet (`writePageParts`). */
export const writePersonNow = ({
  citesStand,
  dir = PERSON_NOW_DIR,
  ...given
}: Pick<
  PagePass<PersonNowInput, PersonNow>,
  "isEveryone" | "mayAsk" | "readInput" | "subjects"
> & { citesStand: CitesStand; dir?: string }) =>
  writePageParts<PersonNowInput, PersonNow>("person-now", {
    ...given,
    // Asked once: a timeout never sends the same words again unread.
    begin: () =>
      begin("person-now", "fast", {}, undefined, { ephemeral: true }),
    check: checkedPersonNow,
    dir,
    hashOf: personNowHashOf,
    isCurrent: (ref, input, readAt) => {
      const kept = readKept(ref, dir);
      if (kept?.inputHash !== personNowHashOf(input)) {
        return false;
      }
      // Read again and the same: neither a deletion nor what he switched took anything of it.
      const rulesHash = rulesHashOf(input);
      if (
        kept.rulesHash !== rulesHash ||
        hasDeletedSince(new Date(kept.readAt))
      ) {
        writeJson(pageFileOf(dir, ref), {
          ...kept,
          readAt: readAt.toISOString(),
          rulesHash,
        } satisfies KeptPersonNow);
      }
      return true;
    },
    isStillShown: (ref, input) =>
      readPersonNow(ref, input, citesStand, dir) !== undefined,
    prompt: PERSON_NOW_PROMPT,
    readsOf: (ref, input) =>
      readsOf(
        [
          ref,
          ...input.texts.flatMap((t) => t.passages.flatMap((p) => p.cites)),
        ].map((unit) => ({ source: "memory", unit }))
      ),
    shownOf: toldOf,
    timeoutMs: TIMEOUT_MS,
    write: (ref, personNow, { hash, input, readAt }) => {
      writeJson(pageFileOf(dir, ref), {
        cites: input.texts.flatMap((t) =>
          t.label === "situation" ? t.passages.flatMap((p) => p.cites) : []
        ),
        generatedAt: clock().toISOString(),
        inputHash: hash,
        personNow,
        readAt: readAt.toISOString(),
        rulesHash: rulesHashOf(input),
        schemaVersion: 2,
      } satisfies KeptPersonNow);
    },
  });
