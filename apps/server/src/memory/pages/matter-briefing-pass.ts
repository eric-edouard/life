import { join } from "node:path";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { VISUALS_STATE_DIR } from "../../core/paths";
import { BLOCKS } from "../../wire/answer-blocks";
import { hasDeletedSince } from "../corrections/corrections";
import { begin, inputsOf, readsOf } from "../runs/run";
import { withOpenRefsOnly } from "../runs/visual-cache";
import { dayNow, localDate } from "../time/zone-store";
import { unsupportedNumbersOf } from "../units/quote-check";
import type { PagePass } from "./page-pass";
import { pageFileOf, writePageParts } from "./page-pass";

// The matter briefing (docs/glossary.md): what a matter's page opens with, one sentence, the pieces still open that no
// request covers, and at most one drawing. Kept under the digest of exactly what it was written from. When only the
// matter moved on, the last one shows until the next is written; once its open requests changed, its sentence and
// drawing go at once (they may count one he just answered); a deletion or a change of hidden sources takes all of it.
// Host builds the input (`host/matters/matter-briefing-inputs.ts`), for the pass and for the read that serves it.

export const MATTER_BRIEFINGS_DIR = join(VISUALS_STATE_DIR, "matters");
export const MATTER_BRIEFING_PROMPT = "matter-briefing.v2";

/** One hung call must not hold every later page. */
const TIMEOUT_MS = 3 * MIN;

/** One open request as the briefing is told it. */
interface ToldRequest {
  deadline: string | null;
  isDraft: boolean;
  question: string;
  title: string;
  why: string | null;
}

export interface MatterBriefingInput {
  /** What the call is told, and the digest's key. */
  told: {
    /** The matter itself (`matterToldOf`, `memory/matters/matter-briefing-input.ts`). */
    [more: string]: unknown;
    allowedRefs: string[];
    deadline: string | null;
    requests: ToldRequest[];
    watch?: {
      expects: string;
      until: string | null;
      who: string | null;
    } | null;
  };
  /** What decides whether a text written earlier may still show, never told. */
  shownUnder: {
    hiddenSources: string[];
    hiddenSubjects?: string;
    requestRefs: string[];
  };
}

const Words = z.string().trim();
const Briefing = z.object({
  headline: Words.min(1),
  parts: z.array(
    z.object({
      date: z.iso.date().nullable(),
      text: Words,
      title: Words.min(1),
    })
  ),
  visual: BLOCKS.visual.body.nullable(),
});
type Briefing = z.infer<typeof Briefing>;

/** What the page may show now: no headline or drawing once the open requests changed. */
export type MatterBriefing = Pick<Briefing, "parts"> &
  Partial<Pick<Briefing, "headline">> & { visual: Briefing["visual"] };

const KeptBriefing = z.object({
  briefing: Briefing,
  /** The days it was written knowing were ahead: once one has passed, it is written again. */
  days: z.array(z.iso.date()),
  inputHash: z.string().min(1),
  /** When its input was last read: a deletion since stops it standing for a newer one. */
  readAt: z.iso.datetime(),
  schemaVersion: z.literal(2),
  shownUnder: z.object({
    hiddenSources: z.array(z.string()),
    hiddenSubjects: z.string().optional(),
    requestRefs: z.array(z.string()),
  }),
});
type KeptBriefing = z.infer<typeof KeptBriefing>;

const hashOf = ({ told }: MatterBriefingInput) =>
  inputsOf(MATTER_BRIEFING_PROMPT, told);

const isSame = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** One of Life's own ids: a page never shows one. */
const LIFE_ID = /\b(?:dec|ep|matter|obs|unit)_[0-9a-f]{6,}/u;

/** A reply checked: its shape, no id of Life's, no long number the matter doesn't hold. Throws why not. */
export function checkedBriefing(
  reply: unknown,
  { told }: MatterBriefingInput
): Briefing {
  const briefing = Briefing.parse(reply);
  const words = [
    briefing.headline,
    ...briefing.parts.flatMap((p) => [p.title, p.text]),
    briefing.visual?.title ?? "",
    briefing.visual?.fallback ?? "",
  ];
  if (words.some((w) => LIFE_ID.test(w))) {
    throw new Error("it shows an id of Life's");
  }
  // Every word it was told but the refs, whose digits prove nothing.
  const support = JSON.stringify(
    { ...told, allowedRefs: [], id: "", people: [] },
    (key, value: unknown) => (key === "ref" ? undefined : value)
  ).replaceAll(/\]\(life:[^)]*\)/gu, "]");
  if (unsupportedNumbersOf(words, [], [support]).length > 0) {
    throw new Error("it states a number the matter doesn't hold");
  }
  return briefing;
}

