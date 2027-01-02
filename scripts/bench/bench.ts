// `bun bench [--models opus --models …] [--runs n] [--judge engine/model/effort]`: how well candidate models do Life's deep steps (episodes, then extract)
// on the hand-checked days (the truth set, ~/Life/docs/evals/truth-*.json), against what Life runs (his engine's deep tier). Each run is the real pipeline on its own
// throwaway copy of the data (empty memory, today's truth/), read with his engine or one model through `LIFE_LLM`, in its own
// throwaway worktree of this code (its log and run folders apart, nothing in his runs); Life's judge tier (or `--judge`, to
// keep one judge across benches when his engine changes) then grades its memory lines against the days' hand-checked facts
// and his answered fact checks (scripts/evals/fact-eval.ts), and its episodes against their timelines (scripts/evals/timeline.ts, by code).
// It prints the table and writes nothing of his.

import { cpSync } from "node:fs";
import { cp, mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import { clock, HOUR, MIN } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import type { LogEvent } from "@life/server/src/core/log";
import { LOG_DIR, logDays, logEvents } from "@life/server/src/core/log";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
} from "@life/server/src/core/paths";
import { exec, execOk } from "@life/server/src/core/proc";
import { spendGuard } from "@life/server/src/host/health/spending";
import { answeredFactChecks } from "@life/server/src/memory/corrections/corrections";
import { episodes } from "@life/server/src/memory/episodes/episodes";
import { endStepsOnRecords } from "@life/server/src/memory/matters/matter-controls";
import { readMattersSince } from "@life/server/src/memory/matters/matter-index-reads";
import { extract } from "@life/server/src/memory/observations/extract";
import { memoryLinesNow } from "@life/server/src/memory/pages/doubts";
import { readPeople } from "@life/server/src/memory/people/read-people";
import { modelCallsOf } from "@life/server/src/memory/runs/run-log";
import type { tally } from "@life/server/src/memory/runs/tally";
import { locked } from "@life/server/src/memory/store/memory-lock";
import { gather } from "@life/server/src/memory/units/gather";
import { publishUnits } from "@life/server/src/memory/units/unit-writer";
import { add, NONE } from "@life/server/src/models/contract/model-call";
import { llmFor, llmSpec } from "@life/server/src/models/llm";
import { newestTurn } from "@life/server/src/voice-server/voice-store";
import { z } from "zod";

import type { timelineScore } from "../evals/timeline";
import { TruthSet } from "../evals/timeline";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";

const EVALS = join(OWNER_DATA_DIR, "docs/evals");
/** The truth set: each file one or more days, with their facts and timeline. */
const truthFiles = async () =>
  (await Array.fromAsync(new Bun.Glob("truth-*.json").scan(EVALS)))
    .toSorted()
    .map((f) => join(EVALS, f));
const readTruth = async (file: string) =>
  TruthSet.parse(await Bun.file(file).json());
/** Short names for `--models` (an `engine/model/effort` works too). */
// Benched 20 Oct and dropped: MiMo V2.6 Pro (at high it spends the whole token budget reasoning, at medium its host
// errors) and DeepSeek V4 Pro 0813 (below every Sol run, slower and dearer than Flash).
const MODELS: Record<string, string> = {
  opus: "claude/opus/medium",
};
/** What Life runs, always benched, at least twice so its own spread shows. */
const BASELINE = "life";
/** What a copy starts from: no memory, only what is his or describes his sources (no corrections: they hide memory lines). */
const SEED = [
  "truth",
  "memory/zones.jsonl",
  "memory/files.jsonl",
  "memory/people-inferred.jsonl",
  "memory/repos-inferred.jsonl",
];
const ERROR_LINE = /^error: .*$/mu;

const CountsSchema = z.object({
  both: z.number(),
  contradicted: z.number(),
  held: z.number(),
  judge: z.string().optional(),
  missed: z.number(),
  outdated: z.number(),
  restated: z.number(),
  trues: z.number(),
  ungraded: z.number(),
});
const CheckCountSchema = z.object({ checked: z.number(), ok: z.number() });
const TimelineCountsSchema = z.object({
  duplicates: z.number(),
  end: CheckCountSchema,
  extra: z.number(),
  found: z.number(),
  merged: z.number(),
  missed: z.number(),
  place: CheckCountSchema,
  start: CheckCountSchema,
  truth: z.number(),
});
const ReadDaysResultSchema = z.object({
  calls: z.number(),
  cost: z.string(),
  failed: z.number(),
  memoryLines: z.number(),
  model: z.string(),
});

