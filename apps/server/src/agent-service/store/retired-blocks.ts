import type { Database } from "bun:sqlite";

import { z } from "zod";

// The one-time change of stored answers holding retired blocks (`table`, `document`, `timeline` on 23 Dec 2026;
// `phrase`, `which_person`, and `settings.offer` on 25 Dec 2026; `settings.keys` holding retired `voice.listensToCalls`
// or the renamed `mail` on 28 Dec 2026): each becomes the Markdown (or plain `settings`) that says the same, every word, number and link kept.
// The steps in `store-step.ts` run them.

/** A retired block as a checked answer stores it: its fences on their own lines around its JSON. */
const RETIRED_FENCE =
  /^```life:(document|phrase|settings|table|timeline|which_person)\n([\s\S]*?)\n```$/gmu;

const Cell = z.union([z.string(), z.number()]);
const Table = z.object({
  columns: z.array(z.string()).min(1),
  from: z.string(),
  rows: z.array(z.array(Cell)),
  total: z.number().optional(),
});
const Document = z.object({
  from: z.string(),
  kind: z.string(),
  lines: z.array(Cell),
  title: z.string(),
  total: Cell.optional(),
});
const Timeline = z.object({
  items: z.array(
    z.object({
      detail: z.string().optional(),
      ref: z.string().optional(),
      // `done` is how the first timelines (17 Dec 2026) said success.
      state: z
        .enum(["success", "failure", "waiting", "cancelled", "done"])
        .optional(),
      stretch: z.enum(["expected", "unclear"]).optional(),
      title: z.string(),
      when: z.string(),
    })
  ),
});

/** What the phone said of each state and stretch. */
const STATE_WORDS = {
  cancelled: "cancelled",
  done: "done",
  failure: "failed",
  success: "succeeded",
  waiting: "waiting",
};
const STRETCH_WORDS = {
  expected: "not happened yet",
  unclear: "what happened before it is unclear",
};

