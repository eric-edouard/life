// Two versions of the matter observer's prompt on one private sample: what each misses and what noise each opens
// (plan 2026-12-22-quiet-attention, PR 2: v18 against v19). The sample stays outside the repo and is given by path. Its reads are cut at
// each item's arrival. Run it on a scratch owner folder (`LIFE_OWNER_DATA_DIR`, whose `truth/people.yaml` names the
// owner, and `LIFE_STATE_DIR`): `askOnce` refuses a composed prompt on his own data.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { logDays, logEvents } from "@life/server/src/core/log";
import { spendGuard } from "@life/server/src/host/health/spending";
import type { MatterBatchItem } from "@life/server/src/memory/matters/matter-candidates";
import { isOpenMatter } from "@life/server/src/memory/matters/matter-events";
import { relevantMattersOf } from "@life/server/src/memory/matters/matter-subject";
import type { FreshRead } from "@life/server/src/memory/matters/matter-support";
import {
  MATTER_OBSERVER_PROMPT,
  observeMatter,
} from "@life/server/src/memory/observer/matter-observer";
import type { ObserverReaders } from "@life/server/src/memory/observer/matter-observer-readers";
import type { ObserverReadResult } from "@life/server/src/memory/observer/matter-reread";
import { isReplyMatterKeyOf } from "@life/server/src/memory/replies/reply-matter";
import { readsOf } from "@life/server/src/memory/runs/run";
import type { Llm } from "@life/server/src/models/contract/model-call";
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { promptTextOf } from "@life/server/src/models/prompt-parts";
import type { MatterNow } from "@life/server/src/records/matter-event";
import { z } from "zod";

import { Engine } from "../../apps/server/src/core/engine";
import { parseScriptArgs } from "../shared/script-cli";

const AT_ONCE = 30;
const MOST_FOUND = 20;
/** As the live read (`readTurnsNear`). */
const TURNS_NEAR = 8;

const instant = z.iso.datetime({ offset: true });
const SampleItem = z.strictObject({
  /** When Life read it: nothing later is shown. */
  arrivedAt: instant,
  /** Kept apart while the prompt was tuned: reported on its own. */
  heldBack: z.boolean().default(false),
  id: z.string().min(1),
  instructions: z.string().default(""),
  items: z
    .array(z.custom<MatterBatchItem>((v) => typeof v === "object"))
    .min(1),
  /** Why it is worth following, or `noise`. */
  kind: z.enum([
    "asked",
    "instruction",
    "money",
    "legal",
    "health",
    "promise",
    "reply",
    "noise",
  ]),
  /** His matters as the log read at `arrivedAt`. */
  matters: z
    .array(z.custom<MatterNow>((v) => typeof v === "object"))
    .default([]),
  /** What a read could find: his lines and records, each with its own instant. */
  records: z
    .array(
      z.strictObject({
        at: instant,
        channel: z.string(),
        kind: z.enum(["line", "payment", "appointment"]).default("line"),
        ref: z.string().min(1),
        text: z.string(),
        unit: z.string().optional(),
      })
    )
    .default([]),
});
export type SampleItem = z.infer<typeof SampleItem>;
type SampleRecord = SampleItem["records"][number];

export const parseSample = (text: string) =>
  z.array(SampleItem).min(1).parse(JSON.parse(text));

/** `item` as it stood when it arrived: later records and lines gone. A matter changed since can't be cut, so it throws. */
export function cutAtArrival(item: SampleItem): SampleItem {
  const isKnown = (at: string) => Date.parse(at) <= Date.parse(item.arrivedAt);
  const late = item.matters.find((m) => !isKnown(m.lastEventAt));
  if (late) {
    throw new Error(
      `${item.id}: matter ${late.id} was changed after the item arrived; give it as the log read then`
    );
  }
  const items = item.items.filter((i) => isKnown(i.at));
  if (items.length === 0) {
    throw new Error(`${item.id}: no line had arrived by arrivedAt`);
  }
  return { ...item, items, records: item.records.filter((r) => isKnown(r.at)) };
}

const wordsOf = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

const readOf = (r: SampleRecord): FreshRead =>
  r.kind === "appointment"
    ? { record: "derived" }
    : {
        ...(r.kind === "payment" && { record: "raw" as const }),
        text: r.text,
      };

