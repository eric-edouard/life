import { join } from "node:path";

import { readJsonIfThere, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { callCharsOf } from "../../models/llm";
import { isModelPaused } from "../../models/runtime-auth";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import { readPeople } from "../people/read-people";
import { begin, readsOf } from "../runs/run";
import { clip } from "../units/units";
import type { OwnerInstruction } from "./instructions";
import {
  instructionsNow,
  isPreferenceScope,
  predecessorsOf,
  readInstructions,
  withInstructionLock,
} from "./instructions";

// His words apply at once to the work already open (plan step 4, 3 Dec 2026): an instruction telling Life to drop a
// topic ("close and don't ask me about X") closes every open matter it covers the moment it is recorded, each closure
// citing it (`closingRefs`), so his Undo (`reopenMatter`) rejects that closure for good. The model judges whether the
// words drop anything and which matters they cover, scope in words included (`matchesOfRule`, one call over every open
// matter); code closes them. Matters it does not name stay as they were. New arrivals meet his words in the observer.

/** What a rule does to matters, passed in by its caller (matters sit above the ledger): `matterOpsOf`. */
export interface RuleMatterOps {
  /** His dismiss control on matter `id`, citing rule `by`: the matter after, none when nothing was written. */
  dismiss: (id: string, by: string) => MatterNow | undefined;
  /** The open matters now. */
  readOpen: () => readonly MatterNow[];
}

export const RULE_MATCHES_PROMPT = "memory-rule-matches.v2";
const CALL_ID = /^m(\d+)$/;

/** The characters of a matter's primary quote a call is shown. */
const QUOTE_CHARS = 160;

/** What a call is shown of one matter: words, people and places it belongs, never its sources' ids. Pure. */
const shownOf = (m: MatterNow, i: number) => {
  const sources = sourcesOfMatter(m);
  const quote =
    sources.find((s) => s.ref === m.primary.ref)?.quote ?? sources[0]?.quote;
  return {
    goal: m.goal,
    id: `m${i + 1}`,
    title: titleOfMatter(m),
    ...(m.nextStep ? { next: m.nextStep.text } : {}),
    ...(typeof quote === "string" && quote !== ""
      ? { quote: clip(quote, QUOTE_CHARS) }
      : {}),
    ...(m.people.length ? { people: m.people } : {}),
    ...(m.projects.length ? { projects: m.projects } : {}),
    ...((m.areas?.length ?? 0) > 0 ? { areas: m.areas } : {}),
    steps: m.steps.length,
  };
};

/**
 * Every open matter in one call, never cut by a size: a matter a rule covers is never left out of its call. Past
 * `limit` the quotes and next steps go; past it still, it throws. Pure.
 */
export function oneCallOf(open: readonly MatterNow[], limit: number) {
  const full = open.map(shownOf);
  if (JSON.stringify(full).length <= limit) {
    return full;
  }
  const short = full.map(({ next: _n, quote: _q, ...rest }) => rest);
  if (JSON.stringify(short).length <= limit) {
    return short;
  }
  throw new Error(
    `${open.length} open matters exceed one call (${limit} characters): a rule's match needs them all in one`
  );
}

/** The open matters `open` (oldest first) the model says rule `rule` covers, in one call (`oneCallOf`). Writes nothing. */
export async function matchesOfRule(
  rule: Pick<OwnerInstruction, "said" | "scope" | "text">,
  open: readonly MatterNow[]
) {
  if (open.length === 0) {
    return [];
  }
  const step = await begin("rule-matches", "main", {
    prompt: RULE_MATCHES_PROMPT,
  });
  const ids = new Set<string>();
  await step.attempt(async () => {
    const reply = await step.ask({
      dir: join(step.dir, "call-1"),
      input: {
        matters: oneCallOf(open, callCharsOf(step.llm)),
        rule: { said: rule.said, scope: rule.scope, text: rule.text },
      },
      prompt: RULE_MATCHES_PROMPT,
      reads: readsOf(open.map((m) => ({ source: "memory", unit: m.id }))),
    });
    const list =
      typeof reply === "object" && reply !== null && "matters" in reply
        ? reply.matters
        : undefined;
    for (const key of Array.isArray(list) ? list : []) {
      const m = open[Number(CALL_ID.exec(String(key))?.[1]) - 1];
      if (m) {
        ids.add(m.id);
      }
    }
  });
  step.end({ matched: ids.size });
  return open.filter((m) => ids.has(m.id));
}

// Keep only ids, scoped to the work open when the instruction was given. The instruction
// remains authoritative while paused. Recheck replacements, deletion and Undo on retry.
const pendingPath = join(LIFE_STATE_DIR, "paused-rule-matches.json");
const pendingRules = () =>
  readJsonIfThere<Record<string, string[]>>(pendingPath) ?? {};
export async function retryPausedRules(
  ops: Parameters<typeof applyRuleToOpenMatters>[1]
) {
  const pending = pendingRules();
  for (const [id, ids] of Object.entries(pending)) {
    const line = instructionsNow().find((l) => l.id === id);
    if (line)
      await applyRuleToOpenMatters(
        line,
        {
          ...ops,
          readOpen: () => ops.readOpen().filter((m) => ids.includes(m.id)),
        },
        true
      );
    withInstructionLock(() => {
      const { [id]: _done, ...rest } = pendingRules();
      writeJson(pendingPath, rest);
    });
  }
}

/**
 * Applies his just-recorded words `line` to the open work: when they tell Life to drop a topic, each open matter they
 * cover (`matchesOfRule`) but one whose closure by it he rejected closes through his own dismiss control. A line with a
 * code effect closes nothing. Fails open: a failed call closes nothing and the line stays recorded. Returns the
 * matters closed (the echo; his Undo reopens one).
 */
export async function applyRuleToOpenMatters(
  line: OwnerInstruction,
  {
    dismiss,
    match = matchesOfRule,
    readOpen,
    refOf,
  }: RuleMatterOps & {
    match?: typeof matchesOfRule;
    /** People as folded now (`readPeople`), so a rule on a person reaches a matter that names an older ref of them. */
    refOf?: (ref: string) => string;
  },
  isPersisted = false
) {
  if (line.effect !== undefined || isPreferenceScope(line.scope)) {
    return [];
  }
  const fold = refOf ?? (await readPeople()).refOf;
  // Undo belongs to the preference even after its wording changes or it joins another.
  const lineage = new Set([line.id]);
  if (
    isPersisted &&
    typeof line.replaces === "string" &&
    line.replaces !== ""
  ) {
    for (const i of readInstructions().toReversed()) {
      if (lineage.has(i.id)) {
        for (const id of predecessorsOf(i)) {
          lineage.add(id);
        }
      }
    }
  }
  const isEligible: (m: MatterNow) => boolean = (m: MatterNow): boolean =>
    m.rejectedClosures?.every((id) => !lineage.has(id)) ?? true;
  const live = readOpen()
    .map((m) => ({ ...m, people: [...new Set(m.people.map((p) => fold(p)))] }))
    .filter(isEligible);
  let matched: readonly MatterNow[] = [];
  try {
    matched = await match(line, live);
  } catch (e) {
    if (isModelPaused(e)) {
      if (isPersisted)
        withInstructionLock(() =>
          writeJson(pendingPath, {
            ...pendingRules(),
            [line.id]: live.map((m) => m.id),
          })
        );
      throw e;
    }
    log("run.error", { ...errorOf(e), rule: line.id, step: "rule-matches" });
  }
  if (matched.length === 0) {
    return [];
  }
  type Closed = { id: string; title: string }[];
  const close: () => Closed = (): Closed => {
    if (isPersisted && instructionsNow().every((i) => i.id !== line.id)) {
      return [];
    }
    const open = new Set(
      readOpen()
        .filter(isEligible)
        .map((m) => m.id)
    );
    return matched
      .filter((m) => open.has(m.id))
      .flatMap((m) => {
        const next = dismiss(m.id, line.id);
        return next ? [{ id: next.id, title: titleOfMatter(next) }] : [];
      });
  };
  return isPersisted ? withInstructionLock(close) : close();
}
