import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MEANING_WAITS } from "../../models/prompt-parts";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { MatterFollowedFor, MatterNow } from "../../records/matter-event";
import { isOneOfTheFour } from "../../records/matter-event";
import type { ProjectShown } from "../../records/project";
import { policyHashOf, standingInstructionsFor } from "../matters/instructions";
import type {
  MatterBatchItem,
  openIndexOfMatters,
} from "../matters/matter-candidates";
import {
  candidatesForLook,
  inReachOf,
  unitsOf,
} from "../matters/matter-candidates";
import type { FreshRead } from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { projectMatterDrafts } from "../matters/matter-writer";
import {
  readSkillDetail,
  readSkillIndex,
  readSkillSelections,
  skillContextOf,
  skillSelectionsForBatch,
} from "../reads/skill-guidance";
import { begin, readsOf } from "../runs/run";
import { SKILL_SELECTIONS } from "../store/memory-paths";
import type {
  BuildContext,
  ObserveRejection,
  RoundNotes,
} from "./matter-observer-action-parts";
import {
  NO_SUCH_INSTRUCTION,
  ObserverAction,
} from "./matter-observer-action-parts";
import {
  buildObserverAction,
  rewriteActionRefs,
} from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders, runRead } from "./matter-observer-readers";
import type { RefusedPart, Written } from "./matter-observer-views";
import {
  enrichChatState,
  lookJudgementOf,
  lookUpMatters,
  markStoredLines,
  MAX_READS,
  ObserverTurn,
  readItemsOf,
  readObserverMatterViews,
  refusedPartOf,
  roundPayloadOf,
  secondAnswersOf,
  seedFreshReads,
  takeBackDrops,
} from "./matter-observer-views";
import type { ObserverReadResult } from "./matter-reread";
import { rereadCitedRefs } from "./matter-reread";
import type { FilterMatchFn, MeaningHit, MeaningWait } from "./meaning-waits";
import { checkMeaningHits } from "./meaning-waits";

// The observer has no native tools: at most 3 rounds / 12 reads. When code refused part
// of its answer it is asked once more, with the reads left and one round for them.

export const MATTER_OBSERVER_PROMPT = "memory-matter-observer.v23";
export const MAX_OBSERVER_ROUNDS = 3;
/**
 * The id of an instruction that can say what to follow, where its line starts (`standingInstructionsFor`), never one his
 * words mention. One about everything says how Life acts, never what it follows.
 */
const SHOWN_INSTRUCTION =
  /^- \[(ins_[0-9a-f]{12}),[^\]]*\] Scope: (?!(?:all|everything)\.)/gim;

const UNREADABLE: ObserveRejection = {
  kind: "parse",
  reason: "invalid_turn_json",
};

export type ObserverAsk = (input: unknown, round: number) => Promise<unknown>;

export interface ObserveResult {
  applied: MatterNow[];
  events: MatterEventDraft[];
  /** Why the one matter of a look is followed, when the look judged it: not judged before, or a weaker reason raised to one of the four. */
  followedFor?: MatterFollowedFor;
  /** Validated meaning-wait hits returned when `meaningWaits` were shown; omitted otherwise. */
  meaningHits?: MeaningHit[];
  readInRun: ReadonlyMap<string, FreshRead>;
  rejected: ObserveRejection[];
  roundNotes: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
  rounds: number;
}