/** The observer's reads answered from the item's own records alone, never from this computer's memory. */
export function readersOf({ records }: SampleItem): ObserverReaders {
  const lineOf = (r: SampleRecord) =>
    `[${r.ref}] ${r.at} ${r.channel}: ${r.text}`;
  const answer = (
    request: ObserverReadResult["request"],
    found: readonly SampleRecord[]
  ): Promise<ObserverReadResult> =>
    Promise.resolve({
      fresh: Object.fromEntries(found.map((r) => [r.ref, readOf(r)])),
      payload: found.map(lineOf).join("\n") || "(nothing found)",
      request,
      status: "ok",
    });
  const ofKind = (kind: SampleRecord["kind"]) =>
    records.filter((r) => r.kind === kind);
  const matching = (list: readonly SampleRecord[], query: string) => {
    const asked = new Set(wordsOf(query));
    return list
      .map((r) => ({
        hits: wordsOf(r.text).filter((w) => asked.has(w)).length,
        r,
      }))
      .filter((x) => x.hits > 0)
      .toSorted((a, b) => b.hits - a.hits)
      .slice(0, MOST_FOUND)
      .map((x) => x.r);
  };
  return {
    appointments: () => answer({ kind: "appointments" }, ofKind("appointment")),
    openSteps: () => Promise.resolve(new Map()),
    payments: (req) =>
      answer(
        req,
        req.query === undefined
          ? ofKind("payment")
          : matching(ofKind("payment"), req.query)
      ),
    projects: () => Promise.resolve([]),
    search: (req) => answer(req, matching(records, req.query)),
    source: ({ ref }) => {
      const r = records.find((x) => x.ref === ref);
      return Promise.resolve(r && readOf(r));
    },
    turnsNear: (ref) => {
      const [recording] = ref.split(":");
      const turns = records
        .filter(
          (r) => r.channel === "voice" && r.ref.startsWith(`${recording}:`)
        )
        .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const i = turns.findIndex((r) => r.ref === ref);
      return Promise.resolve(
        i === -1
          ? []
          : turns
              .slice(Math.max(0, i - TURNS_NEAR), i + TURNS_NEAR + 1)
              .map((r) => ({
                at: r.at,
                ref: r.ref,
                // As Life stores a turn: without the clock and the speaker's name.
                text: r.text.replace(/^\d\d:\d\d [^:]{1,60}: /u, ""),
              }))
      );
    },
    unit: (req) =>
      answer(
        req,
        records.filter((r) => r.unit === req.unitId)
      ),
  };
}

const Tokens = z.object({
  input: z.number().default(0),
  output: z.number().default(0),
});

const Verdict = z.strictObject({
  arm: z.enum(["old", "new"]),
  /** What it was asked with (`digestOf`): a verdict of another prompt, engine or item is never reused. */
  digest: z.string(),
  error: z.string().optional(),
  /** Whether a matter still open at the end was opened by the item, or cites it. */
  isFollowed: z.boolean(),
  heldBack: z.boolean(),
  id: z.string(),
  kind: z.string(),
  matters: z.array(
    z.strictObject({ followedFor: z.string().nullable(), title: z.string() })
  ),
  /** Whether a new matter was opened. */
  opened: z.boolean(),
  rejected: z.number(),
  /** Why each refused part was refused: an attempt lost is not the same as nothing seen. */
  rejections: z.array(z.string()).default([]),
  /** The replies owed it left open: counted apart from `isFollowed` unless a reply was the point. */
  replies: z.array(z.string()).default([]),
  rounds: z.number(),
  tokens: Tokens,
});
export type Verdict = z.infer<typeof Verdict>;

/** What a verdict rests on: the prompt's text, the engine and its model, and the item. */
export const digestOf = (
  system: string,
  llm: { engine: string; model: string },
  item: SampleItem
) =>
  sha256Hex(JSON.stringify([system, llm.engine, llm.model, item])).slice(0, 16);

type AskPrompt = (
  payload: unknown,
  round: number,
  run: string
) => Promise<unknown>;

