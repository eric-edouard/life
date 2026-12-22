import { LIFE_ASKER } from "../../core/life-names";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { InferredPerson } from "../../records/inferred-person";
import type { MatterNow } from "../../records/matter-event";
import type { AgentHold } from "../matters/held-matters";
import type { MatterStepNow } from "../matters/matter-steps";
import {
  isAwaitingHisWord,
  isOpenStep,
  matterFinderOf,
  matterPeopleOf,
} from "../matters/matter-steps";
import type { MatterView } from "../matters/matters";
import type { Fix } from "../owner-requests/fix-owner-requests";
import type {
  RequestVersionAction,
  RequestVersionClosure,
} from "../owner-requests/owner-request-version";
import type {
  AnswerClosure,
  RequestForOwner,
} from "../owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import type { AtOrganization } from "../people/at-organization";
import type { People, Shown } from "../people/read-people";
import type { samePersonPairsOf } from "../people/same-person";
import type { GuessedQueueItem } from "../people/voice-guesses";
import { newMatterOffersOf } from "./matter-list";
import type { Quote } from "./owner-request-quotes";
import type { NameContext, nameGroupsOf } from "./owner-request-sentences";
import type { YourMoveInputs } from "./your-move";

// What every kind of check builder shares (`owner-request-model.ts`): the lookups made once (`Ctx`) and a guess ranked by what rides on it.

/** A kept line as the checks read it. */
export type Line = Pick<
  Shown,
  | "about"
  | "confidence"
  | "date"
  | "id"
  | "quote"
  | "speaker"
  | "subjects"
  | "text"
  | "unit"
> & { source: Pick<Shown["source"], "channel"> };

/** Where and when a record was said: its channel as he calls it ("LINE", "an episode") and its day. */
export interface Where {
  at: string;
  channel: string;
  /** Recorded speech (the pendant): its unit holds a chapter's summary, so a quote of it is Life's words, never theirs. */
  isHeard: boolean;
}

