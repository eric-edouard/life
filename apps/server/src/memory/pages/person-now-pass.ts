import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJson, removeAllBut, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { SituationPart } from "../../records/situation";
import { hasDeletedSince } from "../corrections/corrections";
import { begin, inputsOf, readsOf } from "../runs/run";
import { visualFileOf } from "../runs/visual-cache";
import { unsupportedNumbersOf } from "../units/quote-check";

// The person now (docs/glossary.md): the top of a person's or organization's page, where things stand and the last
// days, written from the texts the page shows. The texts stay the truth; it is kept under the digest of exactly what it
// was written from, so a text that changed, was deleted or hidden takes it along. Host builds the input
// (`host/matters/person-now-inputs.ts`) and gives it to the pass, to the check before writing and to the read that
// serves it.

export const PERSON_NOW_DIR = join(VISUALS_STATE_DIR, "people");
export const PERSON_NOW_PROMPT = "person-now.v1";

const CONCURRENCY = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_TRIES = 2;
/** The second try waits this long, so a short provider problem doesn't use up both. */
const RETRY_AFTER = 5 * MIN;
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

/** The input for `ref` as the page shows it now; undefined when it has nothing to say. Throws when it can't be read. */
export type ReadPersonNowInput = (
  ref: string
) => Promise<PersonNowInput | undefined>;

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

const idOf = (ref: string) => ref.slice("person:".length);
const fileOf = (dir: string, ref: string) => visualFileOf(dir, idOf(ref));

/** What is kept for exactly `input`; undefined when nothing is. */
export function readPersonNow(
  ref: string,
  input: PersonNowInput,
  dir = PERSON_NOW_DIR
): PersonNow | undefined {
  const kept = KeptPersonNow.safeParse(readJson(fileOf(dir, ref))).data;
  return kept?.inputHash === personNowHashOf(input)
    ? kept.personNow
    : undefined;
}

/** Failures by input hash, since the host started. */
const failures = new Map<string, { at: number; count: number }>();

const mayTry = (hash: string) => {
  const failed = failures.get(hash);
  return (
    !failed ||
    (failed.count < MAX_TRIES && clock().getTime() - failed.at >= RETRY_AFTER)
  );
};

/**
 * Writes the person now of each of `subjects` whose input has none yet, two at a time; an unchanged one costs no call.
 * The input is read again before the call and before the write, so words deleted or hidden meanwhile are neither sent
 * nor kept. `mayAsk`: whether the engine can be asked now (signed in, under its reserve), read before each call and
 * after a failed one: when it can't, the pass stops and no try is counted. `isEveryone`: `subjects` is everyone there
 * is, so every file that is no longer current goes at once (its words may be deleted ones); one whose input can't be
 * read keeps its file and is skipped.
 */
export async function writePersonNow({
  dir = PERSON_NOW_DIR,
  isEveryone,
  mayAsk,
  readInput,
  subjects,
}: {
  dir?: string;
  isEveryone: boolean;
  mayAsk: () => Promise<boolean>;
  readInput: ReadPersonNowInput;
  subjects: readonly string[];
}) {
  // An engine that can't say whether it is signed in passes, as an unread quota does.
  const isAnswering = () => mayAsk().catch(() => true);
  const failed = (ref: string, error: unknown) =>
    log("run.error", { ...errorOf(error), id: ref, step: "memory.person-now" });
  const keep = new Set<string>();
  const due: string[] = [];
  for (const ref of subjects) {
    try {
      const input = await readInput(ref);
      if (input && readPersonNow(ref, input, dir)) {
        keep.add(fileOf(dir, ref));
      } else if (input && mayTry(personNowHashOf(input))) {
        due.push(ref);
      }
    } catch (error) {
      keep.add(fileOf(dir, ref));
      failed(ref, error);
    }
  }
  if (isEveryone) {
    await removeAllBut(dir, keep);
  }
  const counts = { failed: 0, written: 0 };
  if (due.length === 0 || !(await isAnswering())) {
    return counts;
  }

  const run = await begin("person-now", "fast", {});
  let inARow = 0;
  let isStopped = false;
  const write = async (ref: string) => {
    let hash: string | undefined;
    const readAt = clock();
    try {
      const input = await readInput(ref);
      if (!input || readPersonNow(ref, input, dir)) {
        return;
      }
      if (!(await isAnswering())) {
        isStopped = true;
        return;
      }
      hash = personNowHashOf(input);
      const reply = await run.ask({
        dir: join(run.dir, idOf(ref)),
        // `today` is outside the key: the clock alone never writes a page again.
        input: { ...input, today: run.today },
        prompt: PERSON_NOW_PROMPT,
        reads: readsOf(
          [
            ref,
            ...input.texts.flatMap((t) => t.passages.flatMap((p) => p.cites)),
          ].map((unit) => ({ source: "memory", unit }))
        ),
        timeoutMs: TIMEOUT_MS,
      });
      const personNow = checkedPersonNow(reply, input, run.today);
      inARow = 0;
      const now = await readInput(ref);
      if (!now || personNowHashOf(now) !== hash || hasDeletedSince(readAt)) {
        return;
      }
      writeJson(fileOf(dir, ref), {
        generatedAt: clock().toISOString(),
        inputHash: hash,
        personNow,
        schemaVersion: 1,
      } satisfies z.infer<typeof KeptPersonNow>);
      counts.written += 1;
    } catch (error) {
      failed(ref, error);
      if (!(await isAnswering())) {
        isStopped = true;
        return;
      }
      counts.failed += 1;
      inARow += 1;
      if (hash !== undefined) {
        failures.set(hash, {
          at: clock().getTime(),
          count: (failures.get(hash)?.count ?? 0) + 1,
        });
      }
    }
  };
  const queue = due.values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const ref of queue) {
        await write(ref);
        if (isStopped || inARow >= MAX_CONSECUTIVE_FAILURES) {
          return;
        }
      }
    })
  );
  run.end({ ...counts, total: due.length });
  return counts;
}
