import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { VISUALS_STATE_DIR } from "../../core/paths";
import type { HistoryPart } from "../../records/history";
import type { PersonaLine } from "../../records/persona";
import { BLOCKS } from "../../wire/answer-blocks";
import { hasDeletedSince } from "../corrections/corrections";
import type { ExchangeCounts } from "../people/exchange-counts";
import { exchangeYearsOf } from "../people/exchange-counts";
import { begin, inputsOf, readsOf } from "../runs/run";
import { localDate } from "../time/zone-store";
import { locate, unsupportedNumbersOf } from "../units/quote-check";
import type { PagePass } from "./page-pass";
import { pageFileOf, writePageParts } from "./page-pass";

// The person portrait (docs/glossary.md): under the person now, one picture, what someone is like with the owner with
// their own words, and their years. It is told from the closed months, the story and the persona, so no key says whose
// deleted words it may hold: any deletion hides it until its inputs are read again (`isShown`). Host builds the input
// and says whether it may show (`host/matters/person-portrait-inputs.ts`).

export const PERSON_PORTRAIT_DIR = join(VISUALS_STATE_DIR, "portraits");
export const PERSON_PORTRAIT_PROMPT = "person-portrait.v2";

/** One hung call must not hold every later page. */
const TIMEOUT_MS = 10 * MIN;
/** What the page has room for (the prompt asks for no more). */
const MOST_LINES = 3;

interface PortraitMonth {
  month: string;
  parts: {
    quotes: Pick<HistoryPart["quotes"][number], "at" | "text" | "writer">[];
    summary: string;
  }[];
}

/** What the personal add-ons hold of someone, and which of them gave it (`addOns`). */
export interface PortraitMaterial {
  addOns: string[];
  months: PortraitMonth[];
  persona?: {
    gist: string;
    lines: { facet: PersonaLine["facet"]; text: string }[];
  };
  story?: string;
}

/** All it rests on, and its key: his standing instructions (`instructions`) are in it, the clock is not. */
export interface PersonPortraitInput {
  addOns: string[];
  instructions?: string;
  material: Omit<PortraitMaterial, "addOns"> & {
    daysByYear: { days: number; year: number }[];
  };
  name: string;
}

/**
 * `material` as the portrait is told it, with the days counted up to its newest month (so the running year moves nothing).
 * Undefined with no month. Months before their first counted message are left out, and the story told from them too:
 * some early chats are credited to the wrong person (#4938).
 */
export function portraitInputOf(
  { addOns, months: all, story, ...material }: PortraitMaterial,
  rows: readonly ExchangeCounts[],
  about: Pick<PersonPortraitInput, "instructions" | "name">
): PersonPortraitInput | undefined {
  const counted = exchangeYearsOf(rows);
  const first = counted && localDate(counted.firstAt).slice(0, 7);
  const months = all.filter((m) => first === undefined || m.month >= first);
  const newest = months
    .map((m) => m.month)
    .toSorted()
    .at(-1);
  if (newest === undefined) {
    return undefined;
  }
  const closed = rows.map((r) => ({
    ...r,
    days: r.days.filter((d) => d.slice(0, 7) <= newest),
  }));
  return {
    addOns,
    ...about,
    material: {
      ...material,
      daysByYear: exchangeYearsOf(closed)?.daysByYear ?? [],
      months,
      ...(story !== undefined && months.length === all.length ? { story } : {}),
    },
  };
}

const Words = z.string().trim().min(1);
const Year = z.int().min(1900).max(2200);

const PortraitReply = z.object({
  about: z.object({
    lines: z.array(z.object({ text: Words, title: Words })).min(1),
    quote: z.object({ text: z.string() }).nullable(),
    title: Words,
  }),
  picture: z.object({ caption: Words, html: Words, title: Words }).nullable(),
  years: z.array(z.object({ from: Year, text: Words, to: Year })).min(1),
});

/** What the file keeps and his phone gets: the reply checked, its quote's writer and day taken from the record. */
const Portrait = PortraitReply.extend({
  about: PortraitReply.shape.about.extend({
    quote: z
      .object({ at: z.iso.date(), by: z.string(), text: z.string() })
      .nullable(),
  }),
});
type Portrait = z.infer<typeof Portrait>;