/** Everything the checks are worked out from; `readRequestsForOwner` reads it, `requestsForOwnerOf` is pure over it. */
export interface RequestInputs {
  askWithinDays?: YourMoveInputs["askWithinDays"];
  /** The people of his directory who may be at an organization of it (`atOrganizationPairsOf`), worked out once by the reader. */
  atOrganizations: readonly AtOrganization[];
  /** Every ref he deleted (`deletionsOf`): a card on one never shows again. */
  deleted: ReadonlySet<string>;
  /** The ids of the matters he dismissed as new-matter cards (`readDismissedMatterIds`). */
  dismissed: ReadonlySet<string>;
  /** Life's own questions he said are not worth asking, by subject (`requestSubjectOf`, `readDismissedChecks`): never asked again. */
  dismissedChecks: ReadonlySet<string>;
  /** The fix asks now (`fixesNow`), code's fixed list. */
  fixes?: readonly Fix[];
  /** Every registered agent's anchors as facts (host's `heldByAgents`), for the hold rule (`isHeldOf`); null while the agent service is off or unreadable: then no new matter is offered. */
  heldByAgents: readonly AgentHold[] | null;
  /** Closing matters with a closing ref surface as ending checks until confirmed or rejected. */
  heldMatter?: readonly MatterNow[];
  /** Whether automatic assignment takes a matter (by its id): the agent service is on and it is one of his (`isOneOfHis`); it then gets no Start. */
  isForAutomaticAssignment: (matter: string) => boolean;
  /** Whether he holds a matter (by its id, `ownerHeldIdsOf`): not offered until his hand-back, as automatic assignment. */
  isOwnerHolding?: (matter: string) => boolean;
  /** Whether a matter (by its id) is of a parked or done project (`isParkedMatterOf`): automatic assignment starts none, nor is one offered, nor is his move asked. */
  isParked: (matter: string) => boolean;
  /** Whether a matter (by its id) waits on its expected fact (`waitingIdsOf`): not offered until its next look, as automatic assignment. */
  isWaiting?: (matter: string) => boolean;
  /** Every observation that shows, and the ids of those that are kept: active, at or above `KEEP_AT`. */
  kept: ReadonlySet<string>;
  lines: readonly Line[];
  /** Each matter's matter gate (`matterGatesOf`). */
  matterGateOf?: YourMoveInputs["matterGateOf"];
  matterRank?: YourMoveInputs["matterRank"];
  matters: readonly (Pick<
    MatterView,
    | "goal"
    | "id"
    | "lifecycle"
    | "name"
    | "newestOpenStep"
    | "nextStep"
    | "owedTo"
    | "projects"
    | "status"
    | "waitingOn"
    | "with"
  > & {
    askAgainAt?: string | null;
    important?: boolean;
    openSteps?: YourMoveInputs["matters"][number]["openSteps"];
    steps: (Pick<
      MatterStepNow,
      "at" | "by" | "channel" | "day" | "quote" | "ref"
    > &
      Partial<
        Pick<MatterStepNow, "askAgainAt" | "ending" | "kind" | "text">
      >)[];
  })[];
  /** What each name check shows of its sentence, by the name's key (`readNameContexts`); a name whose unit could not be read has none. */
  nameContexts: ReadonlyMap<string, NameContext>;
  /** The names Life cannot place, one group per name (`nameGroupsOf`), worked out once by the reader. */
  nameGroups: ReturnType<typeof nameGroupsOf<Line>>;
  /** His owner steps (`ownerStepsOf`): what an agent's card on one closes (`optionClosuresLookupOf`); never a card of their own. */
  ownerSteps?: readonly { steps: readonly ClosingStep[] }[];
  paged: ReadonlySet<string>;
  payerOf?: YourMoveInputs["payerOf"];
  payWith?: YourMoveInputs["payWith"];
  people: Pick<
    People,
    | "ambiguousCards"
    | "candidatesFor"
    | "contacts"
    | "corrections"
    | "isGuess"
    | "nameOf"
    | "names"
    | "partyOf"
    | "refOf"
    | "resolve"
  > & {
    inferred: Pick<
      InferredPerson,
      | "at"
      | "confidence"
      | "evidence"
      | "id"
      | "name"
      | "namesAndHandles"
      | "relation"
    >[];
  };
  places?: YourMoveInputs["places"];
  /** The open requests (`agentQuestionsNow`), each as asked by the agent holding it now, with its session (`HeldRead.cardHolders`). */
  requestsForOwner: readonly (SubmittedRequestForOwner & {
    session?: string;
  })[];
  /** The guesses that may be someone else (`samePersonPairsOf`), worked out once by the reader. */
  samePersons: ReturnType<typeof samePersonPairsOf>;
  /** The chat or thread a unit is in, by unit id: where a step was said (`to`); only the units the steps of endings and new matters are in. */
  titles: ReadonlyMap<string, string>;
  /** His day now (`dayNow`): a new matter is offered for `NEW_MATTER_DAYS` from its first step's day. */
  today: string;
  /** The voices the voice server asks him to name (`readNamingQueue`), with the voice naming's guesses (`withVoiceGuesses`). */
  voices: readonly GuessedQueueItem[];
  /** Where a record that is not a line was said: units and episodes, by id. */
  where: ReadonlyMap<string, Where>;
}

export interface Ranked {
  check: Omit<
    RequestForOwner,
    "cardVersion" | "confirm" | "lifeLinks" | "matter"
  >;
  /** For the order (`inboxOrderOf`): when a request was asked, else the newest day among the lines it rides on; a request's `matter` as its ask resolved it, the finder's pick on a tie. */
  day: string;
  /** Option id of Life's read-time "No reply needed" option (`closesReply: true`) on a non-typed draft card, carried for closure resolution without leaking an internal flag onto the wire. */
  draftNoReplyOptionId?: string;
  matter?: string;
  /** For the order: a your move card's matter's place in his ranking (`YourMoveInputs.matterRank`). */
  matterRank?: number;
  /** What it rests on, quoted into its context by `requestsForOwnerOf`. */
  quote?: Quote;
  /** Act-only inputs outside `RequestForOwner` passed to `cardVersionOf` in `requestsForOwnerOf` (never on the wire). */
  versionAct?: RequestVersionAction;
}

