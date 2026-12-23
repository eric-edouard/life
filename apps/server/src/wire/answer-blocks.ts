import { z } from "zod";

import { withoutMarks } from "../core/fold-text";
import { SETTING_DEFINITIONS } from "./settings/setting-definitions";

// The main session's answer (Life v4): its Markdown, with Life's own components as fenced blocks, ```life:<kind>
// around the component's JSON. One catalog, one splitter, one check of written values: the agent service checks each block when
// its fence closes (`agent-service/main-session/main-session.ts`) and the phone draws only those that pass. Refs are `life:<ref>`, the one ref
// grammar (`parseRef`). No style, and nothing in a block acts but Life's own items.

/** The catalog's version: the phone says which it draws (`MainSessionAsk.catalog`); a kind newer than that is dropped. */
const CATALOG = 5;

/** Visual block limits in UTF-8 bytes (aligned with `AnswerBlocks.swift` on iOS). */
export const VISUAL_HTML_MAX_BYTES = 64_000;
export const VISUAL_FALLBACK_MAX_BYTES = 1_000;
const VISUAL_REFS_MAX = 20;

const LIFE = "life:";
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
/** A timeline's limits: its rows, a row's title and its detail. */
const TIMELINE_ROWS = 20;
const TIMELINE_TITLE = 100;
const TIMELINE_DETAIL = 200;
/** His own zone's wall time, a date or a date and a minute, never an instant. */
const WALL_TIME =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d)?$/u;
const Cell = z.union([z.string().trim().min(1).max(200), z.number()]);

/**
 * Each component's body, by kind, with the catalog version it came in, and the main session's guide to it (when to
 * write it, its fields and limits) with one `example` its checks pass: the brief is written from these
 * (`agent-service/main-session/main-session.ts`). A block names a kind of content (a place, a
 * paper, values in rows, things that wait), never a look; how it looks is the app's. A new need first extends an
 * existing block or a new ref type that `items` draws; a new block only when no existing kind fits.
 */
/** The pages Settings holds on his phone itself (`PhonePage`, `Life/Settings/PhonePages.swift`). */
export const PHONE_PAGES = [
  "permissions",
  "connection",
  "diagnostics",
  "phone-backup",
  "pair",
] as const;
/** What a settings block may name: a setting's key or a phone page. */
const SETTINGS_BLOCK_KEYS = [
  ...PHONE_PAGES,
  ...SETTING_DEFINITIONS.filter((d) => d.isUnlisted !== true).map((d) => d.key),
] as const;

