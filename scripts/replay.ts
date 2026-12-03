// `bun scripts/replay.ts --baseline` | `--group [--answered] [--keep]` | `--rules [--keep]` |
// `--run --agent <name>=<command> … [--until <instant>] [--keep]`: his matters replay
// (docs/operations.md, "The replay"), the question cases' sibling (`question-cases.ts`: its settings strip and lock).
// A replayed copy of his Life, in Life's folder on this Mac, reads as of a clock the driver moves: memory/ from his data
// repo's nightly commit at or before the clock (`git archive`, .git read only), truth/ from the window's last (his
// directory is never migrated, so an older one may not parse), his deletions of today laid over, the index, passages and vectors copied (search ends at the clock's day). The driver walks the window's
// arrivals in time order, each morning's commit swapped in, his answers fed at their recorded instant, and runs each
// agent's command per event (the event as JSON on stdin, the copy in its environment). Every write an agent calls is
// kept as an intent (`core/replay.ts`), nothing outward ever goes. The cases (`docs/evals/matters-replay.json` in his
// data) are scored per agent: its first useful result on each row against his first step by hand. `--baseline`
// counts the cases as labelled (rows, Life's coverage, his action labels); `--rules` reads his answers back through the
// modes and applies each of his rules on a copy at its instant (`runRules`); `--group` scores the fold list made on a copy
// against his grouping answers (`groupScoreOf`). `replay-checks.ts` runs step 3's evidence checks and waits on a copy. Prints counts, never his words.

import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { clock, daysBefore } from "@life/server/src/core/clock";
import {
  linesOf,
  readJson,
  rowsOf,
  writeJson,
} from "@life/server/src/core/files";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { MACHINE_DIR } from "@life/server/src/core/platform";
import {
  Intent,
  REPLAY_INTENTS,
  WakePointer,
} from "@life/server/src/core/replay";
import { copyDb } from "@life/server/src/host/export";
import { ARRIVAL_QUIET } from "@life/server/src/memory/arrival-gate";
import {
  decidingOf,
  INSTRUCTIONS,
  instructionsOn,
  modeOf,
  OwnerInstruction,
} from "@life/server/src/memory/instructions";
import { readMatterNow } from "@life/server/src/memory/matter-folds";
import {
  CORRECTIONS,
  INDEX,
  PASSAGES,
  VECTORS,
} from "@life/server/src/memory/memory-files";
import { ARCHIVE } from "@life/server/src/sources/archived";
import { z } from "zod";
import { alone, writeMeasuredSettings } from "./question-cases";
import {
  columnOf,
  decisionLogOf,
  LIFE_COLUMN,
  readEpisodeUnitsAt,
  SESSION_READERS,
} from "./replay-log";