export type MatterId = RequestInputs["matters"][number];

/** `RequestInputs` with the lookups every builder shares, made once. */
export interface Ctx extends RequestInputs {
  byId: ReadonlyMap<string, Line>;
  /** Every step any matter holds, open or not. */
  matterSteps: ReadonlySet<string>;
  /** The open matters holding a step, by the step's ref, and involving a person, by the person's ref. */
  mattersByPerson: ReadonlyMap<string, Set<MatterId>>;
  mattersByStep: ReadonlyMap<string, Set<MatterId>>;
  /** The matters offered as new matters (`newMatterOffersOf`), by id: their your move card waits until the offer ends. */
  offered: ReturnType<typeof newMatterOffersOf>;
}

export function ctxOf(c: RequestInputs): Ctx {
  const mattersByStep = new Map<string, Set<MatterId>>();
  const mattersByPerson = new Map<string, Set<MatterId>>();
  const add = (by: Map<string, Set<MatterId>>, ref: string, m: MatterId) =>
    by.set(ref, (by.get(ref) ?? new Set()).add(m));
  for (const m of c.matters.filter(isAwaitingHisWord)) {
    for (const s of m.steps) {
      add(mattersByStep, s.ref, m);
    }
    for (const r of matterPeopleOf(m)) {
      add(mattersByPerson, r, m);
    }
  }
  return {
    ...c,
    byId: new Map(c.lines.map((l) => [l.id, l])),
    matterSteps: new Set(c.matters.flatMap((m) => m.steps.map((s) => s.ref))),
    mattersByPerson,
    mattersByStep,
    offered: newMatterOffersOf(c),
  };
}

/** What every kind that shows no sentence of its own carries in the fields of `Said`. */
export const NO_SAID = { said: null, since: null } as const;

/** The open matters something rides on: their ids and how many. */
export const ridingOf = (matters: Iterable<MatterId> = []) => {
  const matterIds = [...matters].map((m) => m.id);
  return { matterIds, matters: matterIds.length };
};

/** What rides on a guess: the kept `lines` using it, the open matters holding one of them or one of `refs`, the pages they show on. */
export function ridesOn(c: Ctx, lines: Line[], refs: string[]) {
  const matters = new Set([
    ...lines.flatMap((l) => [...(c.mattersByStep.get(l.id) ?? [])]),
    ...refs.flatMap((r) => [...(c.mattersByPerson.get(r) ?? [])]),
  ]);
  const shownOn = new Set(
    [...refs, ...lines.flatMap((l) => [l.about ?? "", ...l.subjects])].map(
      (r) => c.people.refOf(r)
    )
  );
  return {
    ...ridingOf(matters),
    observations: lines.filter((l) => c.kept.has(l.id)).length,
    pages: [...shownOn].filter((r) => c.paged.has(r)).length,
  };
}

/** The kept lines each ref in `refsOf(line)` appears in. */
export const keptBy = (c: Ctx, refsOf: (l: Line) => string[]) => {
  const by = new Map<string, Line[]>();
  for (const l of c.lines) {
    for (const ref of c.kept.has(l.id) ? refsOf(l) : []) {
      let list = by.get(ref);
      if (!list) {
        list = [];
        by.set(ref, list);
      }
      list.push(l);
    }
  }
  return by;
};

export function ranked(
  c: Ctx,
  group: Exclude<RequestForOwnerGroup, "agent question">,
  fields: Pick<RequestForOwner, "about" | "question" | "ref"> &
    Partial<RequestForOwner>,
  lines: Line[],
  refs: string[],
  quote: Quote | null
): Ranked[] {
  const rides = ridesOn(c, lines, refs);
  const kind = group === "ending" ? "ending" : "person";
  return rides.matters + rides.observations > 0
    ? [
        {
          check: {
            about: fields.about,
            asker: LIFE_ASKER,
            at: null,
            clips: fields.clips ?? [],
            contactsCard: fields.contactsCard,
            context: fields.context ?? LIFE_OWNER_REQUESTS[group].context,
            deadline: null,
            draft: null,
            goal: null,
            group,
            kind,
            likelyPeople: fields.likelyPeople ?? [],
            ...(fields.suggestedPeople && {
              suggestedPeople: fields.suggestedPeople,
            }),
            links: [],
            notSent: null,
            onMatters: [],
            onSilence: null,
            options: [...LIFE_OWNER_REQUESTS[group].options],
            question: fields.question,
            ref: fields.ref,
            ridesOn: rides,
            said: fields.said ?? null,
            since: fields.since ?? null,
            subject: null,
            title: LIFE_OWNER_REQUESTS[group].title,
          },
          day: lines.reduce((m, l) => (l.date > m ? l.date : m), ""),
          quote: quote ?? undefined,
        },
      ]
    : [];
}