const KeptPortrait = z.object({
  addOns: z.array(z.string()),
  generatedAt: z.iso.datetime(),
  inputHash: z.string().min(1),
  portrait: Portrait,
  /** When its inputs were last read: a deletion since hides it. */
  readAt: z.iso.datetime(),
  schemaVersion: z.literal(1),
  /** Since when his phone could show this one or one it replaced while shown: an open page drops a portrait from before. */
  shownSince: z.iso.datetime(),
});
type KeptPortrait = z.infer<typeof KeptPortrait>;

export const personPortraitHashOf = (input: PersonPortraitInput) =>
  inputsOf(PERSON_PORTRAIT_PROMPT, input);

/** What the picture may never hold: code, links, an outside address, and shapes drawn elsewhere (`<use>` lost its colours in a try). */
const REFUSED_IN_PICTURE = [
  /<\s*\/?\s*(?:a|base|defs|embed|form|iframe|image|img|link|meta|object|script|use)(?![\w-])/iu,
  /[\s"'/]on[a-z]+\s*=/iu,
  /(?:href|src|srcset)\s*=/iu,
  /https?:/iu,
  /\/\//u,
  /(?:image-set|url)\s*\(/iu,
  /@import/iu,
];
/** A namespace names a vocabulary; nothing is fetched from it. */
const NAMESPACE =
  /\sxmlns(?::\w+)?\s*=\s*(["'])http:\/\/www\.w3\.org\/[\w/]+\1/giu;

/** The words a reader sees in `html`, and those its styles write. */
const wordsIn = (html: string) => [
  ...[...html.matchAll(/content\s*:\s*(["'])(.*?)\1/giu)].map(
    (written) => written[2] ?? ""
  ),
  html
    .replaceAll(/<style[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/giu, "\n")
    .replaceAll(/<[^>]*>/gu, "\n")
    .replaceAll(/&#x?[\da-f]+;/giu, " "),
];

function checkPicture(picture: NonNullable<Portrait["picture"]>) {
  // The one contract of every visual on his phone; the caption stands for its fallback.
  BLOCKS.visual.body.parse({
    fallback: picture.caption,
    html: picture.html,
    title: picture.title,
  });
  const html = picture.html.replaceAll(NAMESPACE, "");
  if (REFUSED_IN_PICTURE.some((refused) => refused.test(html))) {
    throw new Error("its picture holds code, a link or an outside address");
  }
}

/** The years newest first. Throws when one runs backwards, overlaps another, or is outside the years its material tells of. */
function yearsOf(
  years: Portrait["years"],
  { daysByYear, months }: PersonPortraitInput["material"]
) {
  const told = months.map((m) => Number(m.month.slice(0, 4)));
  const first = Math.min(...daysByYear.map((y) => y.year), ...told);
  const last = Math.max(...told);
  const newestFirst = years.toSorted((a, b) => b.from - a.from);
  const isReal = newestFirst.every(
    (y, i) =>
      y.from <= y.to &&
      y.from >= first &&
      y.to <= last &&
      (i === 0 || y.to < (newestFirst[i - 1]?.from ?? 0))
  );
  if (!isReal) {
    throw new Error("its years are not the years there are");
  }
  return newestFirst;
}

/** The quote as the months hold it, theirs alone; null when they hold none like it. */
function quoteOf(text: string, { material, name }: PersonPortraitInput) {
  for (const q of material.months.flatMap((m) =>
    m.parts.flatMap((p) => p.quotes)
  )) {
    const found = q.writer === "them" ? locate(text, [q.text]) : null;
    if (found) {
      return { at: localDate(q.at), by: name, text: found.verbatim };
    }
  }
  return null;
}

/** The texts a number may come from: never a digest or a ref. */
const supportOf = ({ material, name }: PersonPortraitInput) => [
  name,
  material.story ?? "",
  material.persona?.gist ?? "",
  ...(material.persona?.lines.map((l) => l.text) ?? []),
  ...material.daysByYear.flatMap((y) => [`${y.year}`, `${y.days}`]),
  ...material.months.flatMap((m) => [
    m.month,
    ...m.parts.flatMap((p) => [
      p.summary,
      ...p.quotes.flatMap((q) => [q.text, localDate(q.at)]),
    ]),
  ]),
];

/** A reply checked: its shape, its picture, its years and its long numbers. A quote they never wrote is dropped; the rest throws why not. */
export function checkedPersonPortrait(
  reply: unknown,
  input: PersonPortraitInput
): Portrait {
  const { about, picture, years } = PortraitReply.parse(reply);
  if (picture) {
    checkPicture(picture);
  }
  const lines = about.lines.slice(0, MOST_LINES);
  const words = [
    about.title,
    ...lines.flatMap((l) => [l.title, l.text]),
    ...years.map((y) => y.text),
    ...(picture
      ? [picture.title, picture.caption, ...wordsIn(picture.html)]
      : []),
  ];
  if (unsupportedNumbersOf(words, [], supportOf(input)).length > 0) {
    throw new Error("it states a number its material doesn't hold");
  }
  return {
    about: {
      lines,
      quote: about.quote && quoteOf(about.quote.text, input),
      title: about.title,
    },
    picture,
    years: yearsOf(years, input.material),
  };
}

const readKept = (ref: string, dir: string) =>
  KeptPortrait.safeParse(readJson(pageFileOf(dir, ref))).data;

/** What a reader checks a kept portrait against: the add-ons on now, and when he last asked for care about them. */
export interface PortraitStanding {
  addOnsOn: readonly string[];
  sensitiveAt?: number;
}

const isShown = (
  kept: KeptPortrait,
  { addOnsOn, sensitiveAt }: PortraitStanding
) => {
  const readAt = Date.parse(kept.readAt);
  return (
    !hasDeletedSince(new Date(readAt)) &&
    kept.addOns.every((a) => addOnsOn.includes(a)) &&
    (sensitiveAt === undefined || sensitiveAt < readAt)
  );
};

/** The portrait his phone may show of `ref`; undefined when none is kept or it is hidden. */
export function readPersonPortrait(
  ref: string,
  standing: PortraitStanding,
  dir = PERSON_PORTRAIT_DIR
) {
  const kept = readKept(ref, dir);
  return kept && isShown(kept, standing)
    ? { ...kept.portrait, shownSince: kept.shownSince }
    : undefined;
}

/**
 * Draws the portrait of each of `subjects` whose input has none yet (`writePageParts`), on the chosen engine's deep
 * model whatever `memoryTier` says. One hidden whose input is still the same shows again with no call.
 */
export const writePersonPortrait = ({
  dir = PERSON_PORTRAIT_DIR,
  engine,
  standingOf,
  ...given
}: Pick<
  PagePass<PersonPortraitInput, Portrait>,
  "isEveryone" | "mayAsk" | "readInput" | "subjects"
> & {
  dir?: string;
  engine?: Parameters<typeof begin>[3];
  standingOf: (ref: string) => Promise<PortraitStanding>;
}) => {
  const readShown = async (ref: string) =>
    readPersonPortrait(ref, await standingOf(ref), dir);
  return writePageParts<PersonPortraitInput, Portrait>("person-portrait", {
    ...given,
    begin: () =>
      begin("person-portrait", "deep", {}, engine, {
        // Asked once: a timeout never sends the same words again unread.
        ephemeral: true,
        isTierPinned: true,
      }),
    check: checkedPersonPortrait,
    dir,
    hashOf: personPortraitHashOf,
    isCurrent: async (ref, input, readAt) => {
      const kept = readKept(ref, dir);
      if (kept?.inputHash !== personPortraitHashOf(input)) {
        return false;
      }
      // Read again and the same: a deletion took nothing of it, and it already follows a line asking for care.
      if ((await readShown(ref)) === undefined) {
        writeJson(pageFileOf(dir, ref), {
          ...kept,
          readAt: readAt.toISOString(),
        } satisfies KeptPortrait);
      }
      return true;
    },
    isStillShown: async (ref) => (await readShown(ref)) !== undefined,
    prompt: PERSON_PORTRAIT_PROMPT,
    readsOf: (ref, { material }) =>
      readsOf(
        [ref, ...material.months.map((m) => `${ref}/${m.month}`)].map(
          (unit) => ({ source: "memory", unit })
        )
      ),
    // `addOns` is only in the key: which switches it rests on says nothing about them.
    shownOf: ({ instructions, material, name }) => ({
      ...(instructions === undefined ? {} : { instructions }),
      material,
      name,
    }),
    timeoutMs: TIMEOUT_MS,
    write: async (ref, portrait, { hash, input, readAt }) => {
      const replaced = await readShown(ref);
      writeJson(pageFileOf(dir, ref), {
        addOns: input.addOns,
        generatedAt: clock().toISOString(),
        inputHash: hash,
        portrait,
        readAt: readAt.toISOString(),
        schemaVersion: 1,
        shownSince: replaced?.shownSince ?? readAt.toISOString(),
      } satisfies KeptPortrait);
    },
  });
};
