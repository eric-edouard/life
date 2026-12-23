import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { removeAllBut } from "../../core/files";
import { htmlTextOf } from "../../core/html-text";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { SituationPart } from "../../records/situation";
import type { VisualBody } from "../../wire/answer-blocks";
import { lifeRefsOf } from "../refs/refs";
import { begin, inputsOf, readsOf } from "../runs/run";
import {
  readVisualFile,
  VisualReply,
  visualFileOf,
  withOpenRefsOnly,
  writeVisualFile,
} from "../runs/visual-cache";
import { unsupportedNumbersOf } from "../units/quote-check";

// The person visual (docs/glossary.md): a person's or organization's page drawn from the texts it shows. The texts stay
// the truth; a drawing is kept under the digest of exactly what it was drawn from, so a text that changed, was deleted
// or hidden takes its drawing with it. Host builds the input (`host/matters/person-visuals.ts`) and gives it to the
// pass, to the check before writing and to the read that serves it.

export const PERSON_VISUALS_DIR = join(VISUALS_STATE_DIR, "people");
export const PERSON_VISUAL_PROMPT = "person-visual.v1";

const CONCURRENCY = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_TRIES = 2;
/** The second try waits this long, so a short provider problem doesn't use up both. */
const RETRY_AFTER = 5 * MIN;
/** One hung call must not hold every later page. */
const TIMEOUT_MS = 3 * MIN;

/** One text Life already wrote, under what it is (`label`); `name`, whose it is when not the subject's own. */
export interface PersonVisualText {
  label: "project" | "situation" | "story";
  name?: string;
  passages: SituationPart[];
}

/** All a drawing rests on, and its key: a new kind of text is one more entry of `texts`. */
export interface PersonVisualInput {
  kind: "organization" | "person";
  name: string;
  texts: PersonVisualText[];
}

/** The input for `ref` as the page shows it now; undefined when it has nothing to draw. Throws when it can't be read. */
export type ReadPersonVisualInput = (
  ref: string
) => Promise<PersonVisualInput | undefined>;

export const personVisualHashOf = (input: PersonVisualInput) =>
  inputsOf(PERSON_VISUAL_PROMPT, input);

const passagesOf = (input: PersonVisualInput) =>
  input.texts.flatMap((t) => t.passages);

/** The bare refs a drawing may link: those its texts cite or link. */
export const personVisualRefsOf = (input: PersonVisualInput) => [
  ...new Set(
    passagesOf(input).flatMap((p) => [...p.cites, ...lifeRefsOf(p.markdown)])
  ),
];

/** The texts' words a number may come from: never a ref's digits. */
const supportOf = (input: PersonVisualInput) => [
  input.name,
  ...input.texts.flatMap((t) => (t.name === undefined ? [] : [t.name])),
  ...passagesOf(input).map((p) =>
    p.markdown.replaceAll(/\]\(life:[^)]*\)/gu, "]")
  ),
];

/** Words a page shows or speaks from outside its text: an attribute's, or a style's `content`. */
const SHOWN_ATTRIBUTE =
  /\s(?:alt|aria-label|placeholder|title|value)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;
const STYLE_CONTENT = /content\s*:\s*(?:"([^"]*)"|'([^']*)')/giu;

const wordsOf = (visual: VisualBody) => [
  htmlTextOf(visual.html),
  ...[SHOWN_ATTRIBUTE, STYLE_CONTENT].flatMap((shown) =>
    [...visual.html.matchAll(shown)].map((m) => htmlTextOf(m[1] ?? m[2] ?? ""))
  ),
  visual.fallback,
  visual.title ?? "",
];

/** Refuses a drawing that states a long number its texts don't hold, or holds a script, whose words can't be checked. */
export function requireSupported(visual: VisualBody, input: PersonVisualInput) {
  if (/<script/iu.test(visual.html)) {
    throw new Error("the drawing holds a script");
  }
  if (unsupportedNumbersOf(wordsOf(visual), [], supportOf(input)).length > 0) {
    throw new Error("the drawing states a number its texts don't hold");
  }
}