/** A request's session (`RequestForOwner.session`): a registered agent's card, its holder's now, or none; any other ask, its first link. */
export const sessionOf = (
  d: Omit<SubmittedRequestForOwner, "state"> & { session?: string }
) => {
  const session = d.agent ? d.session : d.links[0];
  return session ? { session } : {};
};

type ClosingStep = Pick<MatterStepNow, "ref"> &
  Partial<Pick<MatterStepNow, "ending" | "kind" | "text">>;

type ClosingMatter = Pick<MatterId, "id" | "lifecycle" | "status"> & {
  name?: string;
  openSteps?: readonly ClosingStep[];
  steps: readonly ClosingStep[];
};

const openClosingStepsOf = <S extends ClosingStep>(v: {
  openSteps?: readonly S[];
  steps: readonly S[];
}): S[] => {
  // Prefer `steps` with `isOpenStep` / link-ending rule (matching `openStepsOf` in `answer-result.ts`), falling back to `openSteps` when `steps` lacks `ending`/`kind` metadata.
  const fromSteps = v.steps.filter((s) =>
    s.kind === undefined
      ? s.ending === undefined || s.ending.by === "link"
      : isOpenStep({
          ending: s.ending?.by === "link" ? undefined : s.ending,
          kind: s.kind,
        })
  );
  if (fromSteps.length > 0 || !v.openSteps?.length) {
    return fromSteps;
  }
  return [...v.openSteps];
};

export interface ClosingCard {
  /** Option id of Life's read-time "No reply needed" option when resolved through wire options that stripped `closesReply`. */
  draftNoReplyOptionId?: string;
  group?: RequestForOwner["group"];
  /** True on a non-typed draft card so its Life-owned "No reply needed" option exposes pre-tap `closes` (and binds into `cardVersion`). */
  hasDraft?: boolean;
  matter?: string | null;
  options: readonly {
    closesReply?: true;
    ends?: "matter" | "step";
    icon?: string;
    id: string;
    label?: string;
    outgoing?: true;
    takesOver?: true;
  }[];
  subject?: string | null;
}

/** One option's resolved closure: the wire `AnswerClosure`, the raw `closing` steps to execute, and any refusal `problem`. */
export interface ResolvedOptionClosure<S extends ClosingStep = ClosingStep> {
  closeWhole: boolean;
  closing: S[];
  closure: AnswerClosure;
  matterId: string | undefined;
  problem: string | undefined;
}

const closureEndsOf = (
  d: Pick<
    ClosingCard,
    "draftNoReplyOptionId" | "group" | "hasDraft" | "matter" | "subject"
  >,
  option: ClosingCard["options"][number] | undefined
):
  | {
      action: "done" | "drop";
      ends: "matter" | "step";
      isImplicitDraftClose?: true;
    }
  | undefined => {
  if (!option) {
    return undefined;
  }
  if (d.group === "ending" && option.id === "outdated") {
    return { action: "done", ends: "matter" };
  }
  if (option.ends === "step" || option.ends === "matter") {
    const isDrop =
      (d.group === "your move" && option.id === "drop") ||
      option.icon === "drop" ||
      option.icon === "no";
    return { action: isDrop ? "drop" : "done", ends: option.ends };
  }
  const isLifeNoReply =
    option.closesReply === true ||
    (d.draftNoReplyOptionId !== undefined &&
      option.id === d.draftNoReplyOptionId);
  if (
    d.hasDraft === true &&
    isLifeNoReply &&
    option.takesOver !== true &&
    option.outgoing !== true
  ) {
    return {
      action: "drop",
      ends: "step",
      isImplicitDraftClose: true,
    };
  }
  return undefined;
};