/** His replay cases: his data, never this repo. */
export const CASES = join(OWNER_DATA_DIR, "docs/evals/matters-replay.json");
/** Where each run's scores go: his data. */
export const RESULTS = join(OWNER_DATA_DIR, "docs/evals/matters-replay");
/** The replayed copies, in Life's folder on this Mac: never in a checkout. */
export const COPIES = join(MACHINE_DIR, "replay");
/** A unit's sources that are not arrivals: the Mac's own screen time. */
const NOT_ARRIVALS = new Set(["screen"]);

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
const Row = z.looseObject({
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
/** The replay's cases: its window (the first and last nightly commits' instants), his answers' instant and the rows. */
export const ReplayCases = z.looseObject({
  answeredAt: z.iso.datetime(),
  from: z.iso.datetime(),
  rows: z.array(Row),
  to: z.iso.datetime(),
});
export type ReplayCases = z.infer<typeof ReplayCases>;

/** How many of `values` take each value, sorted; an absent one is `-`. */
const countOf = (values: (string | undefined)[]) =>
  Object.fromEntries(
    [...Map.groupBy(values, (v) => v ?? "-")]
      .map(([k, list]) => [k, list.length] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );

/** The cases as labelled, in counts: rows, Life's coverage, his action and timing labels, his grouping answers. */
export const baselineOf = (c: ReplayCases) => ({
  act: countOf(c.rows.map((r) => r.answer.act)),
  acts: c.rows.filter((r) => r.answer.act).length,
  coverage: countOf(c.rows.map((r) => r.life.verdict)),
  group: countOf(c.rows.map((r) => r.answer.group)),
  rows: c.rows.length,
  when: countOf(c.rows.map((r) => r.answer.when)),
});

/** One event the driver hands each agent: an arrival (a unit's facts, never its words) or his answers. */
export type ReplayEvent =
  | {
      at: string;
      id: string;
      kind: "arrival";
      people: string[];
      source: string;
    }
  | {
      answers: (Row["answer"] & { key: string })[];
      at: string;
      kind: "answers";
    }
  | { at: string; kind: "end" };

/**
 * A unit as an arrival: once quiet past its end (`ARRIVAL_QUIET`, when Life's arrival gate first reads it; a unit is a
 * chat's day, so its later lines arrive with its first).
 */
const ArrivedUnit = z.looseObject({
  end: z.iso.datetime(),
  id: z.string(),
  people: z.array(z.string()).default([]),
  source: z.string(),
});

/**
 * The replay's events in time order: the units `units` (the last commit's) that ended in the window, then his answers
 * at their instant. Pure.
 */
// ponytail: a unit arrives whole at its end; a message-by-message timeline needs the archive's own times.
export function timelineOf(c: ReplayCases, units: unknown[]): ReplayEvent[] {
  const arrivals = units.flatMap((u) => {
    const p = ArrivedUnit.safeParse(u);
    return p.success &&
      !NOT_ARRIVALS.has(p.data.source) &&
      p.data.end > c.from &&
      p.data.end <= c.to
      ? [
          {
            at: new Date(Date.parse(p.data.end) + ARRIVAL_QUIET).toISOString(),
            id: p.data.id,
            kind: "arrival" as const,
            people: p.data.people,
            source: p.data.source,
          },
        ]
      : [];
  });
  const answers: ReplayEvent = {
    answers: c.rows.map((r) => ({ ...r.answer, key: r.key })),
    at: c.answeredAt,
    kind: "answers",
  };
  return [...arrivals, answers].toSorted((a, b) => a.at.localeCompare(b.at));
}

/** Not a card's preview: Life's desk agents call `request_decision` once to see the card, then again `previewed` to ask it. Pure. */
export const isAsked = (i: Intent) =>
  !(
    columnOf(i.agent) === LIFE_COLUMN &&
    i.tool === "request_decision" &&
    !(i.args as { previewed?: unknown } | undefined)?.previewed
  );

/** A write the replay credits: a draft ready for his tap, a to-do item done, a matter closed. An offer, a wake or a reminder alone earns nothing. */
export function isUsefulIntent(i: Intent) {
  const a = (i.args ?? {}) as {
    correction?: { kind?: string; matter?: unknown };
    draft?: unknown;
    drafts?: unknown;
    kind?: string;
  };
  return (
    (i.tool === "request_decision" && Boolean(a.draft || a.drafts)) ||
    (i.tool === "change_todo_item" && a.kind === "done") ||
    (i.tool === "correct_memory" &&
      a.correction?.kind === "outdated" &&
      Boolean(a.correction.matter))
  );
}

/** His first step on a row, by hand or with an AI session: its day, none when he did nothing yet. */
const firstManualOf = (r: Row) =>
  r.items
    .filter((i) => i.how !== "not done")
    .flatMap((i) => i.dates)
    .toSorted()[0];

/** A matter closed: an `outdated` correction naming it. */
const isClose = (i: Intent) =>
  (i.args as { correction?: { kind?: string } } | undefined)?.correction
    ?.kind === "outdated";

/** The first day a row's evidence shows a step done: a close before it rests on nothing yet (the gift, refused later). */
const firstDoneOf = (r: Row) =>
  r.items
    .filter((i) => i.outcome === "done")
    .flatMap((i) => i.dates)
    .toSorted()[0];

/**
 * Each agent's score over the rows: per row, its first useful intent citing one of the row's ids (its steps' evidence,
 * its matters) against his first manual step, and as counts `ahead` (on or before his day), `late` and `none`. A close
 * earns nothing before the row's evidence shows a step done (`firstDoneOf`). Pure.
 */
// ponytail: a row is matched by the ids an intent's arguments cite; an intent citing none of them is not scored.
export function scoresOf(rows: Row[], intents: Intent[]) {
  const byAgent = Map.groupBy(
    intents.filter(isUsefulIntent).toSorted((a, b) => a.at.localeCompare(b.at)),
    (i) => columnOf(i.agent)
  );
  return [...byAgent].map(([agent, useful]) => {
    const per = rows.map((r) => {
      const ids = [
        ...r.items.flatMap((i) => i.evidence),
        ...r.life.matters.map((m) => m.id),
      ];
      const done = firstDoneOf(r);
      const first = useful.find((i) => {
        const args = JSON.stringify(i.args);
        const isEarlyClose = isClose(i) && !(done && i.at.slice(0, 10) >= done);
        return !isEarlyClose && ids.some((id) => args.includes(id));
      });
      const manual = firstManualOf(r);
      const isAhead = first && (!manual || first.at.slice(0, 10) <= manual);
      const late = first ? "late" : "none";
      const mark = isAhead ? "ahead" : late;
      return { at: first?.at, key: r.key, manual, mark, tool: first?.tool };
    });
    return { agent, counts: countOf(per.map((p) => p.mark)), rows: per };
  });
}

/** The local days a unit of the window may be filed under: a day either side of its UTC days. */
const daysOf = (c: ReplayCases) => {
  const days: string[] = [];
  for (
    let d = daysBefore(c.from.slice(0, 10), 1);
    d <= daysBefore(c.to.slice(0, 10), -1);
    d = daysBefore(d, -1)
  ) {
    days.push(d);
  }
  return days;
};

/** The subject of his data repo's nightly commit, `Memory: <day>`, as `git log --grep` takes it. */
const NIGHTLY = "^Memory: 20";

/** His data repo's nightly commit (`Memory: <day>`) at or before `at`. */
export async function nightlyAt(at: string) {
  const sha = (
    await Bun.$`git -C ${OWNER_DATA_DIR} log -1 --format=%H --before=${at} --grep=${NIGHTLY}`.text()
  ).trim();
  if (!sha) {
    throw new Error(`no nightly commit at or before ${at}`);
  }
  return sha;
}

/** Where the copy's watcher pass (`publishToday`) rewrites today's units: the morning's commit holds them, never a tail. */
const TODAY_UNITS = "units/";

/** Each file under `dir` and its size in bytes, by its path under `dir`. */
export const sizesOf = (dir: string) =>
  new Map(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const p = join(e.parentPath, e.name);
        return [relative(dir, p), statSync(p).size] as const;
      })
  );

/**
 * What the copy itself appended under `dir` since `sizes` (each file's size then), by path: a grown file's new bytes,
 * a new file whole. A file that shrank was rewritten (a derived folder) and keeps nothing, nor today's units. Reads disk.
 */
// ponytail: a rewritten file that grew passes for appended; memory's append-only files are the ones the door writes.
export const ownTailsOf = (dir: string, sizes: Map<string, number>) =>
  [...sizesOf(dir)].flatMap(([p, size]) => {
    const was = sizes.get(p) ?? 0;
    return size > was && !p.startsWith(TODAY_UNITS)
      ? [[p, readFileSync(join(dir, p)).subarray(was)] as const]
      : [];
  });

/** `kept` with `tails` added after each path's earlier bytes. Pure. */
export const keptOf = (
  kept: Map<string, Buffer>,
  tails: (readonly [string, Buffer])[]
) =>
  new Map([
    ...kept,
    ...tails.map(
      ([p, b]) =>
        [p, Buffer.concat([kept.get(p) ?? Buffer.alloc(0), b])] as const
    ),
  ]);

/**
 * The copy's memory/ as commit `sha` holds it and truth/ as `truthSha` does (the window's last: `truth/` is never
 * migrated, so an older one may not parse with today's code), his deletions of today laid over (`deleted` corrections),
 * then what the copy itself wrote since its first morning (`own`, `ownTailsOf` kept by `keptOf`: the door's decisions, instructions…) laid
 * back on top, so the copy's desk store never points at lines a morning wiped.
 */
// ponytail: a person he added to truth/ later is known from the first morning; only memory/ is as of the clock.
export async function unpackAt(
  data: string,
  sha: string,
  truthSha = sha,
  own: (readonly [string, Buffer])[] = []
) {
  for (const p of ["memory", "truth"]) {
    rmSync(join(data, p), { force: true, recursive: true });
  }
  mkdirSync(data, { recursive: true });
  await Bun.$`git -C ${OWNER_DATA_DIR} archive ${sha} memory | tar -x -C ${data}`.quiet();
  await Bun.$`git -C ${OWNER_DATA_DIR} archive ${truthSha} truth | tar -x -C ${data}`.quiet();
  const copied = join(data, "memory", "corrections.jsonl");
  const kept = new Set(linesOf(copied));
  const deletions = linesOf(CORRECTIONS).filter(
    (l) =>
      !kept.has(l) && (JSON.parse(l) as { kind?: string }).kind === "deleted"
  );
  if (deletions.length > 0) {
    mkdirSync(dirname(copied), { recursive: true });
    writeFileSync(copied, `${deletions.join("\n")}\n`, { flag: "a" });
  }
  for (const [p, bytes] of own) {
    const to = join(data, "memory", p);
    mkdirSync(dirname(to), { recursive: true });
    appendFileSync(to, bytes);
  }
}

/**
 * A new replayed copy at `dir`: its state (measured settings with its desk on pi, the index, passages and vectors; no desk store yet), the
 * archive's stores its units' words are read from (`VACUUM INTO`, his archive opened read-only), its clock file.
 */
// ponytail: the archive is today's, read only up to the clock (`readEndOf`); media is left out.
export function makeCopy(dir: string, at: string) {
  const archive = join(dir, "archive");
  mkdirSync(archive, { mode: 0o700, recursive: true });
  for (const f of readdirSync(ARCHIVE).filter((n) => n.endsWith(".sqlite"))) {
    copyDb(join(ARCHIVE, f), join(archive, f));
  }
  const state = join(dir, "state");
  mkdirSync(state, { mode: 0o700, recursive: true });
  const settings = join(state, "settings.json");
  cpSync(join(LIFE_STATE_DIR, "settings.json"), settings);
  writeMeasuredSettings(settings);
  // Life's desk on pi: Life's pi route, the outside agents' model (`piRouteOf`).
  const s = readJson<{ desk?: object }>(settings) ?? {};
  writeJson(settings, { ...s, desk: { ...s.desk, defaultRuntime: "pi" } });
  for (const p of [INDEX, PASSAGES, VECTORS]) {
    const to = join(state, p.slice(LIFE_STATE_DIR.length));
    mkdirSync(dirname(to), { recursive: true });
    copyDb(p, to);
  }
  writeFileSync(join(dir, "clock"), at);
}

/** The copy's environment: a second Life of its own, its clock the driver's. */
export const envOf = (dir: string) => ({
  LIFE_MACHINE_DIR: dir,
  LIFE_OWNER_DATA_DIR: join(dir, "data"),
  LIFE_REPLAY_CLOCK: join(dir, "clock"),
  LIFE_STATE_DIR: join(dir, "state"),
});

/** The run's decision log (`replay-log.ts`), from its intents and its wakes' sessions, beside its scores in his data. */
async function writeDecisionLog(
  c: ReplayCases,
  { dir, last, run }: { dir: string; last: string; run: string },
  events: ReplayEvent[],
  intents: Intent[]
) {
  const wakes = rowsOf(join(dir, "wakes.jsonl"), WakePointer).map((w) => ({
    ...w,
    read: SESSION_READERS[w.agent]?.(w) ?? {
      answer: "",
      calls: [],
    },
  }));
  const arrivals = new Map(
    events.flatMap((e) =>
      e.kind === "arrival" ? [[e.id, { at: e.at, source: e.source }]] : []
    )
  );
  const log = decisionLogOf({
    arrivals,
    intents,
    rows: c.rows,
    run,
    unitsOf: await readEpisodeUnitsAt(last),
    wakes,
  });
  mkdirSync(join(RESULTS, run), { recursive: true });
  writeFileSync(join(RESULTS, run, "decisions.md"), log);
}

/** One agent: its name and the command run per event. */
interface ReplayAgent {
  command: string;
  name: string;
}

/**
 * The copy's connector for outside agents (`replay-connector.ts`), started in the copy's environment with the run's
 * tokens: its URL once it listens, and its process to stop. Restarted on each morning's swap, so no read is stale.
 */
async function startConnector(dir: string, tokens: Record<string, string>) {
  const child = Bun.spawn(
    ["bun", join(import.meta.dir, "replay-connector.ts")],
    {
      env: {
        ...process.env,
        ...envOf(dir),
        LIFE_REPLAY_TOKENS: JSON.stringify(tokens),
      },
      stderr: Bun.file(join(dir, "connector.log")),
      stdout: "pipe",
    }
  );
  const { value } = await child.stdout.getReader().read();
  const port = Number(new TextDecoder().decode(value).trim());
  if (!port) {
    child.kill();
    throw new Error(
      `the replay's connector did not start (${dir}/connector.log)`
    );
  }
  return { child, url: `http://127.0.0.1:${port}/mcp` };
}

/**
 * The run: a copy made, every event in time order (each morning's commit swapped in first, the clock moved), each
 * agent's command run on it, then the intents scored and kept in his data. The copy is removed unless `keep` or an
 * agent failed (its log stays to be read).
 */
async function runReplay(
  c: ReplayCases,
  agents: ReplayAgent[],
  { keep, until }: { keep: boolean; until?: string }
) {
  const run = clock().toISOString().replaceAll(":", "-");
  const dir = join(COPIES, run);
  const last = await nightlyAt(c.to);
  const units = await Promise.all(
    daysOf(c).map((d) =>
      Bun.$`git -C ${OWNER_DATA_DIR} show ${last}:memory/units/${d}.jsonl`
        .nothrow()
        .quiet()
        .text()
    )
  );
  const timeline = timelineOf(
    c,
    units
      .join("\n")
      .split("\n")
      .flatMap((l) => (l ? [JSON.parse(l) as unknown] : []))
  ).filter((e) => !until || e.at <= until);
  // The run's end, after its last event: an agent that batches arrivals flushes there.
  const endAt = timeline.at(-1)?.at ?? c.to;
  const events: ReplayEvent[] = [...timeline, { at: endAt, kind: "end" }];
  let unpacked = "";
  const memory = join(dir, "data", "memory");
  let sizes = new Map<string, number>();
  /** Everything the copy wrote since its first morning: each morning's nightly commit never holds it. */
  let own = new Map<string, Buffer>();
  /** Each agent's token on the copy's connector: random per run, its claim the agent's name. */
  const tokenOf = new Map(
    agents.map((a) => [a.name, randomBytes(24).toString("base64url")])
  );
  const tokens = Object.fromEntries(
    [...tokenOf].map(([name, token]) => [token, name])
  );
  let connector: Awaited<ReturnType<typeof startConnector>> | undefined;
  /** Events each agent's command failed on: a failing agent leaves its column empty, so the run says so. */
  const failed = new Map<string, number>();
  try {
    makeCopy(dir, c.from);
    for (const e of events) {
      // biome-ignore lint/performance/noAwaitInLoops: one event at a time, in time order: the clock only moves forward
      const sha = await nightlyAt(e.at);
      if (sha !== unpacked) {
        connector?.child.kill();
        await connector?.child.exited;
        own = unpacked ? keptOf(own, ownTailsOf(memory, sizes)) : own;
        await unpackAt(join(dir, "data"), sha, last, [...own]);
        unpacked = sha;
        writeFileSync(join(dir, "clock"), e.at);
        connector = await startConnector(dir, tokens);
        // After the connector brought the morning to today's shape: what grows from here is the copy's own.
        sizes = sizesOf(memory);
      }
      writeFileSync(join(dir, "clock"), e.at);
      for (const a of agents) {
        const log = openSync(join(dir, `${a.name}.log`), "a");
        const child = Bun.spawn(["sh", "-c", a.command], {
          env: {
            ...process.env,
            ...envOf(dir),
            LIFE_REPLAY_MCP_TOKEN: tokenOf.get(a.name),
            LIFE_REPLAY_MCP_URL: connector?.url,
          },
          stderr: log,
          stdin: new Blob([JSON.stringify(e)]),
          stdout: "ignore",
        });
        // biome-ignore lint/performance/noAwaitInLoops: agents take each event in turn, on one copy
        if ((await child.exited.finally(() => closeSync(log))) !== 0) {
          failed.set(a.name, (failed.get(a.name) ?? 0) + 1);
        }
      }
    }
    const intents = rowsOf(
      join(dir, "state", REPLAY_INTENTS.slice(LIFE_STATE_DIR.length)),
      Intent
    ).filter(isAsked);
    const scores = scoresOf(c.rows, intents);
    writeJson(join(RESULTS, `${run}.json`), { events: events.length, scores });
    await writeDecisionLog(c, { dir, last, run }, events, intents);
    console.table({ events: events.length, intents: intents.length });
    console.table(Object.fromEntries(scores.map((s) => [s.agent, s.counts])));
    for (const [name, n] of failed) {
      console.error(
        `${name} failed on ${n} of ${events.length} events (${dir}/${name}.log)`
      );
      process.exitCode = 1;
    }
  } finally {
    connector?.child.kill();
    if (!keep && failed.size === 0) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

/** The fold list as `group-endings` writes it: the open matters, the groups (each matter's id first). */
const FoldList = z.looseObject({
  groups: z.array(
    z.looseObject({ matters: z.array(z.looseObject({ id: z.string() })) })
  ),
  open: z.array(z.string()),
});
type FoldList = z.infer<typeof FoldList>;

/**
 * His grouping answers against a fold list: a `one` row passes when its open matters end in one group (inapplicable
 * with fewer than two open), a `fine` row when no two of its open matters share one; unanswered rows unscored. A group
 * joining matters of two rows (any of them, answered or not) is crossed. Pure.
 */
export function groupScoreOf(rows: readonly Row[], list: FoldList) {
  const open = new Set(list.open);
  const groupOf = new Map(
    list.groups.flatMap((g, i) => g.matters.map((m) => [m.id, i] as const))
  );
  const rowKeysOf = (id: string) =>
    rows
      .filter((r) => r.life.matters.some((m) => m.id === id))
      .map((r) => r.key);
  const answered = rows.flatMap((r) => {
    const { group } = r.answer;
    if (!group) {
      return [];
    }
    const ids = r.life.matters.map((m) => m.id).filter((id) => open.has(id));
    const groups = ids.map((id) => groupOf.get(id) ?? `alone:${id}`);
    const kept = group === "one" ? 1 : groups.length;
    const isKept = new Set(groups).size === kept;
    let outcome = isKept ? "pass" : "fail";
    if (ids.length < 2) {
      outcome = "inapplicable";
    }
    return [{ group, key: r.key, outcome }];
  });
  const crossed = list.groups.flatMap((g, i) => {
    const keys = new Set(g.matters.flatMap((m) => rowKeysOf(m.id)));
    return keys.size > 1 ? [{ group: i, rows: [...keys] }] : [];
  });
  return { answered, crossed };
}

/**
 * `--group`: a copy of his Life at the window's last nightly commit (the app's pending migrations run there first, as
 * at its next start), the fold list made on it (`group-endings`; `answeredOnly`: the answered rows' matters alone),
 * scored against his grouping answers and kept with the list in his data. The copy is removed unless `keep`.
 */
async function runGroup(c: ReplayCases, answeredOnly: boolean, keep: boolean) {
  const run = clock().toISOString().replaceAll(":", "-");
  const dir = join(COPIES, run);
  const out = join(RESULTS, `fold-${run}.json`);
  const only = answeredOnly
    ? c.rows
        .filter((r) => r.answer.group)
        .flatMap((r) => r.life.matters.map((m) => m.id))
    : [];
  try {
    makeCopy(dir, c.to);
    await unpackAt(join(dir, "data"), await nightlyAt(c.to));
    const child = Bun.spawn(
      [
        "bun",
        "life",
        "memory",
        "group-endings",
        out,
        ...(only.length ? ["--only", only.join(",")] : []),
      ],
      {
        env: { ...process.env, ...envOf(dir) },
        stderr: "inherit",
        stdout: "ignore",
      }
    );
    if ((await child.exited) !== 0) {
      throw new Error("group-endings failed");
    }
    const list = FoldList.parse(readJson(out));
    const score = groupScoreOf(c.rows, list);
    writeJson(out, { ...list, score });
    console.table(
      Object.fromEntries(
        ["one", "fine"].map((g) => [
          g,
          countOf(
            score.answered.filter((a) => a.group === g).map((a) => a.outcome)
          ),
        ])
      )
    );
    console.table({
      crossed: score.crossed.length,
      groups: list.groups.length,
      open: list.open.length,
    });
    console.log(out);
  } finally {
    if (!keep) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
}

/** What his timing word asks of a card's push (`when`): now interrupts; later that day waits for a set moment. */
const TIMING: Record<string, "batch" | "interrupt"> = {
  day: "batch",
  now: "interrupt",
};

/**
 * His answers fed as his words, each a `matter:` instruction on every matter of its row (`matterNow`: where each is now,
 * through folds), at their instant in row order; then read back through the one precedence: per answered row, whether
 * every matter's mode is his `act` (`modeOf`) and its timing his `when` (`decidingOf` over interrupt, batch, quiet).
 * A matter two rows share takes the later row's word, so the earlier row fails. Pure.
 */
export function answersScoreOf(
  c: Pick<ReplayCases, "answeredAt" | "rows">,
  matterNow: (id: string) => string = (id) => id
) {
  const lines = c.rows.flatMap((r) =>
    r.life.matters.flatMap((m) => {
      const scope = `matter:${matterNow(m.id)}`;
      const when = r.answer.when && TIMING[r.answer.when];
      return [
        ...(r.answer.act
          ? [{ at: c.answeredAt, effect: r.answer.act, scope }]
          : []),
        ...(when ? [{ at: c.answeredAt, effect: when, scope }] : []),
      ];
    })
  );
  const on = (id: string) =>
    instructionsOn(lines, { matter: matterNow(id) }) as Parameters<
      typeof modeOf
    >[0];
  const outcomeOf = (r: Row, isKept: (r: Row, id: string) => boolean) => {
    if (r.life.matters.length === 0) {
      return "inapplicable";
    }
    return r.life.matters.every((m) => isKept(r, m.id)) ? "pass" : "fail";
  };
  const scored = (
    key: "act" | "when",
    isKept: (r: Row, id: string) => boolean
  ) =>
    c.rows.flatMap((r) =>
      r.answer[key] ? [{ key: r.key, outcome: outcomeOf(r, isKept) }] : []
    );
  return {
    act: scored("act", (r, id) => modeOf(on(id)) === r.answer.act),
    when: scored(
      "when",
      (r, id) =>
        decidingOf(on(id), ["interrupt", "batch", "quiet"]).at(-1)?.effect ===
        TIMING[r.answer.when ?? ""]
    ),
  };
}

/** Each matter a rule closed against the rows: per row holding one, how many of its matters it closed of how many. Pure. */
export function ruleScoreOf(rows: readonly Row[], closed: readonly string[]) {
  const shut = new Set(closed);
  const held = new Set(rows.flatMap((r) => r.life.matters.map((m) => m.id)));
  return {
    elsewhere: closed.filter((id) => !held.has(id)).length,
    rows: rows.flatMap((r) => {
      const n = r.life.matters.filter((m) => shut.has(m.id)).length;
      return n > 0
        ? [{ closed: n, key: r.key, of: r.life.matters.length }]
        : [];
    }),
  };
}

/**
 * `--rules`: his answers read back through the modes (`answersScoreOf`, his matters as they are now); then each
 * `suppress` he gave in the window or up to his answers applied on a copy at its instant (`rule-matches`, as the door applies it), the
 * matters it closed scored per row (`ruleScoreOf`). Kept in his data; each copy removed unless `keep`.
 */
async function runRules(c: ReplayCases, keep: boolean) {
  const run = clock().toISOString().replaceAll(":", "-");
  const answers = answersScoreOf(c, readMatterNow());
  for (const k of ["act", "when"] as const) {
    console.table({ [k]: countOf(answers[k].map((a) => a.outcome)) });
  }
  const rules = rowsOf(INSTRUCTIONS, OwnerInstruction).filter(
    (i) =>
      i.effect === "suppress" &&
      i.at > c.from &&
      i.at <= ([c.to, c.answeredAt].toSorted().at(-1) ?? c.to)
  );
  const last = await nightlyAt(c.to);
  const applied: { closed: string[]; rule: string; score: unknown }[] = [];
  for (const rule of rules) {
    const dir = join(COPIES, `${run}-${rule.id}`);
    try {
      makeCopy(dir, rule.at);
      // biome-ignore lint/performance/noAwaitInLoops: one copy at a time
      await unpackAt(join(dir, "data"), await nightlyAt(rule.at), last);
      const out =
        await Bun.$`bun life memory rule-matches ${JSON.stringify(rule)}`
          .env({ ...process.env, ...envOf(dir) })
          .text();
      const closed = z
        .array(z.object({ id: z.string() }))
        .parse(JSON.parse(out))
        .map((m) => m.id);
      const score = ruleScoreOf(c.rows, closed);
      applied.push({ closed, rule: rule.id, score });
      console.table({
        closed: closed.length,
        elsewhere: score.elsewhere,
        rule: rule.id,
      });
      console.table(score.rows.map(({ closed: n, of }) => ({ closed: n, of })));
    } finally {
      if (!keep) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  }
  const out = join(RESULTS, `rules-${run}.json`);
  writeJson(out, { answers, applied });
  console.log(out);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      agent: { multiple: true, type: "string" },
      answered: { type: "boolean" },
      baseline: { type: "boolean" },
      group: { type: "boolean" },
      keep: { type: "boolean" },
      rules: { type: "boolean" },
      run: { type: "boolean" },
      until: { type: "string" },
    },
  });
  const cases = ReplayCases.parse(readJson(CASES));
  if (values.baseline) {
    const b = baselineOf(cases);
    console.table({ acts: b.acts, rows: b.rows });
    for (const k of ["coverage", "act", "when", "group"] as const) {
      console.table(b[k]);
    }
  } else if (values.run) {
    const agents = (values.agent ?? []).map((a) => {
      const [name, ...command] = a.split("=");
      if (!(name && command.length)) {
        throw new Error(`not an agent: ${a} (name=command)`);
      }
      return { command: command.join("="), name };
    });
    await alone(() =>
      runReplay(cases, agents, {
        keep: Boolean(values.keep),
        until: values.until,
      })
    );
  } else if (values.group) {
    await alone(() =>
      runGroup(cases, Boolean(values.answered), Boolean(values.keep))
    );
  } else if (values.rules) {
    await alone(() => runRules(cases, Boolean(values.keep)));
  } else {
    console.log(
      "--baseline, --group [--answered] [--keep], --rules [--keep], or --run --agent <name>=<command> … [--until <instant>] [--keep]"
    );
  }
}