const idOf = (ref: string) => ref.slice("person:".length);

/** The drawing kept for exactly `input`: undefined when none is, `visual: null` when plain text said it better. */
export function readPersonVisual(
  ref: string,
  input: PersonVisualInput,
  dir = PERSON_VISUALS_DIR
): { visual: VisualBody | null } | undefined {
  const kept = readVisualFile(dir, idOf(ref));
  return kept?.inputHash === personVisualHashOf(input)
    ? { visual: kept.visual }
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
 * Draws each of `subjects` whose shown texts have no drawing yet, two at a time; a page already drawn or judged plain
 * costs no call. The input is read again before the call and before the write, so words deleted or hidden meanwhile are
 * neither sent nor kept. `isEveryone`: `subjects` is everyone there is, so every file that is no longer a page's current
 * drawing goes at once (its words may be deleted ones); one whose input can't be read keeps its file and is skipped.
 */
export async function drawPersonVisuals({
  canOpenRef,
  dir = PERSON_VISUALS_DIR,
  isEveryone,
  readInput,
  subjects,
}: {
  canOpenRef: (bareRef: string) => Promise<boolean>;
  dir?: string;
  isEveryone: boolean;
  readInput: ReadPersonVisualInput;
  subjects: readonly string[];
}) {
  const unreadable = (ref: string, error: unknown) =>
    log("run.error", {
      ...errorOf(error),
      id: ref,
      step: "memory.person-visual",
    });
  const keep = new Set<string>();
  const due: string[] = [];
  for (const ref of subjects) {
    try {
      const input = await readInput(ref);
      if (input && readPersonVisual(ref, input, dir)) {
        keep.add(visualFileOf(dir, idOf(ref)));
      } else if (input && mayTry(personVisualHashOf(input))) {
        due.push(ref);
      }
    } catch (error) {
      keep.add(visualFileOf(dir, idOf(ref)));
      unreadable(ref, error);
    }
  }
  if (isEveryone) {
    await removeAllBut(dir, keep);
  }
  const counts = { failed: 0, generated: 0, plain: 0 };
  if (due.length === 0) {
    return counts;
  }

  const run = await begin("person-visual", "fast", {});
  let inARow = 0;
  const draw = async (ref: string) => {
    let hash: string | undefined;
    try {
      const input = await readInput(ref);
      if (!input || readPersonVisual(ref, input, dir)) {
        return;
      }
      hash = personVisualHashOf(input);
      const allowed = personVisualRefsOf(input);
      const reply = VisualReply.parse(
        await run.ask({
          dir: join(run.dir, idOf(ref)),
          // `today` and the refs are outside the key: the clock alone never redraws a page.
          input: {
            ...input,
            allowedRefs: allowed.map((r) => `life:${r}`),
            today: run.today,
          },
          prompt: PERSON_VISUAL_PROMPT,
          reads: readsOf(
            [ref, ...allowed].map((unit) => ({ source: "memory", unit }))
          ),
          timeoutMs: TIMEOUT_MS,
        })
      );
      if (reply.visual) {
        requireSupported(reply.visual, input);
      }
      const visual =
        reply.visual &&
        (await withOpenRefsOnly(reply.visual, allowed, canOpenRef));
      inARow = 0;
      const now = await readInput(ref);
      if (!now || personVisualHashOf(now) !== hash) {
        return;
      }
      writeVisualFile(dir, idOf(ref), {
        inputHash: hash,
        now: clock(),
        visual,
      });
      counts[visual ? "generated" : "plain"] += 1;
    } catch (error) {
      counts.failed += 1;
      inARow += 1;
      if (hash !== undefined) {
        failures.set(hash, {
          at: clock().getTime(),
          count: (failures.get(hash)?.count ?? 0) + 1,
        });
      }
      unreadable(ref, error);
    }
  };
  const queue = due.values();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const ref of queue) {
        await draw(ref);
        if (inARow >= MAX_CONSECUTIVE_FAILURES) {
          return;
        }
      }
    })
  );
  run.end({ ...counts, total: due.length });
  return counts;
}
