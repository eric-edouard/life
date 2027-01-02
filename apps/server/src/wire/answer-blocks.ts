import { z } from "zod";

import { digitsOf } from "../core/phone-digits";
import {
  CATALOG,
  FileName,
  LIFE,
  PHONE_PAGES,
  VISUAL_FALLBACK_MAX_BYTES,
  VISUAL_HTML_MAX_BYTES,
  VISUAL_REFS_MAX,
} from "./answer-block-constants";
import type { FencedBlock } from "./answer-block-splitter";
import { SETTING_DEFINITIONS } from "./settings/setting-definitions";

export { PHONE_PAGES } from "./answer-block-constants";
export { blockSplitter, type FencedBlock } from "./answer-block-splitter";

// The main session's answer (Life v4): its Markdown, with Life's own components as fenced blocks, ```life:<kind>
// around the component's JSON. One catalog, one splitter: the agent service checks each block when
// its fence closes (`agent-service/main-session/main-session.ts`) and the phone draws only those that pass. Refs are `life:<ref>`, the one ref
// grammar (`parseRef`). No style, and nothing in a block acts but Life's own items.

/** A phone number's allowed characters; dialable when it holds 7 to 15 digits. */
const PHONE_NUMBER = /^\+?[\d\s().-]+$/;
const hasDialableDigits = (number: string) => {
  const digits = digitsOf(number).length;
  return PHONE_NUMBER.test(number) && digits >= 7 && digits <= 15;
};

/** A ref written `life:<ref>`; one written bare, as `read_pending_owner_requests` gives an ask's `ref`, is taken as the same ref. */
const LifeRef = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .transform((r) => (r.startsWith(LIFE) ? r : `${LIFE}${r}`))
  .refine((r) => r.length <= 300, {
    message: "normalized life: ref must be at most 300 characters",
  });

/** What a settings block may name: a setting's key or a phone page. */
const SETTINGS_BLOCK_KEYS = [
  ...PHONE_PAGES,
  ...SETTING_DEFINITIONS.filter((d) => d.isUnlisted !== true).map((d) => d.key),
] as const;
/** An installed plugin's setting (`listPluginSettingRows`); the apps draw nothing for a plugin no longer there. */
const PLUGIN_SETTING_KEY = /^plugin\.[^.\s]+\.[^.\s]+$/;

/** What one of several questions is called, on its answered line and in his reply (`<name>: <answer>`). */
const QuestionName = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^:\n]+$/, "a question's `name` has no colon");

/** One written twice is one: the phone draws it once. */
const TWO_ANSWERS = "at least two different `answers`";

/** One of a question block's `questions`. */
const AskedQuestion = z
  .object({
    answers: z
      .array(
        z
          .object({
            answer: z.string().trim().min(1).max(80),
            why: z.string().trim().min(1).max(140).optional(),
          })
          .strict()
      )
      .min(2)
      .max(4)
      .refine((all) => new Set(all.map((a) => a.answer)).size > 1, TWO_ANSWERS),
    name: QuestionName.optional(),
    question: z.string().trim().min(1).max(160).optional(),
    recommended: z.string().trim().min(1).max(80).optional(),
    several: z.boolean().optional(),
  })
  .strict()
  .refine(
    (q) =>
      (q.recommended ?? "") === "" ||
      q.answers.some((a) => a.answer === q.recommended),
    { message: "`recommended` is one of `answers`" }
  );

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** One quick contact: who to call, their dialable number, avatar shape (`kind`), and optional `life:` ref. */
const ContactItem = z
  .object({
    kind: z.enum(["person", "organization"]).optional(),
    name: z.string().trim().min(1).max(120),
    number: z.string().trim().min(1).max(40).refine(hasDialableDigits, {
      message: "a contact `number` must be a phone number (7–15 digits)",
    }),
    ref: LifeRef.optional(),
  })
  .strict();

/** Single contact object `{name, number, ...}` normalizes to `{contacts: [...]}` so one or several share one shape. */
const contactShapeOf = (body: unknown): unknown => {
  if (!isRecord(body) || body.contacts !== undefined) {
    return body;
  }
  if (body.name !== undefined || body.number !== undefined) {
    return { contacts: [body] };
  }
  return body;
};

const isWebUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
};

/** One web link card: safe http(s) URL, optional title, standout keyFact, and short line. */
const LinkItem = z
  .object({
    keyFact: z.string().trim().min(1).max(80).optional(),
    line: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    url: z.string().trim().min(1).max(2000).refine(isWebUrl, {
      message: "a link `url` must be an http or https URL",
    }),
  })
  .strict();