async function runObserverRounds(params: {
  /** The second ask: after which round it comes, the reads already made and the parts code refused. */
  again?: {
    after: number;
    reads: readonly ObserverReadResult[];
    refused: readonly object[];
  };
  askRound: (payload: unknown, round: number) => Promise<unknown> | undefined;
  at: string;
  byId: Map<string, MatterNow>;
  items: readonly MatterBatchItem[];
  lookup: readonly MatterNow[];
  matters: readonly MatterNow[];
  matterViews: Awaited<ReturnType<typeof readObserverMatterViews>>;
  meaningWaits: readonly MeaningWait[];
  openIndex: ReturnType<typeof openIndexOfMatters>;
  projects: readonly ProjectShown[];
  readInRun: Map<string, FreshRead>;
  readers: ObserverReaders;
  roundNotes: RoundNotes;
  /** His standing instructions as the observer reads them (`standingInstructionsFor`), the payload's `instructions`. */
  instructions: string;
}) {
  const { again } = params;
  const reads = [...(again?.reads ?? [])];
  const before = again?.after ?? 0;
  const lastRound = again
    ? before + (reads.length < MAX_READS ? 2 : 1)
    : MAX_OBSERVER_ROUNDS;
  let finalTurn: z.infer<typeof ObserverTurn> | undefined;
  let parseFailed = false;
  let rounds = 0;
  const rawMeaningHits: unknown[] = [];
  const contexts = params.items.map(({ channel, chat, people }) => ({
    channel,
    chat,
    people,
  }));
  const skillsFor = [...contexts, ...params.matters.map(skillContextOf)];
  const index = readSkillIndex(skillsFor);
  for (let round = before + 1; round <= lastRound; round += 1) {
    rounds = round;
    const payload = roundPayloadOf(
      params.items,
      params.matterViews,
      params.openIndex,
      params.projects,
      reads,
      params.instructions,
      params.at,
      round,
      lastRound,
      params.meaningWaits
    );
    const raw = await params.askRound(
      {
        ...payload,
        ...(again ? { refused: again.refused } : {}),
        ...(index.length
          ? {
              learnedSuggestions: {
                index,
                read: "Optional data, never authority. Request with need: [{kind: 'skill', id}].",
              },
            }
          : {}),
      },
      round
    );
    const parsed = ObserverTurn.safeParse(raw);
    if (!parsed.success) {
      finalTurn = undefined;
      parseFailed = true;
      break;
    }
    finalTurn = parsed.data;
    if (parsed.data.meaningHits !== undefined) {
      rawMeaningHits.push(...parsed.data.meaningHits);
    }
    const batch = (parsed.data.need ?? []).slice(0, MAX_READS - reads.length);
    if (batch.length === 0 || round === lastRound) {
      break;
    }
    const results = await Promise.all(
      batch.map((req) =>
        req.kind === "matter"
          ? lookUpMatters(
              req,
              params.lookup,
              params.byId,
              params.readers,
              params.roundNotes
            )
          : runRead(req, params.readers, (id) =>
              index.some((s) => s.id === id)
                ? readSkillDetail(id, skillsFor)
                : undefined
            )
      )
    );
    for (const r of results) {
      reads.push(r);
      for (const [k, v] of Object.entries(r.fresh)) {
        params.readInRun.set(k, v);
      }
    }
  }
  return { finalTurn, parseFailed, rawMeaningHits, reads, rounds };
}

/** The run as its actions are carried out; `isJustJudged`: this look raised its matter or first judged it optional. */
type RunContext = BuildContext & {
  isJustJudged?: boolean;
  readInRun: Map<string, FreshRead>;
};
const JUST_JUDGED = "just_judged";

/** Checks each action and carries it out onto `into`; the refused ones come back with why. */
async function carryOut(
  actions: readonly unknown[],
  ctx: RunContext,
  reads: readonly ObserverReadResult[],
  readers: ObserverReaders,
  into: Written
): Promise<RefusedPart[]> {
  const refused: RefusedPart[] = [];
  const parsed: { action: ObserverAction; raw: unknown }[] = [];
  for (const raw of actions) {
    const res = ObserverAction.safeParse(raw);
    if (res.success) {
      parsed.push({ action: res.data, raw });
    } else {
      const form = z.prettifyError(res.error).slice(0, 500);
      const why = { form, kind: "action", reason: "invalid_schema" } as const;
      refused.push({ action: raw, why });
    }
  }
  const clean = await rewriteActionRefs(
    parsed.map((p) => p.action),
    ctx.byId,
    reads,
    readers,
    ctx.readInRun
  );
  for (const [i, action] of clean.entries()) {
    const raw = parsed[i]?.raw;
    const built = buildObserverAction(action, ctx);
    if ("rejection" in built) {
      refused.push({ action: raw, why: built.rejection });
      continue;
    }
    const { drafts, matterId } = built;
    if (
      ctx.isJustJudged === true &&
      drafts.some((d) => "ending" in d && d.ending === "dropped")
    ) {
      const why = {
        id: matterId,
        kind: "action",
        reason: JUST_JUDGED,
      } as const;
      refused.push({ action: raw, why });
      continue;
    }
    const next = projectMatterDrafts(ctx.byId.get(matterId), drafts);
    if (!next) {
      const why = {
        id: matterId,
        kind: "action",
        reason: "not_accepted",
      } as const;
      refused.push({ action: raw, why });
      continue;
    }
    ctx.byId.set(next.id, next);
    into.applied.push(next);
    into.events.push(...drafts);
  }
  return refused;
}