/** What eval.ts --json prints: the counts and the judge that gave them. */
type Counts = ReturnType<typeof tally>["counts"] & { judge?: string };
type TimelineCounts = ReturnType<typeof timelineScore>["counts"];
const wrong = (c: Counts) => c.contradicted + c.restated;
const sumCounts = (all: Counts[]): Counts =>
  all.reduce((a, b) => ({
    both: a.both + b.both,
    contradicted: a.contradicted + b.contradicted,
    held: a.held + b.held,
    ...(a.judge !== undefined ? { judge: a.judge } : {}),
    missed: a.missed + b.missed,
    outdated: a.outdated + b.outdated,
    restated: a.restated + b.restated,
    trues: a.trues + b.trues,
    ungraded: a.ungraded + b.ungraded,
  }));
const sumTimelines = (all: TimelineCounts[]): TimelineCounts =>
  all.reduce((a, b) => ({
    duplicates: a.duplicates + b.duplicates,
    end: { checked: a.end.checked + b.end.checked, ok: a.end.ok + b.end.ok },
    extra: a.extra + b.extra,
    found: a.found + b.found,
    merged: a.merged + b.merged,
    missed: a.missed + b.missed,
    place: {
      checked: a.place.checked + b.place.checked,
      ok: a.place.ok + b.place.ok,
    },
    start: {
      checked: a.start.checked + b.start.checked,
      ok: a.start.ok + b.start.ok,
    },
    truth: a.truth + b.truth,
  }));

/** In a copy (`LIFE_OWNER_DATA_DIR`, `LIFE_LLM` set): episodes then extract over each truth file's window (the files are passed in: the copy has no docs), its memory lines to memory-lines.jsonl. */
async function readDays(files: string[]) {
  // The candidate engine (`LIFE_LLM`, set by the bench for this child) waits on its own quota.
  await spendGuard(llmFor("main").engine);
  const windows = await Promise.all(files.map(readTruth));
  const done = await locked(async () => {
    const people = await readPeople();
    const read = { calls: 0, failed: 0 };
    for (const w of windows) {
      // The window's evidence: gather cuts its units to it.
      const days = await gather({ from: w.from, to: w.to }, people);
      // A store not read (one locked by another run) leaves the copy with facts but no units: a failed run, not a score.
      if (days.failed.length > 0) {
        throw new Error(`could not read ${days.failed.join(", ")}`);
      }
      await publishUnits(days);
      const m = await episodes(days);
      const e = await extract(days, {
        endStepsOnRecords,
        mattersSince: (at) => readMattersSince(at),
      });
      read.calls += m.calls + e.calls;
      read.failed += m.failed + e.failed;
    }
    const from = windows.reduce(
      (min, w) => (w.from < min ? w.from : min),
      windows[0]?.from ?? "0000-01-01"
    );
    const to = windows.reduce(
      (max, w) => (w.to > max ? w.to : max),
      windows[0]?.to ?? "9999-12-31"
    );
    const memoryLines = (await memoryLinesNow({ from, to })).filter((c) =>
      windows.some((w) => c.date >= w.from && c.date <= w.to)
    );
    await Bun.write(
      join(OWNER_DATA_DIR, "memory-lines.jsonl"),
      memoryLines
        .map((c) => JSON.stringify({ date: c.date, id: c.ref, text: c.text }))
        .join("\n")
    );
    // This worktree's log holds this run alone so far: its calls' cost (a router's report one), else their tokens.
    const calls = [
      ...modelCallsOf(
        (await logDays(LOG_DIR)).flatMap((n) =>
          logEvents<LogEvent>(n, "model.run")
        )
      ).values(),
    ];
    const costUsd = calls.reduce((n, c) => n + c.billedUsd, 0);
    const tokens = calls.reduce((t, c) => add(t, c.tokens), NONE);
    return {
      ...read,
      cost:
        costUsd > 0
          ? `$${costUsd.toFixed(2)}`
          : `${Math.round((tokens.input + tokens.output) / 1e3)}k tokens`,
      memoryLines: memoryLines.length,
      model: llmSpec(llmFor("deep")),
    };
  });
  if (!done) {
    throw new Error("a run holds this copy's lock");
  }
  process.stdout.write(`${JSON.stringify(done)}\n`);
}

/** One process in the bench's worktree, on one copy, with his engine or one model; its last stdout line is JSON. */
async function run(
  code: string,
  data: string,
  llm: string | undefined,
  args: string[]
) {
  const r = await exec(["bun", ...args], {
    cwd: code,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k !== "LIFE_LLM")
      ),
      LIFE_OWNER_DATA_DIR: data,
      ...(llm !== undefined && llm !== "" ? { LIFE_LLM: llm } : {}),
      // Its worktree's own state, whatever this process was given.
      LIFE_STATE_DIR: join(code, "derived"),
    },
    timeout: 3 * HOUR,
  });
  if (r.code !== 0) {
    const why = ERROR_LINE.exec(r.stderr)?.[0] ?? r.stderr.trim().slice(-300);
    throw new Error(`${why} (${args[0]} ${args[1]} exited ${r.code})`);
  }
  const parsed: unknown = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
  return parsed;
}

