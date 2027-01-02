import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { removeAllBut } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceName } from "../../core/source-name";
import { thrownErrorOf } from "../../core/thrown-error";
import type {
  CallReads,
  Llm,
  ReadCounts,
  Tier,
} from "../../models/contract/model-call";
import {
  askOnce,
  callsAtOnceOf,
  hasQuota,
  llmFor,
  llmSpec,
  quota,
  stamp,
} from "../../models/llm";
import { hasMayKeep, MAY_KEEP } from "../../models/prompt-parts";
import { isModelPaused, rethrowModelPause } from "../../models/runtime-auth";
import { readMayKeep } from "../identity/read-truth";
import { OUT } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { runId } from "./run-ids";

// What every memory step shares: the run (its id, folder, counters, failures and end), the batches of model calls.

/**
 * A run of any kind, logged in derived/log as started now with `fields`: its id is its start instant (`runId`). `error`
 * logs a failure of the run (`what.step` names a sub-step: memory.nightly.actions); `end` logs its end with its duration
 * and returns what it logged (`step` aside). No model: the processing runs use it as is, the steps through `begin`.
 */
export function recordRun(step: string, fields: Record<string, unknown>) {
  const now = clock();
  const run = runId(now);
  const started = performance.now();
  log("run.start", { ...fields, run, step });
  const ms = () => Math.round(performance.now() - started);
  return {
    end<C extends Record<string, unknown>>(result: C) {
      const summary = { ...result, ms: ms(), run };
      log("run.end", { ...summary, step });
      return summary;
    },
    /** A failure as `errorOf` keeps it: a model's by its type, Life's own by its first line. */
    error(error: unknown, what: Record<string, unknown> = {}) {
      log("run.error", { ...errorOf(error), run, step, ...what });
    },
    ms,
    now,
    run,
    step,
  };
}

export type RunRecorder = ReturnType<typeof recordRun>;

/**
 * A run whose share of his engine's quota is measured (the processing runs, the eval), when the engine has one
 * (`hasQuota`): the quota read as it starts and as it ends, logged on its `run.start` and `run.end` (what it spent is
 * derived from them: `useOf`, run-log.ts). Its tokens are counted either way, from its calls.
 */
export async function metered(
  step: string,
  fields: Record<string, unknown>,
  engine?: Engine
) {
  const read = async () =>
    hasQuota(engine) ? { quota: (await quota(engine)) ?? null } : {};
  const rec = recordRun(step, { ...fields, ...(await read()) });
  return {
    ...rec,
    end: async <C extends Record<string, unknown>>(result: C) =>
      rec.end({ ...result, ...(await read()) }),
  };
}

export type Metered = Awaited<ReturnType<typeof metered>>;

/** `work` as `rec`'s whole run: ended ok with what it returns, or failed with its error (thrown on). */
export async function ended<T extends Record<string, unknown>>(
  rec: Metered,
  work: () => Promise<T>
) {
  try {
    const result = await work();
    await rec.end({ ...result, outcome: "ok" });
    return result;
  } catch (error) {
    await rec.end(
      isModelPaused(error)
        ? { offline: true }
        : { ...errorOf(error), outcome: "failed" }
    );
    throw error;
  }
}

/**
 * A processing run's processing steps (the nightly's, a backfill week's): `at` is the one running. `step` runs a step, which fails the processing run if
 * it failed anything; `failed` logs the processing run's failure at the processing step running and returns its end's fields.
 */
export function trackProcessingSteps(
  rec: Pick<RunRecorder, "error" | "run" | "step">
) {
  let at = "";
  const p = {
    /** The processing step running; each one entered is logged (`run.entered`), so the run's record holds them in order. */
    get at() {
      return at;
    },
    set at(entered: string) {
      at = entered;
      log("run.entered", { entered, run: rec.run, step: rec.step });
    },
    failed(e: unknown) {
      rec.error(e, { failedAt: p.at });
      process.stderr.write(
        `${rec.step} failed at ${p.at}: ${thrownErrorOf(e).message}\n`
      );
      return { ...errorOf(e), failedAt: p.at, outcome: "failed" as const };
    },
    async step<T extends { failed: number }>(
      name: string,
      work: () => Promise<T>
    ) {
      p.at = name;
      const summary = await work();
      if (summary.failed > 0) {
        throw new Error(`${summary.failed} failed`);
      }
      return summary;
    },
  };
  return p;
}

