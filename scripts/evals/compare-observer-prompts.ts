// Two versions of the matter observer's prompt on one private sample: what each misses and what noise each opens
// (plan 2026-12-22-quiet-attention, PR 2). The sample stays outside the repo and is given by path. Its reads are cut at
// each item's arrival. Run it on a scratch owner folder (`LIFE_OWNER_DATA_DIR`, whose `truth/people.yaml` names the
// owner, and `LIFE_STATE_DIR`): `askOnce` refuses a composed prompt on his own data.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { logDays, logEvents } from "@life/server/src/core/log";
import { spendGuard } from "@life/server/src/host/health/spending";
import type { MatterBatchItem } from "@life/server/src/memory/matters/matter-candidates";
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
import { askOnce, llmFor } from "@life/server/src/models/llm";
import { promptTextOf } from "@life/server/src/models/prompt-parts";
import type { MatterNow } from "@life/server/src/records/matter-event";
import { z } from "zod";

import { Engine } from "../../apps/server/src/core/engine";
import { parseScriptArgs } from "../shared/script-cli";

const AT_ONCE = 4;
const MOST_FOUND = 20;
const CALL_TIMEOUT_MS = 120_000;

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
        req.query ? matching(ofKind("payment"), req.query) : ofKind("payment")
      ),
    projects: () => Promise.resolve([]),
    search: (req) => answer(req, matching(records, req.query)),
    source: ({ ref }) => {
      const r = records.find((x) => x.ref === ref);
      return Promise.resolve(r && readOf(r));
    },
    unit: (req) =>
      answer(
        req,
        records.filter((r) => r.unit === req.unitId)
      ),
  };
}

const Verdict = z.strictObject({
  arm: z.enum(["old", "new"]),
  error: z.string().optional(),
  /** Whether the item was followed: a matter opened, or one of his moved by it. */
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
  rounds: z.number(),
  tokens: z.strictObject({ input: z.number(), output: z.number() }),
});
export type Verdict = z.infer<typeof Verdict>;

type AskPrompt = (
  payload: unknown,
  round: number,
  run: string
) => Promise<unknown>;

/** One item under one prompt. A reply counts only where a reply was owed: any other kind is judged on its other matters. */
export async function judge(
  sample: SampleItem,
  arm: Verdict["arm"],
  ask: AskPrompt,
  tokensOf: (run: string) => Promise<Verdict["tokens"]>
): Promise<Verdict> {
  const item = cutAtArrival(sample);
  const run = `observer-compare-${crypto.randomUUID()}`;
  const now = new Date(item.arrivedAt);
  const head = { arm, heldBack: item.heldBack, id: item.id, kind: item.kind };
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
    const counted = res.applied.filter(
      (m) => isReplyMatterKeyOf(m.matterKey) === (item.kind === "reply")
    );
    return {
      ...head,
      isFollowed: counted.length > 0,
      matters: counted.map((m) => ({
        followedFor: m.followedFor ?? null,
        title: m.title ?? m.goal,
      })),
      opened: counted.some((m) => !had.has(m.id)),
      rejected: res.rejected.length,
      rounds: res.rounds,
      tokens: await tokensOf(run),
    };
  } catch (error) {
    return {
      ...head,
      error: (error as Error).message,
      isFollowed: false,
      matters: [],
      opened: false,
      rejected: 0,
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
  const sum = (key: "input" | "output") =>
    calls.reduce(
      (n, e) =>
        n + ((e.tokens as Partial<Verdict["tokens"]> | undefined)?.[key] ?? 0),
      0
    );
  return { input: sum("input"), output: sum("output") };
};

/** The verdicts already in `file`, so a stopped run goes on where it was; a failed one is asked again. */
export const doneIn = (file: string): Verdict[] =>
  existsSync(file)
    ? readFileSync(file, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => Verdict.parse(JSON.parse(l)))
        .filter((v) => v.error === undefined)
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
  if (!(file && values.old && values.out)) {
    throw new Error("give the sample, --old and --out (see --help)");
  }
  const { out } = values;
  const llm = llmFor(
    "main",
    values.engine ? Engine.parse(values.engine) : undefined
  );
  const systemOf = (path: string) => promptTextOf(readFileSync(path, "utf-8"));
  const systems = {
    new: systemOf(values.new ?? `prompts/${MATTER_OBSERVER_PROMPT}.md`),
    old: systemOf(values.old),
  };
  const sample = parseSample(readFileSync(file, "utf-8")).filter(
    (i) => values.one === undefined || i.id === values.one
  );
  if (sample.length === 0) {
    throw new Error(`no item ${values.one}`);
  }
  // Every item is cut before the first call: a bad sample spends nothing.
  for (const item of sample) {
    cutAtArrival(item);
  }
  const done = doneIn(out);
  const jobs = sample.flatMap((item) =>
    (["old", "new"] as const)
      .filter((arm) => !done.some((v) => v.id === item.id && v.arm === arm))
      .map((arm) => ({ arm, item }))
  );
  const verdicts = done.filter((v) => sample.some((i) => i.id === v.id));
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
        job.arm,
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
            timeoutMs: CALL_TIMEOUT_MS,
          }),
        loggedTokensOf
      );
      verdicts.push(verdict);
      appendFileSync(out, `${JSON.stringify(verdict)}\n`, { mode: 0o600 });
      console.error(`${verdicts.length} of ${sample.length * 2} judged`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  console.log(
    JSON.stringify(
      {
        engine: `${llm.engine}/${llm.model}`,
        prompts: reportOf(verdicts),
        ...(values.one && { verdicts }),
      },
      null,
      2
    )
  );
  // An item left unjudged proves nothing: never read as a pass.
  process.exitCode = verdicts.some((v) => v.error !== undefined) ? 1 : 0;
}