/** `value` as Markdown that reads as exactly those characters, on one line. */
const plain = (value: number | string): string =>
  String(value)
    .replaceAll(/\s*\n\s*/gu, " ")
    .replaceAll(/[\\`*_[\]<>~|&]/gu, String.raw`\$&`)
    .replace(/^(\d+)([.)])(?=\s|$)/u, String.raw`$1\$2`)
    .replace(/^[-+#]/u, String.raw`\$&`);

/** A link to `ref` (`life:<ref>`), encoded as `lifeRefsOf` and the phone read it back. */
const linkOf = (words: string, ref: string): string => {
  const encoded = encodeURIComponent(ref.replace(/^life:/u, ""))
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
  return `[${plain(words)}](life:${encoded})`;
};

const tableWords = (json: unknown): string => {
  const { columns, from, rows, total } = Table.parse(json);
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const last = columns.length - 1;
  const lines = [
    line(columns.map(plain)),
    line(columns.map((_, i) => (i === last ? "---:" : "---"))),
    ...rows.map((row) => line(row.map(plain))),
  ];
  if (total !== undefined) {
    const sum =
      last === 0
        ? [`**Total ${total}**`]
        : ["**Total**", ...columns.slice(2).map(() => ""), `**${total}**`];
    lines.push(line(sum));
  }
  return `${lines.join("\n")}\n\n${linkOf("Source", from)}`;
};

const documentWords = (json: unknown): string => {
  const { from, kind, lines, title, total } = Document.parse(json);
  return [
    `**${plain(title)}** (${plain(kind)})`,
    lines.map((l) => `- ${plain(l)}`).join("\n"),
    ...(total === undefined ? [] : [`**Total: ${plain(total)}**`]),
    linkOf("Source", from),
  ].join("\n\n");
};

const timelineWords = (json: unknown): string =>
  Timeline.parse(json)
    // In time order, as the phone drew it: a day with no time comes before that day's times, equal ones as written.
    .items.toSorted((a, b) => Number(a.when > b.when) - Number(a.when < b.when))
    .map(({ detail, ref, state, stretch, title, when }) => {
      const notes = [
        ...(state ? [STATE_WORDS[state]] : []),
        ...(stretch ? [STRETCH_WORDS[stretch]] : []),
      ].join("; ");
      const row = `- **${when.replace("T", " ")}** ${ref === undefined ? plain(title) : linkOf(title, ref)}`;
      return `${row}${notes === "" ? "" : ` (${notes})`}${detail === undefined ? "" : `: ${plain(detail)}`}`;
    })
    .join("\n");

const Phrase = z.object({
  lang: z.string(),
  mine: z.string(),
  text: z.string(),
  to: z.string().optional(),
});
const WhichPerson = z.object({
  people: z.array(z.object({ line: z.string(), name: z.string() })).min(1),
});
const RETIRED_SETTINGS_KEYS = new Map<string, string>([
  ["voice.listensToCalls", "Call recording (removed)"],
]);
/** Where the report by email is chosen now (Computer alerts, 28 Dec 2026). */
const RENAMED_SETTINGS_KEYS = new Map<string, string>([
  ["mail", "nightlyReportAccount"],
]);

const SettingsBlock = z.object({
  keys: z.array(z.string()).optional(),
  offer: z.object({ key: z.string(), label: z.string() }).optional(),
});

const phraseWords = (json: unknown): string => {
  const { mine, text, to } = Phrase.parse(json);
  const head =
    to === undefined
      ? `**${plain(text)}**`
      : `**${plain(text)}** (${plain(to)})`;
  return `${head}\n\n*${plain(mine)}*`;
};

const whichPersonWords = (json: unknown): string =>
  WhichPerson.parse(json)
    .people.map(({ line, name }) => `- **${plain(name)}** (${plain(line)})`)
    .join("\n");

const WORDS: Record<string, (json: unknown) => string> = {
  document: documentWords,
  phrase: phraseWords,
  table: tableWords,
  timeline: timelineWords,
  which_person: whichPersonWords,
};

const parseJson = (json: string): unknown => {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
};

/** `answer` with each retired block as Markdown, everything else byte for byte; one that can't be read stays as plain code. */
export const withoutRetiredBlocks = (answer: string): string => {
  const converted = answer.replaceAll(
    RETIRED_FENCE,
    (full, kind: string, json: string) => {
      if (kind === "settings") {
        const parsed = SettingsBlock.safeParse(parseJson(json));
        if (!parsed.success) {
          return full;
        }
        const { keys, offer } = parsed.data;
        const removedLabels = (keys ?? [])
          .map((k) => RETIRED_SETTINGS_KEYS.get(k))
          .filter((label): label is string => label !== undefined);
        const keptKeys = keys
          ?.filter((k) => !RETIRED_SETTINGS_KEYS.has(k))
          .map((k) => RENAMED_SETTINGS_KEYS.get(k) ?? k);
        const isRenamed = keys?.some((k) => RENAMED_SETTINGS_KEYS.has(k));
        if (
          offer === undefined &&
          removedLabels.length === 0 &&
          isRenamed !== true
        ) {
          return full;
        }
        const parts: string[] = [];
        if (keptKeys !== undefined && keptKeys.length > 0) {
          parts.push(
            `\`\`\`life:settings\n${JSON.stringify({ keys: keptKeys })}\n\`\`\``
          );
        } else if (keys === undefined && offer === undefined) {
          return full;
        }
        if (offer !== undefined) {
          parts.push(plain(offer.label));
        } else if (keptKeys?.length === 0 && removedLabels.length > 0) {
          parts.push(removedLabels.map(plain).join("\n\n"));
        }
        return `\n${parts.join("\n\n")}\n`;
      }
      try {
        return `\n${WORDS[kind]?.(JSON.parse(json))}\n`;
      } catch {
        return `\`\`\`\n${json}\n\`\`\``;
      }
    }
  );
  return converted === answer ? answer : converted.trim();
};

/** The stored answers that change, as they will read. */
export const answersWithRetiredBlocks = (
  db: Database
): { answer: string; id: number }[] =>
  db
    .query<{ answer: string; id: number }, []>(
      "select id, answer from thread_entry where answer like '%```life:%'"
    )
    .all()
    .flatMap(({ answer, id }) => {
      const converted = withoutRetiredBlocks(answer);
      return converted === answer ? [] : [{ answer: converted, id }];
    });
