import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { SituationPart } from "../../records/situation";
import { hasCorrectedSince } from "../corrections/corrections";
import { begin, inputsOf, readsOf } from "../runs/run";
import { unsupportedNumbersOf } from "../units/quote-check";
import type { PagePass } from "./page-pass";
import { pageFileOf, writePageParts } from "./page-pass";

// The person now (docs/glossary.md): the top of a person's or organization's page, where things stand and the last
// days, written from the texts the page shows. The texts stay the truth; it is kept under the digest of exactly what it
// was written from. When only the texts moved on, the last one shows until the next is written (`isStanding`); a
// deletion, a correction, or a changed instruction, hidden source or add-on takes it along at once. Host builds the
// input (`host/matters/person-now-inputs.ts`) and gives it to the pass, to the check before writing and to the read
// that serves it.

export const PERSON_NOW_DIR = join(VISUALS_STATE_DIR, "people");
export const PERSON_NOW_PROMPT = "person-now.v1";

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
  /** What decides which texts may show: the add-ons on and the sources he hid. In the key, never told. */
  shownUnder: { addOns: readonly string[]; hiddenSources: readonly string[] };
  texts: PersonNowText[];
}

const Words = z.string().trim();
const Row = z
  .object({
    date: z.iso.date().nullable(),
    kind: z.enum(["coming", "todo", "open"]),
    text: Words,
    title: Words.min(1),
  })
  .refine((r) => r.kind !== "coming" || r.date !== null, "coming needs a date");
const LatelyDay = z.object({
  date: z.iso.date(),
  /** Covered on his phone until he taps it; a reply that leaves it out reads as private. */
  isPrivate: z.boolean().default(true),
  text: Words,
  title: Words.min(1),
});

/** What the page starts with, as the call replies, the file keeps and his phone gets it (`personNow`). */
const PersonNow = z.object({
  headline: Words.min(1),
  lately: z.array(LatelyDay),
  rows: z.array(Row),
  text: Words.min(1),
});
export type PersonNow = z.infer<typeof PersonNow>;

const KeptPersonNow = z.object({
  generatedAt: z.string().min(1),
  inputHash: z.string().min(1),
  personNow: PersonNow,
  /** When its input was last read: a deletion or a correction since stops it standing for a newer text. */
  readAt: z.iso.datetime(),
  /** The digest of its input without the texts. */
  rulesHash: z.string().min(1),
  schemaVersion: z.literal(2),
});
type KeptPersonNow = z.infer<typeof KeptPersonNow>;

export const personNowHashOf = (input: PersonNowInput) =>
  inputsOf(PERSON_NOW_PROMPT, input);
const rulesHashOf = (input: PersonNowInput) =>
  personNowHashOf({ ...input, texts: [] });

/** The texts' words a number may come from: never a ref's digits. */
const supportOf = (input: PersonNowInput) => [
  input.name,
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
  if (unsupportedNumbersOf(words, [], supportOf(input)).length > 0) {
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

/** Whether what was written from an older text may still show: the same rules, and nothing he deleted or corrected since. */
const isStanding = (kept: KeptPersonNow, input: PersonNowInput) =>
  kept.rulesHash === rulesHashOf(input) &&
  !hasCorrectedSince(new Date(kept.readAt));

/** What his phone may show for `input`: written from exactly it, or the last one, still standing; undefined for neither. */
export function readPersonNow(
  ref: string,
  input: PersonNowInput,
  dir = PERSON_NOW_DIR
): PersonNow | undefined {
  const kept = readKept(ref, dir);
  return kept &&
    (kept.inputHash === personNowHashOf(input) || isStanding(kept, input))
    ? kept.personNow
    : undefined;
}

/** Writes the person now of each of `subjects` whose input has none yet (`writePageParts`). */
export const writePersonNow = ({
  dir = PERSON_NOW_DIR,
  ...given
}: Pick<
  PagePass<PersonNowInput, PersonNow>,
  "isEveryone" | "mayAsk" | "readInput" | "subjects"
> & { dir?: string }) =>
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
      // Read again and the same: what he deleted or corrected was none of it.
      if (hasCorrectedSince(new Date(kept.readAt))) {
        writeJson(pageFileOf(dir, ref), {
          ...kept,
          readAt: readAt.toISOString(),
        } satisfies KeptPersonNow);
      }
      return true;
    },
    isStillShown: (ref, input) => readPersonNow(ref, input, dir) !== undefined,
    prompt: PERSON_NOW_PROMPT,
    readsOf: (ref, input) =>
      readsOf(
        [
          ref,
          ...input.texts.flatMap((t) => t.passages.flatMap((p) => p.cites)),
        ].map((unit) => ({ source: "memory", unit }))
      ),
    shownOf: ({ shownUnder: _, ...told }) => told,
    timeoutMs: TIMEOUT_MS,
    write: (ref, personNow, { hash, input, readAt }) => {
      writeJson(pageFileOf(dir, ref), {
        generatedAt: clock().toISOString(),
        inputHash: hash,
        personNow,
        readAt: readAt.toISOString(),
        rulesHash: rulesHashOf(input),
        schemaVersion: 2,
      } satisfies KeptPersonNow);
    },
  });
