import { LIFE_ASKER } from "../../core/life-names";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { InferredPerson } from "../../records/inferred-person";
import type { MatterNow } from "../../records/matter-event";
import type { AgentHold } from "../matters/held-matters";
import { newMatterOffersOf } from "../matters/matter-list";
import type { MatterStepNow } from "../matters/matter-steps";
import {
  isAwaitingHisWord,
  isOpenStep,
  matterOfSteps,
  matterPeopleOf,
} from "../matters/matter-steps";
import type { MatterView } from "../matters/matters";
import type { AtOrganization } from "../people/at-organization";
import type { People, Shown } from "../people/read-people";
import type { samePersonPairsOf } from "../people/same-person";
import type { GuessedQueueItem } from "../people/voice-guesses";
import type { YourMoveInputs } from "../reads/your-move";
import type { Fix } from "./fix-owner-requests";
import type { Quote } from "./owner-request-quotes";
import type { NameContext, nameGroupsOf } from "./owner-request-sentences";
import type { RequestVersionAction } from "./owner-request-version";
import type { BeingFixed, RequestForOwner } from "./requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "./requests-for-owner";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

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
  /** The open requests (`agentQuestionsNow`), each as asked by the agent holding it now, with its session (`HeldRead.cardHolders`). */
  decisions: readonly (SubmittedRequestForOwner & { session?: string })[];
  /** Every ref he deleted (`deletionsOf`): a card on one never shows again. */
  deleted: ReadonlySet<string>;
  /** The ids of the matters he dismissed as new-matter cards (`readDismissedMatterIds`). */
  dismissed: ReadonlySet<string>;
  /** Life's own questions he said are not worth asking, by subject (`decisionSubjectOf`, `readDismissedChecks`): never asked again. */
  dismissedChecks: ReadonlySet<string>;
  /** The fix asks now (`fixesNow`), code's fixed list. */
  fixes?: readonly Fix[];
  /** His complaints at work with the caretaker, by the cause each names (`causeOf`): that card shows it being fixed. */
  fixing?: ReadonlyMap<string, BeingFixed>;
  /** Every registered agent's anchors as facts (host's `heldByAgents`), for the hold rule (`isHeldOf`); null while the agent service is off or unreadable: then no new matter is offered. */
  heldByAgents: readonly AgentHold[] | null;
  /** Closing matters with a closing ref surface as ending checks until confirmed or rejected. */
  heldMatter?: readonly MatterNow[];
  /** Whether the hand-out takes a matter (by its id): the agent service is on and it is one of his (`isOneOfHis`); it then gets no Start. */
  isForHandOut: (matter: string) => boolean;
  /** Whether he holds a matter (by its id, `ownerHeldIdsOf`): not offered until his hand-back, as the hand-out. */
  isOwnerHolding?: (matter: string) => boolean;
  /** Whether a matter (by its id) is of a parked or done project (`isParkedMatterOf`): the hand-out starts none, nor is one offered, nor is his move asked. */
  isParked: (matter: string) => boolean;
  /** Whether a matter (by its id) waits on its expected fact (`waitingIdsOf`): not offered until its next look, as the hand-out. */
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
    important?: boolean;
    openSteps?: YourMoveInputs["matters"][number]["openSteps"];
    steps: Pick<
      MatterStepNow,
      "at" | "by" | "channel" | "day" | "quote" | "ref"
    >[];
  })[];
  /** What each name check shows of its sentence, by the name's key (`readNameContexts`); a name whose unit could not be read has none. */
  nameContexts: ReadonlyMap<string, NameContext>;
  /** The names Life cannot place, one group per name (`nameGroupsOf`), worked out once by the reader. */
  nameGroups: ReturnType<typeof nameGroupsOf<Line>>;
  ownerSteps?: YourMoveInputs["ownerSteps"];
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
  /** What the guess also rests on, for its cause (`causeOf`): an ending's later step. */
  basis?: string;
  check: Omit<
    RequestForOwner,
    "cardVersion" | "confirm" | "lifeLinks" | "matter"
  >;
  /** For the order (`inboxOrderOf`): when a decision was asked, else the newest day among the lines it rides on; a decision's `matter` as its ask resolved it, the finder's pick on a tie. */
  day: string;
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
      by.set(ref, [...(by.get(ref) ?? []), l]);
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

/** A decision's session (`RequestForOwner.session`): a registered agent's card, its holder's now, or none; any other ask, its first link. */
export const sessionOf = (
  d: Omit<SubmittedRequestForOwner, "state"> & { session?: string }
) => {
  const session = d.agent ? d.session : d.links[0];
  return session ? { session } : {};
};

type ClosingMatter = Pick<MatterId, "id" | "lifecycle" | "status"> & {
  openSteps?: readonly { ref: string }[];
  steps: readonly (Pick<MatterStepNow, "ref"> &
    Partial<Pick<MatterStepNow, "ending" | "kind">>)[];
};

const openStepRefsOf = (v: Pick<ClosingMatter, "openSteps" | "steps">) =>
  (v.openSteps
    ? v.openSteps.map((s) => s.ref)
    : v.steps
        .filter((s) =>
          s.kind === undefined
            ? s.ending === undefined || s.ending.by === "link"
            : isOpenStep(
                s.ending?.by === "link"
                  ? ({ ...s, ending: undefined } as MatterStepNow)
                  : (s as MatterStepNow)
              )
        )
        .map((s) => s.ref)
  ).sort();

/**
 * The sorted open step refs that closing `d` (`ends: "matter"` or `your move`) would act on, matching `closingOf` in
 * `host/owner-requests/answer-result.ts`. Undefined for cards that do not close steps/matters.
 */
export function closingStepsForVersion(
  d: {
    group: RequestForOwner["group"];
    matter?: string | null;
    options: readonly { ends?: "matter" | "step" }[];
    subject?: string | null;
  },
  matters: readonly ClosingMatter[],
  ownerSteps: readonly { steps: readonly { ref: string }[] }[] = []
): string[] | undefined {
  const closes =
    d.group === "your move" ||
    (d.group === "agent question" &&
      d.options.some((o) => o.ends === "matter"));
  if (!closes) {
    return undefined;
  }
  const asked = d.matter ? matters.find((m) => m.id === d.matter) : undefined;
  const v =
    asked && !isAwaitingHisWord(asked)
      ? undefined
      : (asked ??
        (d.subject
          ? matterOfSteps(
              matters.filter(isAwaitingHisWord),
              [d.subject],
              d.matter ?? undefined
            )
          : undefined));
  if (v) {
    return openStepRefsOf(v);
  }
  const own = d.subject
    ? ownerSteps.find((o) => o.steps.some((s) => s.ref === d.subject))
    : undefined;
  return own ? openStepRefsOf(own) : [];
}
