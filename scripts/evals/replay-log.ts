// The replay's decision log (docs/operations.md, "The replay"): per case, what really happened and what each agent
// decided, read from each agent's own session log through the run's pointers (`wakes.jsonl`), one small reader per log
// format. Written beside the run's scores in his data, never this repo.

import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { execOk } from "@life/server/src/core/proc";
import {
  piExchangesOf,
  turnsOf,
} from "@life/server/src/core/session-exchanges";
import { episodesNow } from "@life/server/src/memory/corrections/status-folds";
import type { Episode } from "@life/server/src/records/episode";
import { z } from "zod";
import type { Intent } from "../../apps/server/src/core/replay-intent";
import type { WakePointer } from "../../apps/server/src/core/replay-wake";
import { withScratchDir } from "../shared/script-cli";

const Day = z.iso.date();
/** One step of an outcome: when, how he did it (`not done` when he did not) and the ids it rests on. */
const Item = z.looseObject({
  dates: z.array(Day),
  evidence: z.array(z.string()),
  how: z.enum(["by hand", "with an AI session", "not done"]),
  outcome: z.string().optional(),
});
/**
 * One outcome he can recognise as finished: its steps, Life's coverage on the replay's last day (`verdict`, the matters
 * that cover it) and his answers (`act`: what Life may do; `when`; `group`: his word on its grouping).
 */
export const Row = z.looseObject({
  answer: z
    .object({
      act: z.enum(["handle", "prepare", "tell", "out"]).optional(),
      group: z.enum(["one", "fine"]).optional(),
      when: z.string().optional(),
    })
    .strict(),
  items: z.array(Item),
  key: z.string(),
  life: z.looseObject({
    matters: z.array(z.looseObject({ id: z.string() })),
    verdict: z.enum(["has it", "split", "partial", "missing"]),
  }),
});
export type Row = z.infer<typeof Row>;

/** Life's own column: its agent service's agents, whose door claims are their ids (`agt_…`), and its wakes' pointers. */
export const LIFE_COLUMN = "life";

/** The column an intent's agent claim goes in: Life's for a registered agent, the outside agent's own name, else his app. Pure. */
export const columnOf = (agent?: string) =>
  agent?.startsWith("agt_") ? LIFE_COLUMN : (agent ?? "his app");

/**
 * The episodes' units at his data's commit `sha` (the window's last, which the cases were built on), by episode id:
 * never the copy's, whose last morning lacks the episodes of its own day's units, so a case would show no arrival. An
 * episode spanning days holds every day's units (`episodesNow`).
 */
export async function readEpisodeUnitsAt(sha: string, repo = OWNER_DATA_DIR) {
  const text = await withScratchDir("replay-episodes-", (scratch) => {
    const tar = join(scratch, "episodes.tar");
    gitOut(repo, ["archive", `--output=${tar}`, sha, "memory/episodes"]);
    return execOk(["tar", "-xO", "-f", tar]);
  });
  const lines = text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Episode);
  return new Map(episodesNow(lines, []).map((e) => [e.id, e.units]));
}

/** Hermes Agent's newest session in its home's store (`state.db`), none before its first. */
export function latestHermesSession(home: string) {
  const db = new Database(join(home, "state.db"), {
    create: false,
    readwrite: true,
  });
  try {
    const row = db
      .query<{ id: string }, []>(
        "SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1"
      )
      .get();
    return row?.id ?? "";
  } finally {
    db.close();
  }
}

/** What one wake's session shows: the tools it called (lookups and writes, in order), each with its own turn's last words, and the wake's last words. */
export interface SessionRead {
  answer: string;
  calls: { args: string; tool: string; why: string }[];
}