const nonEmptyRefOf = (value: string | null | undefined): string | undefined =>
  value !== null && value !== undefined && value !== "" ? value : undefined;

const optionClosureSpecOf = (d: ClosingCard, optionId: string) => {
  const option =
    d.options.find((o) => o.id === optionId && o.closesReply === true) ??
    d.options.find((o) => o.id === optionId);
  return (
    closureEndsOf(d, option) ??
    (d.group === "ending" && optionId === "outdated"
      ? { action: "done" as const, ends: "matter" as const }
      : undefined)
  );
};

interface ClosureIndex<
  S extends ClosingStep,
  M extends ClosingMatter & { steps: readonly S[] },
> {
  awaitingFinder: (refs: readonly string[], prefer?: string) => M | undefined;
  byId: ReadonlyMap<string, M>;
  ownerStepByRef: ReadonlyMap<string, { steps: readonly S[] }>;
}

function closureTargetOf<
  S extends ClosingStep,
  M extends ClosingMatter & { steps: readonly S[] },
>(
  d: ClosingCard,
  matters: readonly M[],
  ownerSteps: readonly { steps: readonly S[] }[],
  index?: ClosureIndex<S, M>
) {
  const byId = index?.byId ?? new Map(matters.map((m) => [m.id, m]));
  const awaitingFinder =
    index?.awaitingFinder ?? matterFinderOf(matters.filter(isAwaitingHisWord));
  const matterRef = nonEmptyRefOf(d.matter);
  const subjectRef = nonEmptyRefOf(d.subject);
  const asked = matterRef === undefined ? undefined : byId.get(matterRef);
  const matter =
    asked !== undefined && !isAwaitingHisWord(asked)
      ? undefined
      : (asked ??
        (subjectRef === undefined
          ? undefined
          : awaitingFinder([subjectRef], matterRef)));
  const own =
    matter !== undefined || subjectRef === undefined
      ? undefined
      : index === undefined
        ? ownerSteps.find((o) => o.steps.some((s) => s.ref === subjectRef))
        : index.ownerStepByRef.get(subjectRef);
  return { holder: matter ?? own, matter, subjectRef };
}

function buildResolvedOptionClosure<
  S extends ClosingStep,
  M extends ClosingMatter & { steps: readonly S[] },
>(
  d: ClosingCard,
  spec: NonNullable<ReturnType<typeof optionClosureSpecOf>>,
  matter: M | undefined,
  allOpen: readonly S[],
  closing: S[],
  isEnded: boolean
): ResolvedOptionClosure<S> {
  const isStepOnly = spec.ends === "step";
  // An implicit draft close ("No reply needed") closes only the open subject step — never unrelated steps on the matter.
  const hasAffectedMatter =
    matter !== undefined &&
    (spec.isImplicitDraftClose !== true || closing.length > 0);
  const closeWhole =
    spec.isImplicitDraftClose === true
      ? hasAffectedMatter && closing.length === allOpen.length
      : !isStepOnly ||
        (closing.length > 0 && closing.length === allOpen.length);
  const sortedSteps = [...closing]
    .sort((a, b) => a.ref.localeCompare(b.ref))
    .map((s) => ({
      kind: s.kind ?? "to_do",
      ref: s.ref,
      text: s.text ?? "",
    }));
  const todoItems = sortedSteps
    .filter((s) => s.kind === "todo_item")
    .map(({ ref, text }) => ({ ref, text }));
  const matterOutcome = hasAffectedMatter
    ? closeWhole
      ? ("closes_matter" as const)
      : ("keeps_matter_open" as const)
    : ("no_matter" as const);
  const problem =
    spec.isImplicitDraftClose !== true &&
    isStepOnly &&
    closing.length === 0 &&
    !isEnded
      ? `Not done: no open matter holds ${d.subject} open; nothing was closed.`
      : undefined;
  return {
    closeWhole,
    closing,
    closure: {
      action: spec.action,
      matter: hasAffectedMatter
        ? { id: matter.id, name: matter.name ?? matter.id }
        : null,
      matterOutcome,
      remainingSteps:
        hasAffectedMatter && !closeWhole
          ? Math.max(0, allOpen.length - closing.length)
          : 0,
      steps: sortedSteps,
      todoItems,
    },
    matterId: hasAffectedMatter ? matter.id : undefined,
    problem,
  };
}

