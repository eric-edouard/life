import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { SituationPart } from "../../records/situation";
import { begin, inputsOf, readsOf } from "../runs/run";
import { unsupportedNumbersOf } from "../units/quote-check";
import type { PagePass } from "./page-pass";
import { pageFileOf, writePageParts } from "./page-pass";

// The person now (docs/glossary.md): the top of a person's or organization's page, where things stand and the last
// days, written from the texts the page shows. The texts stay the truth; it is kept under the digest of exactly what it
// was written from, so a text that changed, was deleted or hidden takes it along. Host builds the input
// (`host/matters/person-now-inputs.ts`) and gives it to the pass, to the check before writing and to the read that
// serves it.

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
  schemaVersion: z.literal(1),
});

export const personNowHashOf = (input: PersonNowInput) =>
  inputsOf(PERSON_NOW_PROMPT, input);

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

/** What is kept for exactly `input`; undefined when nothing is. */
export function readPersonNow(
  ref: string,
  input: PersonNowInput,
  dir = PERSON_NOW_DIR
): PersonNow | undefined {
  const kept = KeptPersonNow.safeParse(readJson(pageFileOf(dir, ref))).data;
  return kept?.inputHash === personNowHashOf(input)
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
    isCurrent: (ref, input) => readPersonNow(ref, input, dir) !== undefined,
    prompt: PERSON_NOW_PROMPT,
    readsOf: (ref, input) =>
      readsOf(
        [
          ref,
          ...input.texts.flatMap((t) => t.passages.flatMap((p) => p.cites)),
        ].map((unit) => ({ source: "memory", unit }))
      ),
    shownOf: (input) => input,
    timeoutMs: TIMEOUT_MS,
    write: (ref, personNow, { hash }) => {
      writeJson(pageFileOf(dir, ref), {
        generatedAt: clock().toISOString(),
        inputHash: hash,
        personNow,
        schemaVersion: 1,
      } satisfies z.infer<typeof KeptPersonNow>);
    },
  });