export const BLOCKS = {
  /** A paper as it was sent: its key lines as written, checked against `from`. */
  document: {
    body: z
      .object({
        from: LifeRef,
        kind: z.enum(["receipt", "booking", "ticket", "invoice", "other"]),
        lines: z.array(Cell).min(1).max(8),
        title: z.string().trim().min(1).max(120),
        total: Cell.optional(),
      })
      .strict(),
    example: {
      from: "life:msg:whatsapp|1",
      kind: "receipt",
      lines: ["2 coffees", "90 THB"],
      title: "Cafe receipt",
      total: 90,
    },
    guide:
      "a paper as it was sent, when he asks to see one: `from` the unit or message holding it, `kind` receipt, booking, ticket, invoice or other, `title`, `lines` (1 to 8) and optional `total`, each copied from it word for word, the title too",
    since: 1,
  },
  /** Things that wait: asks, matters, their steps, drawn live in their states. */
  items: {
    body: z.array(LifeRef).min(1).max(8),
    example: ["life:move:matter_0a1b2c3d4e5f/obs_0a1b2c3d4e5f"],
    guide:
      "what waits on him (what he must answer, decide or do), drawn live with their answers: 1 to 8 refs, the most pressing first, each ask's `ref` exactly as `read_pending_owner_requests` gives it (its order is already the most pressing first: a small `limit` is enough), an ask (a step by its `move:` ref) or a matter; an ask his Later holds, a closed card, a unit or a message is never drawn. Each row shows its title, question and date: never list them again in words",
    since: 1,
  },
  /** Words for someone in front of him, in their language (`lang`), with his own (`mine`). */
  phrase: {
    body: z
      .object({
        lang: z.string().min(2).max(20),
        mine: z.string().trim().min(1).max(400),
        text: z.string().trim().min(1).max(280),
        to: z.string().trim().min(1).max(80).optional(),
      })
      .strict(),
    example: {
      lang: "th",
      mine: "Thank you",
      text: "ขอบคุณ",
      to: "the driver",
    },
    guide:
      "words for him to say to someone: `lang`, `text` in that language, `mine` in his, optional `to`",
    since: 1,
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
   * open until his tap or `settles`, the older questions Life now knows the answer of, by entry (`openQuestionsOf`);
   * alone, it draws nothing. `how`: how Life knows.
   */
  question: {
    body: z
      .object({
        answers: z
          .array(z.string().trim().min(1).max(80))
          .min(2)
          .max(4)
          .optional(),
        recommended: z.string().trim().min(1).max(80).optional(),
        settles: z
          .array(
            z
              .object({
                entry: z.int().min(1),
                how: z.string().trim().min(1).max(120).optional(),
              })
              .strict()
          )
          .min(1)
          .max(20)
          .optional(),
      })
      .strict()
      .refine((q) => q.answers !== undefined || q.settles !== undefined, {
        message: "a question has `answers`, `settles` or both",
      })
      .refine((q) => !q.recommended || q.answers?.includes(q.recommended), {
        message: "`recommended` is one of `answers`",
      }),
    example: { answers: ["Yes", "No"], recommended: "Yes" },
    guide:
      "the question itself in your words just before it, then 2 to 4 short `answers` he may tap, each sent as his words, optional `recommended`, one of them; one question an answer. Nothing waits on it: it stays tappable while the conversation goes on, until he taps or you settle it. `settles`, `[{entry, how}]`: open questions of yours whose answer you now know, from his words or your own reading, or that no longer matter, `how` a few words on how you know; a block with `settles` alone shows nothing",
    since: 1,
  },
  /**
   * Life's settings, drawn by the phone (`keys`: only those, each a setting's key or a page the phone holds itself,
   * `PHONE_PAGES`; none: a row to Settings); `offer`, one setting offered at the moment it
   * helps, drawn as a single switch: `key` the setting, `label` the question ("Keep Sam quiet until Monday?"), sent as
   * his words on a tap.
   */
  settings: {
    body: z
      .object({
        keys: z.array(z.enum(SETTINGS_BLOCK_KEYS)).max(20).optional(),
        offer: z
          .object({
            key: z.string().min(1).max(60),
            label: z.string().trim().min(1).max(80),
          })
          .strict()
          .optional(),
      })
      .strict(),
    example: { keys: ["phone.appearance", "connection"] },
    guide:
      "Life's settings: optional `keys`: settings' keys as `read_settings` lists them, or a page of his phone (`permissions`, `connection`, `diagnostics`, `phone-backup`, `pair`); optional `offer`, `{key, label}`: one setting offered as a switch at the moment it helps, like \"Keep Sam quiet until Monday?\"",
    since: 1,
  },
  /** Values in rows, numeric cells checked against `from`; `total`, the sum of the last column. */
  table: {
    body: z
      .object({
        columns: z.array(z.string().trim().min(1).max(40)).min(1).max(4),
        from: LifeRef,
        rows: z.array(z.array(Cell).min(1).max(4)).min(1).max(40),
        total: z.number().optional(),
      })
      .strict()
      .refine((t) => t.rows.every((r) => r.length === t.columns.length), {
        message: "every row has one cell per column",
      }),
    example: {
      columns: ["Category", "Paid"],
      from: "life:payments-days:2026-11-01/2026-11-30",
      rows: [
        ["Restaurants", 183],
        ["Groceries", 56],
      ],
      total: 239,
    },
    guide:
      "values in rows, never a Markdown table (what he spent, amounts, counts; things in the order they happened are a `timeline`): `from` the ref holding the numbers (`payments-days:<from>/<to>`, a unit, a message), `columns` (1 to 4), `rows` (1 to 40, one cell per column, clear readable labels, numbers as numbers matching `from`), optional `total`, the sum of the last column",
    since: 1,
  },
  /**
   * A chronology: what happened or is planned, each event at its `when`, his own zone's wall time (a date, or a date and
   * a minute), in time order (the phone sorts, keeping equal `when`s as written). `state` is what an event came to,
   * none when there is no outcome to tell; `stretch` is what lies between the event before it in time and this one,
   * none when one simply led to the next, and nothing on the earliest. A `ref` opens on his tap; one that does not open
   * is dropped from its row, which stays. Not his day's plan: that has its own format.
   */
  timeline: {
    body: z
      .object({
        items: z
          .array(
            z
              .object({
                detail: z
                  .string()
                  .trim()
                  .min(1)
                  .max(TIMELINE_DETAIL)
                  .optional(),
                ref: LifeRef.optional(),
                state: z
                  .enum(["success", "failure", "waiting", "cancelled"])
                  .optional(),
                stretch: z.enum(["expected", "unclear"]).optional(),
                title: z.string().trim().min(1).max(TIMELINE_TITLE),
                when: z.string().regex(WALL_TIME),
              })
              .strict()
          )
          .min(2)
          .max(TIMELINE_ROWS),
      })
      .strict(),
    example: {
      items: [
        {
          title: "Asked the landlord for the deposit back",
          when: "2026-11-02",
        },
        {
          detail: "The bank refused the account number",
          state: "failure",
          title: "First transfer bounced",
          when: "2026-11-05",
        },
        {
          ref: "life:msg:whatsapp|1",
          state: "success",
          title: "The landlord confirmed the right account",
          when: "2026-11-06T14:30",
        },
        {
          state: "waiting",
          stretch: "expected",
          title: "The deposit arrives",
          when: "2026-11-12",
        },
      ],
    },
    guide:
      "a chronology, when the order in time is what he needs to see: how something unfolded, a matter's history, a sequence of past or planned steps (not his day's plan, which keeps its own format)." +
      " `items`, 2 to 20, oldest first, each `when` in his own zone's wall time, `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM` when the time matters (never UTC)," +
      " a `title` that reads on its own, optional `detail` and `ref`, what it comes from (a unit, a message, a matter), opened on his tap." +
      " Two more, each left out unless the evidence shows it:" +
      " `state`, what the event came to: `success` (it worked: agreed, paid, delivered), `failure` (it went wrong: refused, missed, broken), `waiting` (not settled yet), `cancelled` (planned, then called off);" +
      " `stretch`, what lies between the event before it in time and this one: `expected` (this one has not happened yet), `unclear` (what happened in between is not known), left out when one led to the next." +
      " The dates are shown: never list them again in words",
    since: 4,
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
      'a bespoke interactive HTML/CSS/SVG/local-JS visual when layout, charts, comparisons, diffs or breakdowns beat prose (never wrap a short plain answer): `html` (inner fragment only, no `<html>`/`<head>`/`<body>`, <=64 KB UTF-8; host injects Life\'s light/dark CSS tokens `--bg`, `--fg`, `--card`, `--tile`, `--muted`, `--flag`, `--ai`, `--ok`, `--tint`, `--block-radius` and helpers `.card`, `.stack`, `.row`, `.grid-2`, `.num`, `.muted`, `.pill`, `.quote`; phone-first 340-390pt, zero horizontal scroll, >=44pt touch targets, zero borders/shadows, tabular numbers, no em-dashes, zero external URLs or CDN scripts), `fallback` (concise plain summary <=1 KB UTF-8 shown if WebKit is unavailable), optional `title`, optional `refs` (up to 20 `life:<ref>` read-only refs that `<a href="life:...">` links inside `html` may open on a tap)',
    since: 5,
  },
  /**
   * People he may mean, drawn as faces he taps; a tap sends `<name> (<line>)` as his words, and the same person is
   * named once.
   */
  which_person: {
    body: z
      .object({
        people: z
          .array(
            z
              .object({
                line: z.string().trim().min(1).max(80),
                name: z.string().trim().min(1).max(80),
              })
              .strict()
          )
          .min(2)
          .max(4)
          .refine(
            (p) =>
              new Set(p.map((x) => `${x.name} (${x.line})`)).size === p.length,
            {
              message: "each person once",
            }
          ),
      })
      .strict(),
    example: {
      people: [
        { line: "Google contact", name: "Kit Moreau" },
        { line: "your sister", name: "Kit Laurent" },
      ],
    },
    guide:
      '`people`, 2 to 4, each `name` and `line`: who they are or where Life knows them from, like "Google contact" or "your sister"; drawn as faces he taps, the name and its line sent as his words, `<name> (<line>)`; the question itself in your words just before it',
    since: 2,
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

/** A fenced block as written: its kind and the JSON between its fences. */
export interface FencedBlock {
  json: string;
  kind: string;
}

/** The block a fence holds, or why it is not one: an unknown kind, a kind newer than `catalog`, bad JSON or shape. */
export function parseBlock(
  f: FencedBlock,
  catalog = CATALOG
): AnswerBlock | { error: string } {
  const spec = (BLOCKS as Record<string, (typeof BLOCKS)[BlockKind]>)[f.kind];
  if (!spec || spec.since > catalog) {
    return { error: "kind" };
  }
  let json: unknown;
  try {
    json = JSON.parse(f.json);
  } catch {
    return { error: "json" };
  }
  const body = spec.body.safeParse(json);
  return body.success
    ? { body: body.data, kind: f.kind as BlockKind }
    : { error: "shape" };
}

/** A timeline block's body as checked. */
export type TimelineBody = z.infer<(typeof BLOCKS)["timeline"]["body"]>;

/** A checked block's timeline body, if it is a timeline. */
export const timelineOf = (b: AnswerBlock): TimelineBody | undefined =>
  b.kind === "timeline"
    ? BLOCKS.timeline.body.safeParse(b.body).data
    : undefined;

/** A visual block's body as checked. */
export type VisualBody = z.infer<(typeof BLOCKS)["visual"]["body"]>;

/** A checked block's visual body, if it is a visual. */
export const visualOf = (b: AnswerBlock): VisualBody | undefined =>
  b.kind === "visual" ? BLOCKS.visual.body.safeParse(b.body).data : undefined;

/** A question block's body as checked. */
export type QuestionBody = z.infer<(typeof BLOCKS)["question"]["body"]>;

/** A checked block's question body, if it is a question. */
export const questionOf = (b: AnswerBlock): QuestionBody | undefined =>
  b.kind === "question"
    ? BLOCKS.question.body.safeParse(b.body).data
    : undefined;

/** The source a block's written values are checked against, if any (a ref, `life:` dropped). */
export const blockSourceOf = ({ body, kind }: AnswerBlock) =>
  kind === "table" || kind === "document"
    ? (body as { from: string }).from.slice(LIFE.length)
    : undefined;

/** The refs a block names (`life:` dropped): what must open for it to be drawn. */
export function blockRefsOf(b: AnswerBlock): string[] {
  if (b.kind === "items" || b.kind === "pictures") {
    return (b.body as string[]).map((r) => r.slice(LIFE.length));
  }
  if (b.kind === "timeline") {
    return (timelineOf(b)?.items ?? []).flatMap((i) =>
      i.ref ? [i.ref.slice(LIFE.length)] : []
    );
  }
  if (b.kind === "visual") {
    return (visualOf(b)?.refs ?? []).map((r) => r.slice(LIFE.length));
  }
  const from = blockSourceOf(b);
  return from ? [from] : [];
}

/** The edges of a word that are not part of it: punctuation and signs around it ("(4,820).", "#12", "฿4,820"). */
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
/** A number as written: digits, comma-grouped by thousands or not, with decimals. */
const NUMBER = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
/** A minus sign right before a word that starts with a digit: kept, so money in and money out never match. */
const SIGN = /[-−]$/;
const DIGIT = /^\d/;

/** A word without the punctuation around it, a number's sign kept ("-4,820" stays "-4,820"). */
function bareOf(w: string) {
  const core = w.replace(EDGES, "");
  const before = w.slice(0, w.indexOf(core));
  return core && DIGIT.test(core) && SIGN.test(before) ? `-${core}` : core;
}
const COMMAS = /,/g;
const SPACES = /\s+/;

/** A text's words as compared: no accents or case, each without the punctuation around it. */
const wordsOf = (s: string) =>
  withoutMarks(s).toLowerCase().split(SPACES).map(bareOf).filter(Boolean);

/** The number a word writes ("4,820" is 4820), if it is one whole. */
const numberOf = (word: string) =>
  NUMBER.test(word) ? Number(word.replace(COMMAS, "")) : undefined;

const FLOAT_EPSILON = 1e-6;
const ROUND_SCALE = 1e6;

/** Exact numeric sum of a table's last column (rounded to 6 decimals), or undefined when no last-column cell is numeric. */
export function tableLastColumnSumOf(
  body: z.infer<(typeof BLOCKS)["table"]["body"]>
): number | undefined {
  const nums = body.rows
    .map((r) => r.at(-1))
    .filter((v): v is number => typeof v === "number");
  if (nums.length === 0) {
    return undefined;
  }
  const sum = nums.reduce((acc, v) => acc + v, 0);
  return Math.round(sum * ROUND_SCALE) / ROUND_SCALE;
}

/**
 * Why a block's written values fail grounding against `source`, the text of its `from` (none when grounded):
 * - `table`: every numeric cell must appear as a whole number in `source` (string labels may be renamed/translated),
 *   and `total` (when given) must match the sum of numeric last-column cells within floating-point tolerance.
 * - `document`: original receipt/invoice/ticket — title, lines, and total must all appear in `source`.
 */
export function valueProblemOf(
  { body, kind }: AnswerBlock,
  source: string
): string | undefined {
  const words = wordsOf(source);
  const numbers = new Set(words.flatMap((w) => numberOf(w) ?? []));
  const text = ` ${words.join(" ")} `;
  const numericValueOf = (v: string | number) =>
    typeof v === "number" ? v : numberOf(wordsOf(v).join(" "));
  const missingStrict = (v: string | number) => {
    const n = numericValueOf(v);
    return n === undefined
      ? !text.includes(` ${wordsOf(String(v)).join(" ")} `)
      : !numbers.has(n);
  };
  if (kind === "table") {
    const t = body as z.infer<(typeof BLOCKS)["table"]["body"]>;
    const bad = t.rows.flat().find((v) => {
      const n = numericValueOf(v);
      return n !== undefined && !numbers.has(n);
    });
    if (bad !== undefined) {
      return `${bad} is not in its source`;
    }
    if (t.total === undefined) {
      return undefined;
    }
    const sum = tableLastColumnSumOf(t) ?? 0;
    return Math.abs(t.total - sum) <= FLOAT_EPSILON
      ? undefined
      : `its total ${t.total} is not ${sum}`;
  }
  if (kind === "document") {
    const d = body as z.infer<(typeof BLOCKS)["document"]["body"]>;
    const bad = [
      d.title,
      ...d.lines,
      ...(d.total === undefined ? [] : [d.total]),
    ].find(missingStrict);
    return bad === undefined ? undefined : `${bad} is not in its source`;
  }
  return undefined;
}

/** A fence opening a `life:` block: up to 3 spaces, three or more backticks or tildes, then `life:<kind>` and anything after. */
/** A blockquote's marks at a line's start ("> ", "> > "): a fence inside one is a fence too. */
const QUOTE = /^(?: {0,3}>\s?)*/;
/** A fence opening a `life:` block, its quote marks gone: up to 3 spaces, three or more backticks or tildes, then `life:<kind>` and anything after. */
const OPEN = /^ {0,3}(`{3,}|~{3,})\s*life:(\S*)/;
/** A line that may still become a fence's opening: empty, up to 3 spaces, or fence characters after them, quoted or not. */
const MAY_OPEN = /^(?: {0,3}>\s?)* {0,3}(?:[`~]|$)/;
/** A `life:` fence's marker anywhere in a line: never shown as words. */
const LIFE_FENCE = /(`{3,}|~{3,})\s*life:/;
/** Where a line's words may start a marker: from its first fence character on, they wait for the line's end. */
const FENCE_CHAR = /[`~]/;
/** Standalone pre-fence signal emitted before a `life:visual` fence so buffered-fence models trigger the loading canvas early. */
const VISUAL_LOADING_MARKER = "life:visual:loading";
const isVisualLoadingLine = (raw: string): boolean =>
  raw.replace(QUOTE, "").trim() === VISUAL_LOADING_MARKER;
const mayBeVisualLoadingLine = (raw: string): boolean => {
  const stripped = raw.replace(QUOTE, "").replace(/^[ \t]+/, "");
  if (stripped.length === 0) {
    return true;
  }
  if (VISUAL_LOADING_MARKER.startsWith(stripped)) {
    return true;
  }
  return (
    stripped.startsWith(VISUAL_LOADING_MARKER) &&
    /^[ \t\r]*$/.test(stripped.slice(VISUAL_LOADING_MARKER.length))
  );
};

/**
 * Splits a stream of Markdown into its words and its fenced blocks as they come: `words` hears the text outside a
 * `life:` fence (a line that may open one is held until it ends), `block` each fence once it closes. `end` flushes; a
 * fence never closed is handed to `block` with `isOpen` (a miss).
 */
export function blockSplitter(on: {
  block: (f: FencedBlock, isOpen?: true) => void;
  opening?: (kind: string) => void;
  words: (text: string) => void;
}) {
  let line = "";
  let isLineStart = true;
  let pendingVisualLoading = false;
  let visualLoadingNotified = false;
  let closedVisualInChunk = false;
  let fence: {
    body: string[];
    close: RegExp;
    kind: string;
    notified: boolean;
  } | null = null;
  /** A line of words, unless it holds a `life:` fence's marker (a block never passes unchecked). */
  const words = (text: string) => {
    if (text && !LIFE_FENCE.test(text)) {
      on.words(text);
    }
  };
  const take = (whole: string) => {
    if (fence) {
      const unquoted = whole.replace(QUOTE, "");
      if (fence.close.test(unquoted)) {
        const closedKind = fence.kind;
        on.block({ json: fence.body.join("\n"), kind: closedKind });
        fence = null;
        if (closedKind === "visual") {
          pendingVisualLoading = false;
          visualLoadingNotified = false;
          closedVisualInChunk = true;
        }
      } else {
        fence.body.push(unquoted);
      }
      return;
    }
    if (isVisualLoadingLine(whole)) {
      pendingVisualLoading = true;
      return;
    }
    const open = OPEN.exec(whole.replace(QUOTE, ""));
    if (open) {
      const [, marks = "```", kind = ""] = open;
      // Closed by the same character, at least as many, alone on its line.
      const close = new RegExp(`^ {0,3}\\${marks[0]}{${marks.length},}\\s*$`);
      fence = { body: [], close, kind, notified: false };
    } else {
      words(`${whole}\n`);
    }
  };
  const flushOpening = () => {
    // Fire `opening` only when a fence or pre-fence visual marker remains genuinely open after this chunk
    // (never for a buffered complete block, including one whose closing fence sits at EOF without a trailing newline).
    if (fence) {
      if (!fence.notified && !fence.close.test(line.replace(QUOTE, ""))) {
        fence.notified = true;
        if (fence.kind !== "visual" || !visualLoadingNotified) {
          if (fence.kind === "visual") {
            visualLoadingNotified = true;
            pendingVisualLoading = false;
          }
          on.opening?.(fence.kind);
        }
      }
      return;
    }
    if (
      pendingVisualLoading &&
      !visualLoadingNotified &&
      !closedVisualInChunk
    ) {
      visualLoadingNotified = true;
      pendingVisualLoading = false;
      on.opening?.("visual");
    }
  };
  return {
    end() {
      if (fence && line) {
        // The reply's last line, a closing fence with no newline after it, is still pending.
        take(line);
        line = "";
      }
      if (fence) {
        on.block({ json: fence.body.join("\n"), kind: fence.kind }, true);
      } else if (line && !isVisualLoadingLine(line)) {
        words(line);
      }
      line = "";
      fence = null;
      isLineStart = true;
      pendingVisualLoading = false;
      visualLoadingNotified = false;
      closedVisualInChunk = false;
    },
    push(chunk: string) {
      closedVisualInChunk = false;
      const parts = chunk.split("\n");
      const rest = parts.pop() ?? "";
      for (const part of parts) {
        if (fence || isLineStart) {
          take(line + part);
        } else {
          words(`${line}${part}\n`);
        }
        line = "";
        isLineStart = true;
      }
      const all = line + rest;
      if (
        fence ||
        (isLineStart && (MAY_OPEN.test(all) || mayBeVisualLoadingLine(all)))
      ) {
        line = all;
        flushOpening();
        return;
      }
      // Mid-line words stream up to a fence character; from it, the line waits for its end, so a marker split across
      // chunks is still seen whole.
      const at = all.search(FENCE_CHAR);
      words(at < 0 ? all : all.slice(0, at));
      line = at < 0 ? "" : all.slice(at);
      isLineStart = false;
      flushOpening();
    },
  };
}