/**
 * Single source of truth for what tapping one closing option closes (step, linked to-dos, matter outcome): shared by
 * pre-tap wire rendering, `cardVersionOf` binding, and `answer-result.ts` execution. Pure.
 */
export function resolveOptionClosureOf<
  S extends ClosingStep,
  M extends ClosingMatter & { steps: readonly S[] },
>(
  d: ClosingCard,
  optionId: string,
  matters: readonly M[],
  ownerSteps: readonly { steps: readonly S[] }[] = [],
  index?: ClosureIndex<S, M>
): ResolvedOptionClosure<S> | undefined {
  const spec = optionClosureSpecOf(d, optionId);
  if (!spec) {
    return undefined;
  }
  const { holder, matter, subjectRef } = closureTargetOf(
    d,
    matters,
    ownerSteps,
    index
  );
  const allOpen = holder === undefined ? [] : openClosingStepsOf(holder);
  const closing =
    spec.ends === "step"
      ? allOpen.filter((s) => s.ref === subjectRef)
      : allOpen;
  const isEnded =
    subjectRef !== undefined &&
    matters.some((m) =>
      m.steps.some((s) => s.ref === subjectRef && s.ending !== undefined)
    );
  return buildResolvedOptionClosure(d, spec, matter, allOpen, closing, isEnded);
}

/** Pre-indexed lookup of every closing option's `AnswerClosure` on a card (by option id), for `requestsForOwnerOf`. */
export function optionClosuresLookupOf(
  matters: readonly ClosingMatter[],
  ownerSteps: readonly { steps: readonly ClosingStep[] }[] = []
): (d: ClosingCard) => Map<string, AnswerClosure> | undefined {
  const byId = new Map(matters.map((m) => [m.id, m]));
  const awaitingFinder = matterFinderOf(matters.filter(isAwaitingHisWord));
  const ownerStepByRef = new Map<string, { steps: readonly ClosingStep[] }>();
  for (const o of ownerSteps) {
    for (const s of o.steps) {
      if (!ownerStepByRef.has(s.ref)) {
        ownerStepByRef.set(s.ref, o);
      }
    }
  }
  const index = { awaitingFinder, byId, ownerStepByRef };
  return (d: ClosingCard): Map<string, AnswerClosure> | undefined => {
    const out = new Map<string, AnswerClosure>();
    for (const opt of d.options) {
      if (!closureEndsOf(d, opt)) {
        continue;
      }
      const resolved = resolveOptionClosureOf(
        d,
        opt.id,
        matters,
        ownerSteps,
        index
      );
      if (resolved) {
        out.set(opt.id, resolved.closure);
      }
    }
    return out.size > 0 ? out : undefined;
  };
}

/** Per-option `AnswerClosure` map for a single card. */
export function optionClosuresFor(
  d: ClosingCard,
  matters: readonly ClosingMatter[],
  ownerSteps: readonly { steps: readonly ClosingStep[] }[] = []
): Map<string, AnswerClosure> | undefined {
  return optionClosuresLookupOf(matters, ownerSteps)(d);
}

/** Projects a card's option closures into the canonical `RequestVersionClosure[]` bound by `cardVersionOf`. Pure. */
export function versionClosuresOf(
  closures: ReadonlyMap<string, AnswerClosure> | undefined
): RequestVersionClosure[] | undefined {
  if (!closures || closures.size === 0) {
    return undefined;
  }
  return [...closures.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([optionId, c]) => ({
      action: c.action,
      matterId: c.matter?.id ?? null,
      matterOutcome: c.matterOutcome,
      optionId,
      stepRefs: c.steps.map((s) => s.ref),
      todoItemRefs: c.todoItems.map((t) => t.ref),
    }));
}
