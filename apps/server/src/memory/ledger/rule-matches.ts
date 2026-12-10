import { join } from "node:path";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { callCharsOf } from "../../models/llm";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import { readPeople } from "../people/read-people";
import { begin, readsOf } from "../runs/run";
import { clip } from "../units/units";
import type { InstructionSubject, OwnerInstruction } from "./instructions";
import { instructionsOn } from "./instructions";

// A standing rule applies at once to the work already open (plan step 4, 3 Dec 2026): his `suppress` ("close and don't
// ask me about X") closes every open matter it covers the moment it is recorded, each closure citing the rule
// (`closingRefs`), so his Undo (`reopenMatter`) rejects that closure for good. The model judges which matters
// the rule covers (`matchesOfRule`, one call over every open matter); code closes them. Matters it does not name stay as
// they were. New arrivals meet the rule in the matter filter and observer, as before.

/** What a rule does to matters, passed in by its caller (matters sit above the ledger): `matterOpsOf`. */
export interface RuleMatterOps {
  /** His dismiss control on matter `id`, citing rule `by`: the matter after, none when nothing was written. */
  dismiss: (id: string, by: string) => MatterNow | undefined;
  /** The open matters now. */
  readOpen: () => readonly MatterNow[];
  /** What a rule's scope is matched against. */
  subjectOf: (m: MatterNow) => InstructionSubject;
}

export const RULE_MATCHES_PROMPT = "memory-rule-matches.v1";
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
    ...(quote ? { quote: clip(quote, QUOTE_CHARS) } : {}),
    ...(m.people.length ? { people: m.people } : {}),
    ...(m.projects.length ? { projects: m.projects } : {}),
    ...(m.areas?.length ? { areas: m.areas } : {}),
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
    const list = (reply as { matters?: unknown } | null)?.matters;
    for (const key of Array.isArray(list) ? list : []) {
      const m = open[Number(CALL_ID.exec(String(key))?.[1]) - 1];
      if (m) {
        ids.add(m.id);
      }
    }
  });
  await step.end({ matched: ids.size });
  return open.filter((m) => ids.has(m.id));
}

/**
 * Applies his just-recorded rule `line` to the open work: a `suppress` closes, through his own dismiss control, each
 * open matter of its scope it covers (`matchesOfRule`) but one whose closure by it he rejected. Fails open: a failed
 * call closes nothing and the rule stays recorded. Returns the matters closed (the echo; his Undo reopens one).
 */
export async function applyRuleToOpenMatters(
  line: OwnerInstruction,
  {
    dismiss,
    match = matchesOfRule,
    readOpen,
    refOf,
    subjectOf,
  }: RuleMatterOps & {
    match?: typeof matchesOfRule;
    /** People as folded now (`readPeople`), so a rule on a person reaches a matter that names an older ref of them. */
    refOf?: (ref: string) => string;
  }
) {
  if (line.effect !== "suppress" && line.effect !== "out") {
    return [];
  }
  const fold = refOf ?? (await readPeople()).refOf;
  const live = readOpen()
    .map((m) => ({ ...m, people: [...new Set(m.people.map((p) => fold(p)))] }))
    .filter(
      (m) =>
        !m.rejectedClosures?.includes(line.id) &&
        instructionsOn([line], subjectOf(m)).length > 0
    );
  let matched: readonly MatterNow[] = [];
  try {
    matched = await match(line, live);
  } catch (e) {
    log("run.error", { ...errorOf(e), rule: line.id, step: "rule-matches" });
  }
  return matched.flatMap((m) => {
    const next = dismiss(m.id, line.id);
    return next ? [{ id: next.id, title: titleOfMatter(next) }] : [];
  });
}