/** Single link object `{url, ...}` normalizes to `{links: [...]}` so one or several share one shape. */
const linksShapeOf = (body: unknown): unknown => {
  if (!isRecord(body) || body.links !== undefined) {
    return body;
  }
  if (body.url !== undefined) {
    return { links: [body] };
  }
  return body;
};

/**
 * The two spellings of a question that say exactly one thing, read into the shape the phone draws before the checks: a
 * plain question with its `name`, `question` or `several` beside `answers` is one of `questions`, and a bare string among
 * a question's `answers` is its `answer`. Anything else is left for the strict shape to refuse.
 */
const questionShapeOf = (body: unknown): unknown => {
  if (!isRecord(body)) {
    return body;
  }
  let read = body;
  const { answers, name, question, recommended, several, ...rest } = body;
  if (
    answers !== undefined &&
    rest.questions === undefined &&
    (name ?? question ?? several) !== undefined
  ) {
    read = {
      ...rest,
      questions: [{ answers, name, question, recommended, several }],
    };
  }
  if (!Array.isArray(read.questions)) {
    return read;
  }
  const questions: unknown[] = read.questions;
  return {
    ...read,
    questions: questions.map((q) =>
      isRecord(q) && Array.isArray(q.answers)
        ? {
            ...q,
            answers: q.answers.map((a: unknown) =>
              typeof a === "string" ? { answer: a } : a
            ),
          }
        : q
    ),
  };
};

/**
 * Each component's body, by kind, with the catalog version it came in, and the main session's guide to it (when to
 * write it, its fields and limits) with one `example` its checks pass: the brief is written from these
 * (`agent-service/main-session/main-session.ts`). A block names a kind of content (a place, words to
 * say, things that wait), never a look; how it looks is the app's. A new need first extends an
 * existing block or a new ref type that `items` draws; a new block only when no existing kind fits.
 */