/** How the calls of the steps running inside `withCallsAlone` are made: each through it, one at a time. */
const callsAlone = new AsyncLocalStorage<
  <T>(call: () => Promise<T>) => Promise<T>
>();

/** Runs `run` with every step's model call made through `around` and never two at once: the day pass lets memory's lock go around each. */
export const withCallsAlone = <T>(
  around: <R>(call: () => Promise<R>) => Promise<R>,
  run: () => Promise<T>
) => callsAlone.run(around, run);

/**
 * A run of one memory step (`episodes`, `extract`, `pages`), recorded with its model: its id, today's date, its
 * folder `LIFE_STATE_DIR/memory/runs/<step>-<run>` and the counters every step reports (`stats`).
 * `tier`: the step's tier, or the model itself (`mainSessionLlm`). `ask` is one model call, counted; `attempt` runs a piece of work whose failure costs only that piece (counted and
 * logged, not thrown: the next run retries it); `error` logs a failure that costs nothing; `end` logs the run as ended
 * and returns the step's summary. `ephemeral`: its calls leave nothing on disk and are asked once (`askOnce`), so it
 * has no folder. `isTierPinned`: `tier` holds past `memoryTier` (`llmFor`).
 */
export async function begin(
  step: string,
  tier: Tier | Llm,
  fields: Record<string, unknown>,
  engine?: Engine,
  {
    ephemeral = false,
    isTierPinned = false,
  }: { ephemeral?: boolean; isTierPinned?: boolean } = {}
) {
  const llm =
    typeof tier === "string" ? llmFor(tier, engine, { isTierPinned }) : tier;
  const model = llmSpec(llm);
  const rec = recordRun(`memory.${step}`, { ...fields, model });
  const { now, run } = rec;
  const dir = join(OUT, "runs", `${step}-${run}`);
  if (!ephemeral) {
    await mkdir(dir, { recursive: true });
  }
  const stats = { calls: 0, failed: 0 };
  // What the owner says Life may keep (truth/me.md): every call of a prompt that has the sentence gets it in its context.
  const mayKeep = readMayKeep();
  const keeps = (prompt: string) => mayKeep !== undefined && hasMayKeep(prompt);
  return {
    async ask(
      opts: Omit<Parameters<typeof askOnce>[0], "ephemeral" | "llm" | "run">
    ) {
      const given = keeps(opts.prompt) && {
        callParts: [...(opts.callParts ?? []), MAY_KEEP],
        context: {
          ...(typeof opts.context === "object" && opts.context !== null
            ? opts.context
            : {}),
          mayKeep,
        },
      };
      const call = () => askOnce({ ...opts, ...given, ephemeral, llm, run });
      const around = callsAlone.getStore();
      const json = await (around ? around(call) : call());
      stats.calls += 1;
      return json;
    },
    async attempt<T>(
      work: () => Promise<T>,
      what: Record<string, unknown> = {}
    ): Promise<T | undefined> {
      try {
        return await work();
      } catch (error) {
        rethrowModelPause(error);
        stats.failed += 1;
        rec.error(error, what);
      }
      return undefined;
    },
    dir,
    end: <C extends Record<string, unknown>>(counts: C) =>
      rec.end({ ...stats, model, ...counts }),
    error: (error: unknown, what?: Record<string, unknown>) =>
      rec.error(error, what),
    /** Whether a call of `prompt` is given his words on what Life may keep (and shown its sentence). */
    keeps,
    llm,
    /** A call's `madeBy` for `prompt` with its `callParts`: its name also says whether his words on what Life may keep were given. */
    madeBy: (prompt: string, callParts: readonly string[] = []) =>
      stamp(
        llm,
        prompt,
        run,
        keeps(prompt) ? [...callParts, MAY_KEEP] : callParts
      ),
    now,
    run,
    stats,
    today: localDate(now.toISOString()),
  };
}

/**
 * What a call was asked, as one short digest: a result kept with it is still good while the prompt and the input are
 * the same. `prompt` is its name where a change of wording is a new version, or its text where wording moves freely.
 */
export const inputsOf = (prompt: string, input: unknown) =>
  digest("sha256", `${prompt}\n${JSON.stringify(input)}`, 16);

const CallReadsBrand = z.custom<CallReads>(
  (value) => typeof value === "object" && value !== null
);