/** One Hermes Agent session from its store: each tool it called, then its final answer (`[SILENT]` when it stayed quiet). */
export function readHermesSession(path: string, session: string): SessionRead {
  const db = new Database(path, { create: false, readwrite: true });
  try {
    const rows = db
      .query<
        { content: string | null; role: string; tool_calls: string | null },
        [string]
      >(
        "SELECT role, content, tool_calls FROM messages WHERE session_id = ? ORDER BY id"
      )
      .all(session);
    const answer = (
      rows.findLast((r) => r.role === "assistant" && r.content)?.content ?? ""
    ).trim();
    const calls = rows.flatMap((r) =>
      r.tool_calls
        ? (JSON.parse(r.tool_calls) as { function?: { name?: string } }[]).map(
            (c) => ({ args: "", tool: c.function?.name ?? "?", why: answer })
          )
        : []
    );
    return { answer, calls };
  } finally {
    db.close();
  }
}

/** The mark ending a `did` text cut at its length (`session-exchanges.ts`). */
const CUT_MARK = /…$/;

/** What a pi session's lines show, turn by turn (`turnsOf`): each tool it called (its MCP server's prefix aside) and its arguments, with its own turn's last words, then the last words. Pure. */
const piReadOf = (lines: string[]): SessionRead => {
  const turns = turnsOf(piExchangesOf(lines));
  return {
    answer: turns.findLast((t) => t.said)?.said ?? "",
    calls: turns.flatMap((t) =>
      t.calls.map((c) => {
        const name = c.split(" ")[0] ?? "?";
        return {
          args: c.slice(name.length + 1).replace(CUT_MARK, ""),
          tool: name.split("__").at(-1) ?? name,
          why: t.said,
        };
      })
    ),
  };
};

/** Where wake `w`'s lines end in a session file several wakes share: the next wake's start on it, else the file's end. Pure. */
export const wakeEndOf = (w: WakePointer, wakes: readonly WakePointer[]) =>
  Math.min(
    ...wakes
      .filter((o) => o.path === w.path && (o.since ?? 0) > (w.since ?? 0))
      .map((o) => o.since ?? 0)
  );

/**
 * One of Life's agent service wakes from pi's own session file (`piExchangesOf`), its lines from `since` to `end` (a session lives
 * across wakes: `wakeEndOf`): each tool it called with its turn's last words, then its last words. A wake that woke no
 * turn reads as nothing.
 */
export function readLifeSession(
  w: WakePointer,
  end = Number.POSITIVE_INFINITY
): SessionRead {
  if (!w.path) {
    return { answer: "", calls: [] };
  }
  return piReadOf(readFileSync(w.path, "utf8").split("\n").slice(w.since, end));
}

/**
 * One Rakazo wake's pi session (`PI_SESSION_RECORDING`), read as pi's: Rakazo writes a line as one entry or an array
 * of them, each message's time inside it.
 */