export const BLOCKS = {
  /** One or several phone contacts to call: person (circle) or organization (rounded square) avatar, name, bold number, glass call button. */
  contact: {
    body: z.preprocess(
      contactShapeOf,
      z
        .object({
          contacts: z.array(ContactItem).min(1).max(8),
        })
        .strict()
    ),
    example: {
      kind: "organization",
      name: "Made Up Clinic",
      number: "+33 1 42 68 50 00",
    },
    guide:
      'one or several phone contacts to call instead of Markdown `tel:` links: `{name, number, kind?, ref?}` or `{contacts: [...]}` (1 to 8), `kind` `"person"` (default) or `"organization"`, optional `ref` (`life:person:…`) when resolved in Life; the phone dials only on an explicit tap',
    since: 6,
  },
  /** Files an agent made or found for him, each opened and shared from its own page. */
  files: {
    body: z
      .array(
        z
          .object({
            file: z.string().regex(/^file_[0-9a-f]{64}$/),
            name: FileName,
            size: z.int().min(0).optional(),
            type: z.string().max(200).optional(),
          })
          .strict()
      )
      .min(1)
      .max(10),
    example: [{ file: `file_${"0a".repeat(32)}`, name: "Rent 2026.xlsx" }],
    guide:
      "a document, spreadsheet or any file but an image, made or found for him, that he opens and shares on his phone: 1 to 10 of `{file, name}`, exactly as `keep_file` gives them; a path on this computer opens nothing there",
    since: 8,
  },
  /** Things that wait: asks, matters, their steps, his reminders, drawn live in their states. */
  items: {
    body: z.array(LifeRef).min(1).max(8),
    example: ["life:move:matter_0a1b2c3d4e5f/obs_0a1b2c3d4e5f"],
    guide:
      "what waits on him (what he must answer, decide or do), drawn live with their answers: 1 to 8 refs, the most pressing first, each ask's `ref` exactly as `read_pending_owner_requests` gives it (its order is already the most pressing first: a small `limit` is enough), an ask (a step by its `move:` ref), a matter, or `life:voices` (folds all waiting voices into one tappable row that opens the voice naming flow directly; never list voice refs one by one); an ask his Later holds, a closed card, a unit or a message is never drawn. Or the reminders he asks for, each `life:` and its id, a second block past 8. Each row shows its title, question and date: never list them again in words",
    since: 1,
  },
  /** One or several web links drawn as tappable LinkCards (threads, reports, PRs, bookings, pages). */
  links: {
    body: z.preprocess(
      linksShapeOf,
      z
        .object({
          links: z.array(LinkItem).min(1).max(8),
        })
        .strict()
    ),
    example: {
      line: "Review summary and deployment notes",
      title: "Release check",
      url: "https://github.com/example/repo/pull/42",
    },
    guide:
      "one or several web links to surface as tappable cards (agent threads, published reports, PRs, bookings, pages) instead of bare URLs: `{url, title?, keyFact?, line?}` or `{links: [...]}` (1 to 8), `url` an `http`/`https` URL; optional `title`, `keyFact` (one standout fact like a time or price), `line` (one short line)",
    since: 7,
  },
  /** Photos Life holds, as file refs. */
  pictures: {
    body: z.array(LifeRef).min(1).max(20),
    example: ["life:file:whatsapp:1"],
    guide:
      "photos Life holds, when he asks to see one: 1 to 20 file refs (`life:file:…`)",
    since: 1,
  },
  /** Somewhere to go: its name and address, from Life or the web (the phone opens the maps). */
  place: {
    body: z
      .object({
        address: z.string().trim().min(1).max(300),
        name: z.string().trim().min(1).max(120),
      })
      .strict(),
    example: { address: "1 Made Up Road, Testville", name: "Made Up Clinic" },
    guide:
      "whenever he asks where somewhere is or how to get there (his dentist, a shop, a hotel), the likeliest one (the one he goes to, else the nearest to where he is), never words alone: its `name` and `address`, from Life or, when Life has no address, the web; the phone opens the maps",
    since: 1,
  },
  /**
   * Life's question's likely answers, each sent as his words on a tap; `recommended`, one of them, drawn first. It stays
   * open until his answer or `settles`, the older questions Life now knows the answer of, by entry (`openQuestionsOf`),
   * one of several by its `name`; alone, it draws nothing. `how`: how Life knows. `questions`, instead of `answers`: 1 to
   * 4 at once, or one whose answers are explained (`why`) or may be `several`; his picks come back as one reply, a line
   * `<name>: <answer>` each (`answeredNamesOf`).
   */
  question: {
    body: z.preprocess(
      questionShapeOf,
      z
        .object({
          answers: z
            .array(z.string().trim().min(1).max(80))
            .min(2)
            .max(4)
            .refine((all) => new Set(all).size > 1, TWO_ANSWERS)
            .optional(),
          questions: z
            .array(AskedQuestion)
            .min(1)
            .max(4)
            .refine(
              (all) =>
                all.length === 1 ||
                (all.every(
                  (q) => (q.name ?? "") !== "" && (q.question ?? "") !== ""
                ) &&
                  new Set(all.map((q) => q.name?.toLowerCase())).size ===
                    all.length),
              {
                message:
                  "several `questions` each have a `question` and a `name` of their own",
              }
            )
            .optional(),
          recommended: z.string().trim().min(1).max(80).optional(),
          settles: z
            .array(
              z
                .object({
                  entry: z.int().min(1),
                  how: z.string().trim().min(1).max(120).optional(),
                  name: QuestionName.optional(),
                })
                .strict()
            )
            .min(1)
            .max(20)
            .optional(),
        })
        .strict()
        .refine(
          (q) =>
            !(q.answers && q.questions) &&
            (q.answers ?? q.questions ?? q.settles) !== undefined,
          {
            message:
              "a question has `answers` or `questions`, `settles`, or one of them with `settles`",
          }
        )
        .refine(
          (q) =>
            (q.recommended ?? "") === "" ||
            q.answers?.includes(q.recommended ?? "") === true,
          {
            message: "`recommended` is one of `answers`",
          }
        )
    ),
    example: { answers: ["Yes", "No"], recommended: "Yes" },
    guide:
      'a question he answers with a tap, right after the words that lead to it. A plain one: 2 to 4 short `answers`, optional `recommended`, one of them, the question itself in those words. Or `questions`, 1 to 4 of `{name, question, answers: [{answer, why}], recommended, several}`: `why` one short sentence on what that answer means for him, `several` true when more than one can be picked, `name` one or two words ("Train"). One alone needs no `name` or `question`, the words before it ask; several each need both. One block an answer. The phone always adds a way to answer in his own words, so no "Other". It stays tappable while the conversation goes on, and his answers come back as one reply, maybe not to every question. `settles`, `[{entry, name, how}]`: Life\'s open questions whose answer is now known, or that no longer matter, `name` only for one of several, `how` a few words on how Life knows, shown to him in its place; a block with `settles` alone shows nothing itself',
    since: 1,
  },
  /**
   * Life's settings, drawn by the phone (`keys`: only those, each a setting's key or a page the phone holds itself,
   * `PHONE_PAGES`; none: a row to Settings).
   */
  settings: {
    body: z
      .object({
        keys: z
          .array(
            z.union([
              z.enum(SETTINGS_BLOCK_KEYS),
              z.string().regex(PLUGIN_SETTING_KEY),
            ])
          )
          .max(20)
          .optional(),
      })
      .strict(),
    example: { keys: ["phone.appearance", "connection"] },
    guide:
      "Life's settings: optional `keys`: settings' keys as `read_settings` lists them, or a page of his phone (`permissions`, `connection`, `diagnostics`, `phone-backup`, `pair`)",
    since: 1,
  },
  /**
   * A bespoke HTML/CSS/SVG/local-JS visual rendered in an isolated offline WebView on the phone: fragment-only HTML
   * wrapped by the host in Life's brand tokens (`assets/brand/tokens.css`) and layout helpers, with a required plain
   * `fallback` and optional read-only `refs` that `<a href="life:...">` links may open on a trusted tap.
   */
  visual: {
    body: z
      .object({
        fallback: z
          .string()
          .trim()
          .min(1)
          .refine(
            (s) => Buffer.byteLength(s, "utf8") <= VISUAL_FALLBACK_MAX_BYTES,
            {
              message: `fallback must be at most ${VISUAL_FALLBACK_MAX_BYTES} UTF-8 bytes`,
            }
          ),
        html: z
          .string()
          .trim()
          .min(1)
          .refine(
            (s) => Buffer.byteLength(s, "utf8") <= VISUAL_HTML_MAX_BYTES,
            {
              message: `html must be at most ${VISUAL_HTML_MAX_BYTES} UTF-8 bytes`,
            }
          ),
        refs: z.array(LifeRef).max(VISUAL_REFS_MAX).optional(),
        title: z.string().trim().min(1).max(120).optional(),
      })
      .strict(),
    example: {
      fallback: "Coffee 90 THB, Lunch 240 THB (Sum 330 THB).",
      html: '<div class="card stack"><div class="row"><span>Coffee</span><span class="num">90 THB</span></div><div class="row"><span>Lunch</span><span class="num">240 THB</span></div><div class="row"><strong>Sum</strong><strong class="num">330 THB</strong></div></div>',
      title: "Today's spending",
    },
    guide:
      'a bespoke interactive HTML/CSS/SVG/local-JS visual when layout, charts, comparisons, diffs or breakdowns beat prose (never wrap a short plain answer): `html` (inner fragment only, no `<html>`/`<head>`/`<body>`, <=64 KB UTF-8; host injects Life\'s light/dark CSS tokens `--bg`, `--fg`, `--card`, `--tile`, `--muted`, `--flag`, `--ai`, `--ok`, `--tint`, `--block-radius` and helpers `.card`, `.stack`, `.row`, `.grid-2`, `.num`, `.muted`, `.pill`, `.quote`; phone-first 340-390pt, zero horizontal scroll, >=44pt touch targets, zero borders/shadows, tabular numbers, no em-dashes, zero external URLs or CDN scripts; no endless animation or timer; local `<script>` for tabs, filters or sliders, whose state can reset, so nothing needed later lives only there), `fallback` (concise plain summary <=1 KB UTF-8 shown if WebKit is unavailable), optional `title`, optional `refs` (up to 20 `life:<ref>` read-only refs that `<a href="life:...">` links inside `html` may open on a tap)',
    since: 5,
  },
} as const;
export type BlockKind = keyof typeof BLOCKS;