/** One item under one prompt. A reply counts only where a reply was owed: any other kind is judged on its other matters. */
export async function judge(
  sample: SampleItem,
  { arm, digest }: Pick<Verdict, "arm" | "digest">,
  ask: AskPrompt,
  tokensOf: (run: string) => Promise<Verdict["tokens"]>
): Promise<Verdict> {
  const item = cutAtArrival(sample);
  const run = `observer-compare-${crypto.randomUUID()}`;
  const now = new Date(item.arrivedAt);
  const head = {
    arm,
    digest,
    heldBack: item.heldBack,
    id: item.id,
    kind: item.kind,
  };
  try {
    const res = await observeMatter(
      {
        items: item.items,
        lookup: item.matters,
        matters: relevantMattersOf(item.items, item.matters, now),
      },
      {
        ask: (payload, round) => ask(payload, round, run),
        instructions: item.instructions,
        now,
        readers: readersOf(item),
      }
    );
    if (res.rejected.some((r) => r.kind === "parse")) {
      throw new Error("unreadable answer");
    }
    const had = new Set(item.matters.map((m) => m.id));
    const refs = new Set(item.items.map((i) => i.ref));
    const citing = new Set(
      res.events
        .filter((e) => "refs" in e && e.refs.some((r) => refs.has(r.ref)))
        .map((e) => e.matterId)
    );
    // Each matter as the answer leaves it: one closed by it, or only touched, is not followed.
    const left = [
      ...new Map(res.applied.map((m) => [m.id, m] as const)).values(),
    ].filter((m) => isOpenMatter(m) && (!had.has(m.id) || citing.has(m.id)));
    const isReply = (m: MatterNow) => isReplyMatterKeyOf(m.matterKey);
    const counted = left.filter((m) => isReply(m) === (item.kind === "reply"));
    return {
      ...head,
      isFollowed: counted.length > 0,
      matters: counted.map((m) => ({
        followedFor: m.followedFor ?? null,
        title: m.title ?? m.goal,
      })),
      opened: counted.some((m) => !had.has(m.id)),
      rejected: res.rejected.length,
      rejections: res.rejected.map((r) => JSON.stringify(r).slice(0, 300)),
      replies: left.filter(isReply).map((m) => m.title ?? m.goal),
      rounds: res.rounds,
      tokens: await tokensOf(run),
    };
  } catch (error) {
    return {
      ...head,
      error: error instanceof Error ? error.message : String(error),
      isFollowed: false,
      matters: [],
      opened: false,
      rejected: 0,
      rejections: [],
      replies: [],
      rounds: 0,
      tokens: await tokensOf(run),
    };
  }
}

/** Misses and noise per prompt, the held-back part apart. An item whose call failed is neither: it is listed as failed. */
export const reportOf = (verdicts: readonly Verdict[]) =>
  (["old", "new"] as const).flatMap((arm) =>
    [false, true].flatMap((heldBack) => {
      const of = verdicts.filter(
        (v) => v.arm === arm && v.heldBack === heldBack
      );
      const judged = of.filter((v) => v.error === undefined);
      const real = judged.filter((v) => v.kind !== "noise");
      const noise = judged.filter((v) => v.kind === "noise");
      return of.length === 0
        ? []
        : [
            {
              arm,
              failed: of.filter((v) => v.error !== undefined).map((v) => v.id),
              heldBack,
              missed: real
                .filter((v) => !v.isFollowed)
                .map((v) => ({ id: v.id, kind: v.kind })),
              noise: noise.length,
              noiseOpened: noise.filter((v) => v.opened).map((v) => v.id),
              real: real.length,
              tokens: {
                input: of.reduce((n, v) => n + v.tokens.input, 0),
                output: of.reduce((n, v) => n + v.tokens.output, 0),
              },
            },
          ];
    })
  );

const loggedTokensOf = async (run: string): Promise<Verdict["tokens"]> => {
  const days = await logDays();
  const calls = days
    .flatMap((day) => logEvents(day, "model.run"))
    .filter((e) => e.run === run);
  const tokens = calls.map((e) => Tokens.parse(e.tokens ?? {}));
  return {
    input: tokens.reduce((n, t) => n + t.input, 0),
    output: tokens.reduce((n, t) => n + t.output, 0),
  };
};

/** Whether `file` would land in a checkout of Life, where a private verdict could be committed. */
export const isInCheckout = (file: string) => {
  let dir = realpathSync(dirname(resolve(file)));
  while (!existsSync(join(dir, "prompts", "versions.json"))) {
    if (dir === dirname(dir)) {
      return false;
    }
    dir = dirname(dir);
  }
  return true;
};