/** The main checkout (this repo's first worktree): its .env. */
const mainCheckout = (repo: string) =>
  dirname(
    gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  );

/**
 * This code at HEAD in `dir`, a throwaway worktree, with its own dependencies (a link to the main checkout's would load
 * the main checkout's code: the workspace packages link back into it), installed without scripts (`prepare` writes the
 * git config every worktree shares, which parallel checkouts would race on), the main checkout's .env, and `state` from
 * this process's state dir (`LIFE_STATE_DIR`: production's when run from the main checkout) in its own derived/.
 */
export async function checkout(
  dir: string,
  state: string[],
  repo = LIFE_CODE_DIR
) {
  gitOut(repo, ["worktree", "add", "--detach", dir, "HEAD"]);
  await execOk(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: dir,
  });
  await symlink(join(mainCheckout(repo), ".env"), join(dir, ".env"));
  await linkState(join(dir, "derived"), state);
}

/**
 * A state dir at `to` that is this process's (`LIFE_STATE_DIR`) for the entries named, by links, and its own for the
 * rest: what a child run there logs or writes as state never lands in this process's.
 */
export async function linkState(to: string, state: string[]) {
  await mkdir(to, { recursive: true });
  for (const p of state) {
    await symlink(join(LIFE_STATE_DIR, p), join(to, p));
  }
}

