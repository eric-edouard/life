import type { Database } from "bun:sqlite";

import { z } from "zod";

// The one-time change of stored answers holding a block retired on 23 Dec 2026 (`table`, `document`, `timeline`): each
// becomes the Markdown that says the same, every word, number and link kept. The step in `store-step.ts` runs it.

/** A retired block as a checked answer stores it: its fences on their own lines around its JSON. */
const RETIRED_FENCE = /^```life:(document|table|timeline)\n([\s\S]*?)\n```$/gmu;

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

const WORDS: Record<string, (json: unknown) => string> = {
  document: documentWords,
  table: tableWords,
  timeline: timelineWords,
};

/** `answer` with each retired block as Markdown, everything else byte for byte; one that can't be read stays as plain code. */
export const withoutRetiredBlocks = (answer: string): string => {
  const converted = answer.replaceAll(
    RETIRED_FENCE,
    (_, kind: string, json: string) => {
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