/**
 * What a call is shown, as its `reads`: the distinct units per source. Each unit by its real id (a unit's `id`, an
 * observation's `unit`, a message's `dayUnitId`, a turn's `voiceUnitId`); Life's own lines are `memory`.
 */
export function readsOf(
  list: readonly { source: SourceName; unit: string }[]
): CallReads {
  const units = new Map<SourceName, Set<string>>();
  for (const { source, unit } of list) {
    units.set(source, (units.get(source) ?? new Set()).add(unit));
  }
  const counts: ReadCounts = {};
  for (const [source, set] of units) {
    counts[source] = set.size;
  }
  return CallReadsBrand.parse(counts);
}

/** Whether a rebuilt-whole file is due: none yet, or `after` ms old with new inputs behind it (a rate cap beside the rule). */
export const isDue = (
  last: { built: string; inputs: string } | null | undefined,
  inputs: string,
  now: Date,
  after: number
) =>
  !last ||
  (last.inputs !== inputs && now.getTime() - Date.parse(last.built) >= after);

/** One step's derived-record writes: keep the count of successful writes and, for a pruned folder, count stale files. */
export function derivedRecordWriter() {
  let written = 0;
  return {
    async prune(folder: string, keep: ReadonlySet<string>) {
      return { gone: await removeAllBut(folder, keep), written };
    },
    async write(path: string, value: unknown) {
      await Bun.write(path, `${JSON.stringify(value, null, 1)}\n`);
      written += 1;
    },
    get written() {
      return written;
    },
  };
}

/** A run in progress, as the step functions receive it. */
export type Step = Awaited<ReturnType<typeof begin>>;

/**
 * A model's reply list checked: each entry valid by `schema` and about one thing it was asked about (`asked`, by
 * `keyOf`), once; anything else is counted invalid, never trusted.
 */
export function checkedEntries<T>(
  list: unknown[],
  schema: z.ZodType<T>,
  keyOf: (entry: T) => string,
  asked: (key: string) => boolean
) {
  const entries = new Map<string, T>();
  let invalid = 0;
  for (const raw of list) {
    const r = schema.safeParse(raw);
    if (r.success && asked(keyOf(r.data)) && !entries.has(keyOf(r.data))) {
      entries.set(keyOf(r.data), r.data);
    } else {
      invalid += 1;
    }
  }
  return { entries: [...entries.values()], invalid };
}

/** The entries of a reply's `lines` (or its list under `key`) that `schema` accepts, in order; a reply of no known shape has none. */
export function replyLines<T>(
  reply: unknown,
  schema: z.ZodType<T>,
  key = "lines"
) {
  const parsed = z.record(z.string(), z.unknown()).safeParse(reply);
  const list = parsed.success ? parsed.data[key] : undefined;
  return (Array.isArray(list) ? list : []).flatMap((raw) => {
    const r = schema.safeParse(raw);
    return r.success ? [r.data] : [];
  });
}

/** `list` in pieces of at most `n`. */
export const chunks = <T>(list: T[], n: number) =>
  Array.from({ length: Math.ceil(list.length / n) }, (_, i) =>
    list.slice(i * n, (i + 1) * n)
  );

/**
 * Runs `one` over every batch, as many at once as the step's engine takes (`callsAtOnceOf`), the next starting as one
 * ends, each with its own folder `dir/batch-NNN` for its input and reply. A throw starts no new batch.
 */
export async function inBatches<T>(
  batches: T[],
  step: Pick<Step, "dir" | "llm">,
  one: (batch: T, bdir: string) => Promise<void>,
  concurrency = callsAlone.getStore() ? 1 : callsAtOnceOf(step.llm)
) {
  let next = 0;
  let failed = false;
  const work = async () => {
    while (!failed && next < batches.length) {
      const i = next;
      next += 1;
      const batch = batches[i];
      if (batch === undefined) {
        continue;
      }
      const bdir = join(step.dir, `batch-${String(i).padStart(3, "0")}`);
      try {
        await mkdir(bdir, { recursive: true });
        await one(batch, bdir);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  // Every started batch ends before the step does, so no call outlives a refused one (or its lock).
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, batches.length) }, work)
  );
  const refused = settled.find((e) => e.status === "rejected");
  if (refused) {
    throw refused.reason;
  }
}

export { meContext } from "./model-context";