/** One entry exactly as the main session reads it, also shown in the Debug gallery. */
export const blockGuideOf = (kind: string, block: (typeof BLOCKS)[BlockKind]) =>
  `\`${kind}\` (${block.guide}; e.g. \`${JSON.stringify(block.example)}\`)`;

/** One block as checked: its kind and body. */
export interface AnswerBlock {
  body: unknown;
  kind: BlockKind;
}

const isBlockKind = (kind: string): kind is BlockKind =>
  Object.hasOwn(BLOCKS, kind);

/** The block a fence holds, or why it is not one: an unknown kind, a kind newer than `catalog`, bad JSON or shape. */
export function parseBlock(
  f: FencedBlock,
  catalog = CATALOG
): AnswerBlock | { error: string } {
  if (!isBlockKind(f.kind)) {
    return { error: "kind" };
  }
  const spec = BLOCKS[f.kind];
  if (spec.since > catalog) {
    return { error: "kind" };
  }
  let json: unknown;
  try {
    json = JSON.parse(f.json);
  } catch {
    return { error: "json" };
  }
  const body = spec.body.safeParse(json);
  return body.success ? { body: body.data, kind: f.kind } : { error: "shape" };
}

/** A contact block's body as checked. */
export type ContactBody = z.infer<(typeof BLOCKS)["contact"]["body"]>;