/** One ephemeral observer JSON call through Life's production `askOnce`, for offline eval comparisons. */
export const askObserverJson = (opts: {
  id: string;
  input: unknown;
  llm: Llm;
  run: string;
  system: string;
}): Promise<unknown> =>
  askOnce({
    dir: tmpdir(),
    ephemeral: true,
    input: opts.input,
    llm: opts.llm,
    prompt: MATTER_OBSERVER_PROMPT,
    reads: readsOf([{ source: "memory", unit: opts.id }]),
    run: opts.run,
    system: opts.system,
  });

/** The verdicts already in `file` asked with one of `digests`, so a stopped run goes on where it was; a failed one is asked again. */
export const doneIn = (
  file: string,
  digests: ReadonlySet<string>
): Verdict[] =>
  existsSync(file)
    ? readFileSync(file, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => Verdict.parse(JSON.parse(l)))
        .filter((v) => v.error === undefined && digests.has(v.digest))
    : [];

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      engine: { type: "string" },
      new: { type: "string" },
      old: { type: "string" },
      one: { type: "string" },
      out: { type: "string" },
    },
    usage:
      "Usage: bun scripts/evals/compare-observer-prompts.ts <sample.json> --old <prompt.md> [--new <prompt.md>] --out <verdicts.jsonl> [--one <item id>] [--engine <engine>]\nStart with --one: it runs one item under both prompts and prints the tokens it took.",
  });
  const [file] = positionals;
  const { old, one, out } = values;
  if (file === undefined || old === undefined || out === undefined) {
    throw new Error("give the sample, --old and --out (see --help)");
  }
  if (isInCheckout(out)) {
    throw new Error(
      "--out holds private verdicts: give a path outside the repo"
    );
  }
  const llm = llmFor(
    "main",
    values.engine === undefined ? undefined : Engine.parse(values.engine)
  );
  const systemOf = (path: string) => promptTextOf(readFileSync(path, "utf-8"));
  const systems = {
    new: systemOf(values.new ?? `prompts/${MATTER_OBSERVER_PROMPT}.md`),
    old: systemOf(old),
  };
  const sample = parseSample(readFileSync(file, "utf-8")).filter(
    (i) => one === undefined || i.id === one
  );
  if (sample.length === 0) {
    throw new Error(`no item ${one}`);
  }
  // Every item is cut before the first call: a bad sample spends nothing.
  for (const item of sample) {
    cutAtArrival(item);
  }
  const all = sample.flatMap((item) =>
    (["old", "new"] as const).map((arm) => ({
      arm,
      digest: digestOf(systems[arm], llm, item),
      item,
    }))
  );
  const verdicts = doneIn(out, new Set(all.map((j) => j.digest)));
  // Both arms share a digest when given the same text: the arm is checked too.
  const jobs = all.filter(
    (j) => !verdicts.some((v) => v.digest === j.digest && v.arm === j.arm)
  );
  let next = 0;
  const work = async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      if (!job) {
        return;
      }
      await spendGuard(llm.engine);
      const verdict = await judge(
        job.item,
        job,
        (input, _round, run) =>
          askOnce({
            // Never written to: nothing private is left beside the verdicts.
            dir: tmpdir(),
            ephemeral: true,
            input,
            llm,
            prompt: MATTER_OBSERVER_PROMPT,
            reads: readsOf([{ source: "memory", unit: job.item.id }]),
            run,
            system: systems[job.arm],
          }),
        loggedTokensOf
      );
      verdicts.push(verdict);
      appendFileSync(out, `${JSON.stringify(verdict)}\n`, { mode: 0o600 });
      process.stderr.write(`${verdicts.length} of ${all.length} judged\n`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  process.stdout.write(
    `${JSON.stringify(
      {
        engine: `${llm.engine}/${llm.model}`,
        prompts: reportOf(verdicts),
        // Titles and errors may hold his words: they stay in the file.
        ...(one === undefined
          ? {}
          : {
              verdicts: verdicts.map((v) => ({
                arm: v.arm,
                followedFor: v.matters.map((m) => m.followedFor),
                isFailed: v.error !== undefined,
                isFollowed: v.isFollowed,
                tokens: v.tokens,
              })),
            }),
      },
      null,
      2
    )}\n`
  );
  // An item left unjudged proves nothing: never read as a pass.
  process.exitCode = verdicts.some((v) => v.error !== undefined) ? 1 : 0;
}