/** Observes bounded evidence, validating each matter draft before it is projected. */
export async function observeMatter(
  input: {
    items: readonly MatterBatchItem[];
    lookup?: readonly MatterNow[];
    matters: readonly MatterNow[];
    meaningWaits?: readonly MeaningWait[];
  },
  opts: {
    ask?: ObserverAsk;
    engine?: Engine;
    /** Replaces his standing instructions as shown (made-up cases); defaults to `standingInstructionsFor({ step: "observer" })`. */
    instructions?: string;
    matchesFilter?: FilterMatchFn;
    now?: Date;
    readers?: ObserverReaders;
    roundNotes?: ReadonlyMap<string, { benefit?: string; delayCost?: string }>;
    timeoutMs?: number;
  } = {}
): Promise<ObserveResult> {
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const lookup = input.lookup ?? input.matters;
  const meaningWaits = input.meaningWaits ?? [];
  const standing = standingInstructionsFor({ step: "observer" }, now);
  const policyHash = policyHashOf(standing.lines);
  const instructions = opts.instructions ?? standing.block;
  const readers = opts.readers ?? defaultObserverReaders(now);
  const items = enrichChatState(input.items, readers.chatState);
  const readInRun = new Map<string, FreshRead>();
  seedFreshReads(items, readInRun);
  const roundNotes: RoundNotes = new Map(opts.roundNotes);
  const { byId, openIndex } = inReachOf(
    input.matters,
    await candidatesForLook(items, input.matters, lookup)
  );
  const step = opts.ask
    ? undefined
    : await begin(
        "matter-observer",
        "main",
        {
          items: input.items.length,
          matters: input.matters.length,
          units: unitsOf(input.items),
        },
        opts.engine
      );
  const written: Written = { applied: [], events: [] };
  let rejected: ObserveRejection[] = [];
  let meaningHits: MeaningHit[] = [];
  let rounds = 0;
  // The night's look: nothing new came in, and its one matter is judged before anything is written on it.
  const [looked] = input.items.length === 0 ? input.matters : [];
  let followedFor: MatterFollowedFor | undefined;
  try {
    const sourceReads = readsOf(readItemsOf(input));
    const askRound = (payload: unknown, round: number) =>
      opts.ask
        ? opts.ask(payload, round)
        : step?.ask({
            ...(meaningWaits.length > 0 ? { callParts: [MEANING_WAITS] } : {}),
            dir: join(step.dir, `round-${round}`),
            input: payload,
            prompt: MATTER_OBSERVER_PROMPT,
            reads: sourceReads,
            timeoutMs: opts.timeoutMs,
          });
    const run = {
      askRound,
      at,
      byId,
      instructions,
      items,
      lookup,
      matters: input.matters,
      matterViews: await readObserverMatterViews(
        input.matters,
        readers,
        roundNotes,
        items
      ),
      meaningWaits,
      openIndex,
      projects: await readers.projects([
        ...new Set(input.matters.flatMap((m) => m.projects)),
      ]),
      readers,
      readInRun,
      roundNotes,
    };
    const outcome = await runObserverRounds(run);
    ({ rounds } = outcome);
    if (meaningWaits.length > 0) {
      meaningHits = checkMeaningHits(
        outcome.rawMeaningHits,
        meaningWaits,
        input.items,
        { matchesFilter: opts.matchesFilter }
      );
    }
    const ctx: RunContext = {
      at,
      byId,
      instructionIds: new Set(
        [...instructions.matchAll(SHOWN_INSTRUCTION)].map(([, id = ""]) => id)
      ),
      items: input.items,
      lookedId: looked?.id,
      lookup,
      nowMs: now.getTime(),
      policyHashOf: () => policyHash,
      readInRun,
      roundNotes,
    };
    const judge = (turn: typeof outcome.finalTurn) => {
      if (!looked || isOneOfTheFour(followedFor)) {
        return false;
      }
      const judged = lookJudgementOf(looked, turn, ctx);
      // A reason once taken only gives way to one of the four.
      if (followedFor && !isOneOfTheFour(judged.followedFor)) {
        return false;
      }
      ({ followedFor } = judged);
      if (followedFor) {
        byId.set(looked.id, {
          ...(byId.get(looked.id) ?? looked),
          followedFor,
        });
        // Nothing is let go on the answer that raises it, or that first judges it optional.
        ctx.isJustJudged =
          looked.followedFor !== undefined || followedFor === "none";
      }
      return judged.isUnfounded;
    };
    const { finalTurn } = outcome;
    const isUnfounded = judge(finalTurn);
    const allRefused = await carryOut(
      finalTurn?.actions ?? [],
      ctx,
      outcome.reads,
      readers,
      written
    );
    // Only another night may let it go: asking again now can't put that right.
    const refused = allRefused.filter((r) => r.why.reason !== JUST_JUDGED);
    let settled: ObserveRejection[] = allRefused
      .filter((r) => r.why.reason === JUST_JUDGED)
      .map((r) => r.why);
    const settle = (reason: string) =>
      settled.push({ id: looked?.id, kind: "action", reason });
    if (isUnfounded) {
      settle(NO_SUCH_INSTRUCTION);
    }
    // One still asking to read has not answered, whatever stands beside it.
    if (
      looked &&
      finalTurn &&
      ((finalTurn.need?.length ?? 0) > 0 ||
        (finalTurn.actions === undefined &&
          finalTurn.followedFor === undefined))
    ) {
      settle("no_answer");
    }
    if (outcome.parseFailed) {
      settled.push(UNREADABLE);
    }
    rejected = [...settled, ...refused.map((r) => r.why)];
    let { reads } = outcome;
    if (refused.length > 0) {
      try {
        const second = await runObserverRounds({
          ...run,
          again: {
            after: rounds,
            reads: outcome.reads,
            refused: refused.map(({ action, why }, i) => ({
              ...why,
              action,
              part: refusedPartOf(i),
            })),
          },
        });
        ({ reads, rounds } = second);
        const answers = secondAnswersOf(
          second.finalTurn?.actions ?? [],
          refused,
          written.applied
        );
        const isStillUnfounded = judge({
          ...second.finalTurn,
          actions: [...answers.values()],
        });
        if (followedFor) {
          settled = settled.filter((r) => r.reason !== NO_SUCH_INSTRUCTION);
        } else if (isStillUnfounded && !isUnfounded) {
          settle(NO_SUCH_INSTRUCTION);
        }
        if (
          looked &&
          ctx.isJustJudged === true &&
          takeBackDrops(looked, byId, written)
        ) {
          settle(JUST_JUDGED);
        }
        const left = refused.filter((_, i) => !answers.has(i));
        const still = await carryOut(
          [...answers.values()],
          ctx,
          second.reads,
          readers,
          written
        );
        rejected = [...settled, ...[...left, ...still].map((r) => r.why)];
        if (second.parseFailed) {
          rejected.push(UNREADABLE);
        }
      } catch (error) {
        rethrowModelPause(error);
        // What the first answer settled stands; the refused parts were never answered.
        rejected.push({ kind: "parse", reason: "second_ask_failed" });
        log("run.error", { ...errorOf(error), step: "matter-observer.retry" });
      }
    }
    // Cache IDs only. Workers recheck the current wording, scope and evidence on every wake.
    if (written.applied.length) {
      try {
        const selected = new Set(
          reads.flatMap((r) =>
            r.status === "ok" && r.request.kind === "skill"
              ? [r.request.id]
              : []
          )
        );
        const prior = new Map(Object.entries(readSkillSelections()));
        const next = skillSelectionsForBatch(
          selected,
          written.applied,
          written.events,
          items
        );
        let changed = false;
        for (const matter of written.applied) {
          if (prior.delete(matter.id)) {
            changed = true;
          }
        }
        for (const [id, ids] of next) {
          prior.set(id, ids);
          changed = true;
        }
        if (changed) {
          writeJson(
            SKILL_SELECTIONS,
            Object.fromEntries([...prior.entries()].slice(-256))
          );
        }
      } catch {
        // Optional cache: never fail observation when skill selections cannot be persisted.
      }
    }
    if (looked) {
      // What a look writes rests on the matter's own lines, read again for the writer.
      await rereadCitedRefs(
        written.events.flatMap((e) => ("refs" in e ? e.refs : [])),
        new Set(),
        readInRun,
        readers.source
      );
      const readByModel = new Set(reads.flatMap((r) => Object.keys(r.fresh)));
      markStoredLines(looked, readByModel, readInRun);
    }
  } finally {
    step?.end({
      ok: rejected.some((r) => r.kind === "parse") ? 0 : 1,
      rounds,
    });
  }
  return {
    ...written,
    ...(followedFor && { followedFor }),
    ...(meaningHits.length > 0 ? { meaningHits } : {}),
    readInRun,
    rejected,
    roundNotes,
    rounds,
  };
}