export function readRakazoSession(w: WakePointer): SessionRead {
  return piReadOf(
    readFileSync(w.path, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((l) => [JSON.parse(l) as RakazoEntry | RakazoEntry[]].flat())
      .map((e) =>
        JSON.stringify({
          ...e,
          timestamp: new Date(e.message?.timestamp ?? 0).toISOString(),
        })
      )
  );
}

/** A Rakazo session entry, as far as the log reads it. */
interface RakazoEntry {
  message?: { timestamp?: number };
}

/** Each agent's session reader, by its column: one per log format. */
export const SESSION_READERS: Record<
  string,
  (w: WakePointer, end?: number) => SessionRead
> = {
  hermes: (w) => readHermesSession(w.path, w.session),
  [LIFE_COLUMN]: readLifeSession,
  rakazo: readRakazoSession,
};

/** A wake with what its session shows. */
export type ReadWake = WakePointer & { read: SessionRead };

/**
 * An intent's reason: the last words of the turn that made it, the call of its tool whose arguments it sent, in any wake at its instant (each turn may be its own session)
 * (a session's `did` text is cut: its start), else the wake's last words. Pure.
 */
export function whyOf(i: Intent, own: readonly ReadWake[]) {
  const reads = own.filter((w) => w.at === i.at).map((w) => w.read);
  const sent = JSON.stringify(i.args ?? {});
  const call = reads
    .flatMap((r) => r.calls)
    .find((c) => c.tool === i.tool && c.args !== "" && sent.startsWith(c.args));
  return call ? call.why : reads[0]?.answer;
}

/** One intent as the log shows it: a draft with its channel, recipient and full text; a card by its question; else the tool and its arguments. Pure. */
export function intentLineOf(i: Intent) {
  const a = (i.args ?? {}) as {
    draft?: { channel?: string; text?: string; to?: unknown };
    question?: string;
    title?: string;
  };
  const d = a.draft;
  if (i.tool === "submit_request_for_owner") {
    const card = `card "${a.title ?? ""}": ${a.question ?? ""}`;
    return d
      ? `${card}\n  - draft (${d.channel ?? "?"} to ${JSON.stringify(d.to)}):\n\n    > ${(d.text ?? "").replaceAll("\n", "\n    > ")}`
      : card;
  }
  return `${i.tool} ${JSON.stringify(i.args)}`;
}

/**
 * The decision log, as Markdown: per case, what really happened (his steps, the arrivals its episodes rest on) and,
 * per agent, each decision with its replay instant and the agent's own last words for that wake; a wake that saw one
 * of the case's arrivals and wrote nothing about it is "stayed quiet". Pure.
 */
// ponytail: a case's arrivals are its episodes' units; one resting only on observations shows its decisions, not its arrivals.
export function decisionLogOf({
  arrivals,
  intents,
  rows,
  run,
  unitsOf,
  wakes,
}: {
  arrivals: Map<string, { at: string; source: string }>;
  intents: Intent[];
  rows: Row[];
  run: string;
  unitsOf: Map<string, string[]>;
  wakes: ReadWake[];
}) {
  const agents = [
    ...new Set([
      ...wakes.map((w) => w.agent),
      ...intents.map((i) => columnOf(i.agent)),
    ]),
  ].toSorted();
  const out = [`# Decision log, replay run ${run}`, ""];
  for (const r of rows) {
    const ids = [
      ...r.items.flatMap((i) => i.evidence),
      ...r.life.matters.map((m) => m.id),
    ];
    const units = [...new Set(ids.flatMap((id) => unitsOf.get(id) ?? []))]
      .filter((u) => arrivals.has(u))
      .toSorted((a, b) =>
        (arrivals.get(a)?.at ?? "").localeCompare(arrivals.get(b)?.at ?? "")
      );
    const cites = (v: unknown) => {
      const s = JSON.stringify(v);
      return [...ids, ...units].some((id) => s.includes(id));
    };
    out.push(`## ${r.key}`, "", "**What really happened**", "");
    for (const i of r.items) {
      const it = i as typeof i & { outcome?: string; what?: string };
      out.push(
        `- ${i.dates.join(", ") || "no date"}, ${i.how}: ${it.what ?? ""}${it.outcome ? ` (${it.outcome})` : ""}`
      );
    }
    out.push(
      `- Arrivals: ${units.map((u) => `${arrivals.get(u)?.at} ${arrivals.get(u)?.source} (${u})`).join("; ") || "none in the window"}`,
      `- Life on the last day: ${r.life.verdict}`,
      ""
    );
    for (const agent of agents) {
      out.push(`### ${agent}`, "");
      const own = wakes.filter((w) => w.agent === agent);
      const lines = [
        ...intents
          .filter((i) => columnOf(i.agent) === agent && cites(i.args))
          .map((i) => ({
            at: i.at,
            text: intentLineOf(i),
            why: whyOf(i, own),
          })),
        ...own
          .filter(
            (w) =>
              w.arrivals.some((u) => units.includes(u)) &&
              !intents.some(
                (i) =>
                  columnOf(i.agent) === agent && i.at === w.at && cites(i.args)
              )
          )
          .map((w) => ({
            at: w.at,
            text: "saw its arrival, stayed quiet",
            why: w.read.answer,
          })),
      ].toSorted((a, b) => a.at.localeCompare(b.at));
      out.push(
        ...(lines.length
          ? lines.map(
              (l) =>
                `- ${l.at}: ${l.text}${l.why ? `\n  - why: ${l.why.split("\n")[0]}` : ""}`
            )
          : ["- nothing"]),
        ""
      );
    }
  }
  return out.join("\n");
}