const readKept = (id: string, dir: string) =>
  KeptBriefing.safeParse(readJson(pageFileOf(dir, id))).data;

/** What `id`'s page may show for `input`: written from exactly it, or what still stands of the last one; undefined for neither. */
export function readMatterBriefing(
  id: string,
  input: MatterBriefingInput,
  dir = MATTER_BRIEFINGS_DIR
): MatterBriefing | undefined {
  const kept = readKept(id, dir);
  if (!kept) {
    return undefined;
  }
  const { briefing, shownUnder } = kept;
  if (kept.inputHash === hashOf(input)) {
    return briefing;
  }
  if (
    !isSame(shownUnder.hiddenSources, input.shownUnder.hiddenSources) ||
    (shownUnder.hiddenSubjects ?? "") !==
      (input.shownUnder.hiddenSubjects ?? "") ||
    hasDeletedSince(new Date(kept.readAt))
  ) {
    return undefined;
  }
  if (!isSame(shownUnder.requestRefs, input.shownUnder.requestRefs)) {
    return { parts: briefing.parts, visual: null };
  }
  const allowed = new Set(input.told.allowedRefs);
  const isDrawingOpen = briefing.visual?.refs?.every((r) => allowed.has(r));
  return isDrawingOpen === false ? { ...briefing, visual: null } : briefing;
}

/** Writes the briefing of each of `subjects` whose matter changed or one of whose days has passed (`writePageParts`). */
export const writeMatterBriefings = ({
  canOpenRef,
  dir = MATTER_BRIEFINGS_DIR,
  ...given
}: Pick<
  PagePass<MatterBriefingInput, Briefing>,
  "isEveryone" | "mayAsk" | "readInput" | "subjects"
> & {
  canOpenRef: (bareRef: string) => Promise<boolean>;
  dir?: string;
}) =>
  writePageParts<MatterBriefingInput, Briefing>("matter-briefing", {
    ...given,
    begin: () =>
      begin("matter-briefing", "fast", {}, undefined, { ephemeral: true }),
    check: async (reply, input) => {
      const briefing = checkedBriefing(reply, input);
      const allowed = input.told.allowedRefs.map((r) =>
        r.slice("life:".length)
      );
      return {
        ...briefing,
        visual:
          briefing.visual &&
          (await withOpenRefsOnly(briefing.visual, allowed, canOpenRef)),
      };
    },
    dir,
    hashOf,
    isCurrent: (id, input, readAt) => {
      const kept = readKept(id, dir);
      const today = dayNow();
      if (
        kept?.inputHash !== hashOf(input) ||
        kept.days.some((d) => d < today) ||
        (input.told.watch !== null &&
          input.told.watch !== undefined &&
          localDate(kept.readAt) < today)
      ) {
        return false;
      }
      // Read again and the same: neither a deletion nor what he hid took anything of it.
      if (
        !isSame(
          kept.shownUnder.hiddenSources,
          input.shownUnder.hiddenSources
        ) ||
        (kept.shownUnder.hiddenSubjects ?? "") !==
          (input.shownUnder.hiddenSubjects ?? "") ||
        hasDeletedSince(new Date(kept.readAt))
      ) {
        writeJson(pageFileOf(dir, id), {
          ...kept,
          readAt: readAt.toISOString(),
          shownUnder: input.shownUnder,
        } satisfies KeptBriefing);
      }
      return true;
    },
    isStillShown: (id, input) =>
      readMatterBriefing(id, input, dir) !== undefined,
    prompt: MATTER_BRIEFING_PROMPT,
    readsOf: (id) => readsOf([{ source: "memory", unit: id }]),
    shownOf: ({ told }) => told,
    timeoutMs: TIMEOUT_MS,
    write: (id, briefing, { hash, input, readAt }) => {
      const { deadline, requests, watch } = input.told;
      const today = dayNow();
      const instants = [
        deadline,
        watch?.until ?? null,
        ...requests.map((r) => r.deadline),
      ];
      const days = [
        ...briefing.parts.flatMap((p) => p.date ?? []),
        ...instants.flatMap((i) => (i === null ? [] : localDate(i))),
        ...(watch === null || watch === undefined ? [] : [today]),
      ].filter((d) => d >= today);
      writeJson(pageFileOf(dir, id), {
        briefing,
        days: [...new Set(days)],
        inputHash: hash,
        readAt: readAt.toISOString(),
        schemaVersion: 2,
        shownUnder: input.shownUnder,
      } satisfies KeptBriefing);
    },
  });