/** A checked block's contact body, if it is a contact block. */
export const contactOf = (b: AnswerBlock): ContactBody | undefined =>
  b.kind === "contact" ? BLOCKS.contact.body.safeParse(b.body).data : undefined;

/** A visual block's body as checked. */
export type VisualBody = z.infer<(typeof BLOCKS)["visual"]["body"]>;

/** A checked block's visual body, if it is a visual. */
export const visualOf = (b: AnswerBlock): VisualBody | undefined =>
  b.kind === "visual" ? BLOCKS.visual.body.safeParse(b.body).data : undefined;

/** A files block's body as checked. */
export type FilesBody = z.infer<(typeof BLOCKS)["files"]["body"]>;

/** A checked block's files, if it is a files block. */
export const filesOf = (b: AnswerBlock): FilesBody | undefined =>
  b.kind === "files" ? BLOCKS.files.body.safeParse(b.body).data : undefined;

/** The names in a `files` fence his app can't draw, so he still learns what was made. */
export function fileNamesOf({ json }: FencedBlock): string {
  try {
    const { data } = z
      .array(z.object({ name: FileName }))
      .safeParse(JSON.parse(json));
    return (data ?? []).map((f) => `- ${f.name}`).join("\n");
  } catch {
    return "";
  }
}

/** A question block's body as checked. */
export type QuestionBody = z.infer<(typeof BLOCKS)["question"]["body"]>;

/** A checked block's question body, if it is a question. */
export const questionOf = (b: AnswerBlock): QuestionBody | undefined =>
  b.kind === "question"
    ? BLOCKS.question.body.safeParse(b.body).data
    : undefined;

/** The words of `value`: its own strings, or itself; never a mark for code (`name`, `recommended`). */
const wordsIn = (value: unknown): string =>
  typeof value === "string"
    ? value
    : Object.entries(value ?? {})
        .flatMap(([k, v]) =>
          typeof v === "string" && k !== "name" && k !== "recommended"
            ? [v]
            : []
        )
        .join(": ");

/**
 * What a `question` fence that can't be drawn says, as plain words, so its questions never vanish: each question, then
 * its answers as a list to read, whatever names their fields have. Never something to tap: that takes the exact shape.
 */
export function questionWordsOf({ json }: FencedBlock): string {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    // Cut short or badly quoted: the questions that are whole.
    return Array.from(
      json.matchAll(/"question"\s*:\s*"(?<words>[^"\\\n]+)"/gu),
      (m) => m.groups?.words ?? ""
    ).join("\n\n");
  }
  const { questions } = z
    .object({ questions: z.array(z.unknown()).default([body]) })
    .catch({ questions: [body] })
    .parse(body);
  return questions
    .map((q) => {
      const lists = Object.entries(
        typeof q === "object" && q !== null ? q : {}
      ).flatMap(([k, v]: [string, unknown]) =>
        Array.isArray(v) && k !== "settles" ? v.map(wordsIn) : []
      );
      const answers = lists.filter(Boolean).map((words) => `- ${words}`);
      return [wordsIn(q), answers.join("\n")].filter(Boolean).join("\n\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

const PICTURE_SIZE = /#\d+x\d+$/;
/** A `pictures` ref without the size Life writes after it as it checks the block (`#1536x1024`), no part of the ref. */
export const unsizedRefOf = (ref: string) => ref.replace(PICTURE_SIZE, "");

/** The refs a block names (`life:` dropped): what must open for it to be drawn. */
export function blockRefsOf(b: AnswerBlock): string[] {
  if (b.kind === "items" || b.kind === "pictures") {
    const refs = (z.array(z.string()).safeParse(b.body).data ?? []).map((r) =>
      r.slice(LIFE.length)
    );
    return b.kind === "pictures" ? refs.map(unsizedRefOf) : refs;
  }
  if (b.kind === "visual") {
    return (visualOf(b)?.refs ?? []).map((r) => r.slice(LIFE.length));
  }
  if (b.kind === "files") {
    return (filesOf(b) ?? []).map((f) => `file:${f.file}`);
  }
  if (b.kind === "contact") {
    return (contactOf(b)?.contacts ?? []).flatMap((c) =>
      c.ref !== undefined ? [c.ref.slice(LIFE.length)] : []
    );
  }
  return [];
}
