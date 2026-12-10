import { clock } from "../../core/clock";
import type { PayWith } from "../../core/settings";
import type { AccessStatuses } from "../asks/access";
import { needsShownOf } from "../asks/needs";
import {
  type AgentQuestion,
  doneSeenByOf,
  doneSeenShownOf,
} from "./agent-question-lines";
import { isPlainNoOf, isRevisingOf, readAll } from "./agent-question-state";
import { notSentOf } from "./decision-after-answer";
import {
  type MatterId,
  NO_SAID,
  ridingOf,
  sessionOf,
} from "./decision-context";
import { planRoleOf } from "./decision-problems";
import { type CardVersionAct, cardVersionOf } from "./life-decisions";

// An agent's card as the inbox and the thread show it, built from its stored question.

/** What a decision's card holds beyond every check's shape (`decisions.ts`): its `ask` line, its `recommended` option, a draft's quick `edits`, what a replacing card `changed`, its needs with their lines (an access need's steps with their status, from `access`, the Mac's statuses read once per inbox), how and whether Life saw it done, its plan's steps and what they were gathered from, its options with what each takes (and, on a plan card, its `role`: its id), its last send that did not go, the older card it replaces ("Replaces an older draft"), his change asked of its draft
 * (`revision`: being redone, or not changed once `REVISION_WAIT` passed) and, on the card that made it, his words it
 * answered (`revised`). */
export const decisionOfAgentQuestion = (
  d: Omit<AgentQuestion, "state">,
  access: AccessStatuses = { statuses: {} },
  payWith: PayWith = []
) => ({
  ask: d.ask ?? null,
  changed: d.changed ?? null,
  // A `maybe` Life no longer looks for (its code came to ask another amount, or payments went off) is no longer put to him.
  doneSeen: doneSeenShownOf(
    d.doneSeen?.state === "maybe" && doneSeenByOf(d) === "tap"
      ? undefined
      : d.doneSeen,
    d.needs
  ),
  doneSeenBy: doneSeenByOf(d),
  edits: d.edits ?? null,
  gathered: d.gathered ?? null,
  ...(d.multiSelect ? { multiSelect: true } : {}),
  needs: needsShownOf(d.needs, access, payWith),
  notSent: notSentOf(d),
  options: d.options.map((o) => ({
    ...o,
    ...(d.plan && planRoleOf(o.id) ? { role: planRoleOf(o.id) } : {}),
    ...(d.multiSelect && isPlainNoOf(o) ? { plainNo: true } : {}),
    takes: o.takes ?? null,
  })),
  plan: d.plan ?? null,
  recommended: d.recommended ?? null,
  replaces: d.replaces ?? null,
  revised: revisedWordsOf(d),
  revision: d.revision
    ? {
        at: d.revision.at,
        state: isRevisingOf(d, clock()) ? "redoing" : "not_changed",
        words: d.revision.words,
      }
    : null,
});

/** Act-relevant `doneSeen` fields for `cardVersionOf` (mirrors `decisionOfAgentQuestion`'s payment suppression). */
export function doneSeenVersionOf(
  d: Omit<AgentQuestion, "state">
): CardVersionAct["doneSeen"] {
  if (
    !d.doneSeen ||
    (d.doneSeen.state === "maybe" && doneSeenByOf(d) === "tap")
  ) {
    return undefined;
  }
  return {
    ...(d.doneSeen.eventId ? { eventId: d.doneSeen.eventId } : {}),
    state: d.doneSeen.state,
  };
}

/** `cardVersion` of a stored `AgentQuestion` (shared by `agentQuestionCheckOf`, `chat-page`, `shared-write`, and `answer-result`). */
export const agentQuestionVersionOf = (
  d: Omit<AgentQuestion, "state">,
  closingSteps?: readonly string[]
) => {
  const doneSeen = doneSeenVersionOf(d);
  return cardVersionOf(
    {
      about: [],
      draft: d.draft ?? null,
      goal: null,
      group: "agent question",
      options: d.options.map((o) => ({ ...o, takes: o.takes ?? null })),
      ref: d.id,
      subject: d.subject ?? null,
    },
    {
      ...(closingSteps === undefined ? {} : { closingSteps }),
      ...(doneSeen ? { doneSeen } : {}),
    }
  );
};

/** An agent's card as he is asked it, open or answered (the thread's closed card is this card plus its state): its `riding`, the matters its step rides on. */
export const agentQuestionCheckOf = (
  d: Omit<AgentQuestion, "state">,
  access: AccessStatuses,
  payWith: PayWith = [],
  riding: Iterable<MatterId> = [],
  closingSteps?: readonly string[]
) => ({
  ...NO_SAID,
  about: [],
  agent: d.agent ?? null,
  asker: d.asker,
  at: d.at,
  cardVersion: agentQuestionVersionOf(d, closingSteps),
  clips: [],
  context: d.context || null,
  deadline: d.deadline,
  draft: d.draft ?? null,
  goal: null,
  group: "agent question" as const,
  // The gate's reading of what is at stake orders it (`inboxOrderOf`): only high moves it.
  ...(d.delivered?.readings?.importance === "high"
    ? { importance: "high" as const }
    : {}),
  isPlan: d.plan !== undefined,
  kind: "agent question" as const,
  likelyPeople: [],
  links: d.links,
  ...sessionOf(d),
  onMatters: [],
  onSilence: d.onSilence,
  ...decisionOfAgentQuestion(d, access, payWith),
  question: d.question,
  ref: d.id,
  ridesOn: { ...ridingOf(riding), observations: 0, pages: 0 },
  subject: d.subject ?? null,
  title: d.title,
});

/** His words the card `d` answered, when it `revises` the card he asked to change. */
const revisedWordsOf = (d: Pick<AgentQuestion, "revises">) => {
  const r = d.revises ? readAll().get(d.revises)?.revision : undefined;
  return r ? { at: r.at, words: r.words } : null;
};