async function bench(models: string[], runs: number, judge?: string) {
  await withScratchDir("life-bench-", async (tmp) => {
    const base = join(tmp, "base");
    const worktrees: string[] = [];
    try {
      await mkdir(join(base, "memory"), { recursive: true });
      for (const p of SEED) {
        await cp(join(OWNER_DATA_DIR, p), join(base, p), { recursive: true });
      }
      const files = await truthFiles();
      const windows = await Promise.all(files.map(readTruth));
      // The runs read the voice store linked from this process's state: a worktree's own is stale unless copied.
      const last =
        windows
          .map((w) => w.to)
          .toSorted()
          .at(-1) ?? "";
      if ((newestTurn() ?? "") < last) {
        throw new Error(
          `the voice store in ${LIFE_STATE_DIR}/watch ends before ${last}: copy the live one there`
        );
      }
      const days = windows.map((w) =>
        w.from === w.to ? w.from : `${w.from}–${w.to}`
      );
      const answered = answeredFactChecks()
        .filter((f) => windows.some((w) => f.date >= w.from && f.date <= w.to))
        .map((f) => ({ date: f.date, fact: f.fact, id: f.id, true: f.true }));
      const answersFile = join(tmp, "answers.json");
      // eval.ts takes one window: the first day to the last, holding only the truth days' fact checks.
      await Bun.write(
        answersFile,
        JSON.stringify({
          facts: answered,
          from: windows.map((w) => w.from).toSorted()[0],
          to: windows
            .map((w) => w.to)
            .toSorted()
            .at(-1),
        })
      );
      const facts = (
        await Promise.all(
          files.map(
            async (f) =>
              z
                .object({ facts: z.array(z.unknown()) })
                .parse(await Bun.file(f).json()).facts.length
          )
        )
      ).reduce((a, b) => a + b, 0);
      const plan = [BASELINE, ...models.filter((m) => m !== BASELINE)].flatMap(
        (m) =>
          Array.from(
            { length: m === BASELINE ? Math.max(2, runs) : runs },
            (_, k) => ({
              label: `${m.replaceAll("/", "-")}${k + 1}`,
              llm: m === BASELINE ? undefined : (MODELS[m] ?? m),
              model: m,
            })
          )
      );
      const rows = await Promise.all(
        plan.map(async (p) => {
          const code = join(tmp, p.label, "code");
          const data = join(tmp, p.label, "data");
          worktrees.push(code);
          const started = performance.now();
          try {
            await checkout(code, ["watch", "settings.json"]);
            cpSync(base, data, { recursive: true });
            const read = ReadDaysResultSchema.parse(
              await run(code, data, p.llm, [
                "scripts/bench/bench.ts",
                "--read-days",
                ...files,
              ])
            );
            const minutes = Math.round((performance.now() - started) / MIN);
            const memoryLines = join(data, "memory-lines.jsonl");
            const graded = async (file: string): Promise<Counts> =>
              CountsSchema.parse(
                await run(code, data, judge, [
                  "scripts/evals/fact-eval.ts",
                  file,
                  memoryLines,
                  "--json",
                ])
              );
            // One after the other: an eval's run folder is named by the millisecond it starts.
            const held: Counts[] = [];
            for (const f of files) {
              held.push(await graded(f));
            }
            const stated = await graded(answersFile);
            const timeline = await Promise.all(
              files.map(async (f): Promise<TimelineCounts> =>
                TimelineCountsSchema.parse(
                  await run(code, data, undefined, [
                    "scripts/evals/timeline.ts",
                    f,
                    "--json",
                  ])
                )
              )
            );
            return {
              ...p,
              calls: read.calls,
              cost: read.cost,
              failed: read.failed,
              held: sumCounts(held),
              llm: read.model,
              memoryLines: read.memoryLines,
              minutes,
              stated,
              timeline: sumTimelines(timeline),
            };
          } catch (error) {
            return {
              ...p,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        })
      );
      process.stdout.write(
        `${factTable(rows, { answered: answered.length, days, facts })}\n`
      );
    } finally {
      for (const dir of worktrees) {
        git(LIFE_CODE_DIR, ["worktree", "remove", "--force", dir]);
      }
    }
  });
}

type Row = {
  label: string;
  llm?: string;
  model: string;
  error?: string;
} & Partial<{
  calls: number;
  memoryLines: number;
  cost: string;
  failed: number;
  held: Counts;
  minutes: number;
  stated: Counts;
  timeline: TimelineCounts;
}>;

/** One line per run; a held count within the baseline's own spread (or 3) of its mean is a tie. */
export function factTable(
  rows: Row[],
  about: { days: string[]; facts: number; answered: number }
) {
  const base = rows.flatMap((r) =>
    r.model === BASELINE && r.held ? [r.held.held] : []
  );
  const mean = base.reduce((a, b) => a + b, 0) / base.length;
  const band = Math.max(3, Math.max(...base) - Math.min(...base));
  const versus = (r: Row, held: number) => {
    if (r.model === BASELINE) {
      return "baseline";
    }
    if (base.length === 0) {
      return "no baseline";
    }
    const d = held - mean;
    return Math.abs(d) <= band ? "tie" : `${d > 0 ? "+" : ""}${d.toFixed(1)}`;
  };
  const line = (r: Row) => {
    if (!(r.held && r.stated && r.timeline)) {
      return `| ${r.label} | ${r.llm ?? "his engine"} | failed: ${r.error?.replaceAll("|", "/").slice(0, 200)} |||||||||`;
    }
    const t = r.timeline;
    return `| ${r.label} | ${r.llm ?? "his engine"} | ${r.held.held}/${r.held.trues} | ${wrong(r.held)} | ${r.held.both} | ${versus(r, r.held.held)} | ${t.found}/${t.truth}, ${t.merged} merged, ${t.extra} extra, ${t.duplicates} dup, start ${t.start.ok}/${t.start.checked}, end ${t.end.ok}/${t.end.checked}, place ${t.place.ok}/${t.place.checked} | ${r.stated.held}/${r.stated.trues}, ${wrong(r.stated)} wrong, ${r.stated.both} kept both | ${r.memoryLines} | ${r.calls}${r.failed !== undefined && r.failed !== 0 ? ` (${r.failed} failed)` : ""} | ${r.minutes} min | ${r.cost} |`;
  };
  return [
    `# Bench ${about.days.join(", ")} (${clock().toISOString().slice(0, 16)}Z, code ${git(LIFE_CODE_DIR, ["rev-parse", "--short", "HEAD"]).stdout.toString().trim()})`,
    "",
    `Each run: episodes then extract over each truth day on an empty copy (today's truth/), one model; judge ${rows.find((r) => r.held)?.held?.judge ?? "his engine's judge tier"}. Facts: the ${about.facts} hand-checked facts of the truth set; answered: his ${about.answered} answered fact checks of those days. Each fact is judged as of its day (an answered fact check's), against the memory lines said by then. Wrong = a false one stated or a true one contradicted; kept both = stated and contradicted, a contradiction stored. Timeline: the episodes against the hand-checked ones, by code (scripts/evals/timeline.ts): found one to one, merged into another, extra, duplicates; start and end within 15 min, place within 150 m.`,
    "",
    `| run | model | true facts held | wrong (of ${about.facts}) | kept both | vs baseline | timeline | answered fact checks | memory lines | calls | time | cost |`,
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(line),
  ].join("\n");
}

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      judge: { type: "string" },
      // One model per value: a host list has commas of its own.
      models: { multiple: true, type: "string" },
      "read-days": { type: "boolean" },
      runs: { type: "string" },
    },
  });
  if (values["read-days"] === true) {
    await readDays(positionals);
  } else {
    await spendGuard();
    await bench(
      values.models ?? Object.keys(MODELS),
      Number(values.runs ?? 1),
      values.judge
    );
  }
}
