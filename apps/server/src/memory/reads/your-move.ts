import { clock, daysBefore } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { parseIban } from "../../core/redact";
import type { PayWith } from "../../core/settings";
import { readPreferences } from "../../core/settings";
import { isoDate } from "../../records/fields";
import { readStoredAppointments } from "../appointments/appointments";
import { locationOf, mapUrlsOf } from "../appointments/calendar-events";
import type { RequestNeed } from "../asks/needs";
import { amountOf, needsShownOf, parseAmount } from "../asks/needs";
import type { AgentHold } from "../matters/held-matters";
import { isHeldOf } from "../matters/held-matters";
import type { GateMatter } from "../matters/matter-delivery";
import { OWED_BY_HIM } from "../matters/matter-due";
import { isOpenMatter } from "../matters/matter-events";
import type { MatterStepNow } from "../matters/matter-steps";
import { isOpenAndNotDormant } from "../matters/matter-steps";
import type { MatterView } from "../matters/matters";
import { matterGatesOf, nextStepNow } from "../matters/matters";
import { effectiveAskAgainAtOf } from "../owner-requests/later-time";
import { literalOf } from "../owner-requests/owner-request-quotes";
import {
  saidOfLine,
  saidOfQuote,
  stepQuoteOf,
} from "../owner-requests/owner-request-sentences";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import { plain } from "../pages/doubts";
import type { People } from "../people/read-people";
import { dayStart, zoneNow } from "../time/zone-store";
import { isOpenableRef } from "./find-refs";
import type { HowAsked } from "./opening-part";
import { askOfStep, HOW_ASKED } from "./opening-part";

// "Action needed from you" (his yes of 21 Nov 2026): a matter's open step that is his stays asked, dormant or stuck, until it ended
// (its evidence) or his word: done, dropped, his Later on it (`deferred`, any check's), or handed to an agent that can
// work on it. Its age never hides it; only his words, or its being someone else's or his own work done elsewhere, put it
// on its matter's page alone, and never a promise, a date or money without his words (`askOfStep`, his words of
// 28 Nov 2026). A check of Life's like the others (`owner-request-model.ts`), worked out when read.

/** The day a step is due: its `when` as a whole date (never a yearly one), past or ahead; none otherwise. */
const dueOf = (when?: string) =>
  when && isoDate.safeParse(when).success ? when : undefined;

type MoveStep = Pick<MatterStepNow, "at" | "day" | "kind" | "when" | "with">;

/** How your-move cards and automatic assignment gate open steps, with his day. */
export interface MoveGate {
  /** His `askWithinDays` (`askOfStep`); absent, its default. */
  askWithinDays?: number;
  /** Each matter's matter gate (`matterGatesOf`): `hidden` or `quiet`. */
  matterGateOf?: (matter: string) => "hidden" | "quiet" | undefined;
  today: string;
}

/** His move gate today over the stored matters: each one's matter gate now, by his preferences read afresh. */
export function moveGateNow(
  stored: readonly GateMatter[],
  today: string
): MoveGate {
  const { askWithinDays, minInterruptImpact } = readPreferences();
  return {
    askWithinDays,
    matterGateOf: matterGatesOf(stored, clock(), minInterruptImpact),
    today,
  };
}

/** A matter as its steps are asked: its id and whether its next step waits on an event. */
type AskedMatter = Pick<MatterView, "id"> & {
  nextStep?: Pick<NonNullable<MatterView["nextStep"]>, "kind">;
};

/**
 * How each of matter `v`'s steps is asked (`askOfStep`): on its page only (hidden, never blocking) when `c`'s attention
 * gate hides it or it waits on an event (someone else's move, a date: never his move; case wait-shown-as-his-move);
 * quiet (his inbox's bottom, never blocking) when its gate is `quiet`. Every path asks through it: the cards, the
 * automatic assignment's `move_hidden`, the sentences the checks read. Pure.
 */
const askOf =
  (c: MoveGate, v: AskedMatter) =>
  (_s: Step & MoveStep, due: string | undefined) => {
    const base = askOfStep(due, c.today, c.askWithinDays);
    const gate = c.matterGateOf?.(v.id);
    if (v.nextStep?.kind === "wait_event" || gate === "hidden") {
      return { ...base, isBlocking: false, isMoveHidden: true };
    }
    return gate === "quiet"
      ? { ...base, isBlocking: false, isQuiet: true }
      : base;
  };

/**
 * Paying is his move even when the observer wrote "do": its next step marked `pays` by the observer (in any language),
 * with an amount on his step. An amount alone can also be a quote to investigate.
 */
export const isOwnerPayment = (
  c: MoveGate,
  v: Pick<MatterView, "id" | "nextStep"> & { openSteps?: readonly Step[] }
): boolean => {
  if (v.nextStep?.pays !== true) {
    return false;
  }
  const move = yourMoveOf({ openSteps: v.openSteps ?? [] }, askOf(c, v));
  return Boolean(move && amountNeedOf(move.step, undefined).length > 0);
};

/**
 * His step on a matter, what its card shows: of its open steps he owes (`OWED_BY_HIM`), one asked before one hidden
 * (`ask`), then the one due first (`dueOf`: a missed day comes first), else the newest; none when nothing is his to do,
 * with how it is asked, `due` and `since` (the day of the oldest of them: how long the matter has waited on him). Pure.
 */
export function yourMoveOf<S extends MoveStep>(
  v: { openSteps: readonly S[] },
  ask: (s: S, due: string | undefined) => HowAsked
) {
  const his = v.openSteps
    .filter((s) => OWED_BY_HIM.includes(s.kind))
    .map((step) => {
      const due = dueOf(step.when);
      return { ...ask(step, due), due, step };
    });
  const [first] = his.toSorted(
    (a, b) =>
      Number(a.isMoveHidden) - Number(b.isMoveHidden) ||
      Number(a.due === undefined) - Number(b.due === undefined) ||
      (a.due ?? "").localeCompare(b.due ?? "") ||
      b.step.at.localeCompare(a.step.at)
  );
  const [since] = his.map((h) => h.step.day).toSorted();
  return first && since ? { ...first, since } : undefined;
}

/** Whether the matter gate holds matter `v` back (hidden or quiet), or its card shows a hidden step (`yourMoveOf`: every step he owes on it is), whether or not a step is his: automatic assignment's `move_hidden`. Pure. */
export const isMoveHiddenOf =
  (c: MoveGate) =>
  (v: AskedMatter & { openSteps?: readonly (Step & MoveStep)[] }) =>
    c.matterGateOf?.(v.id) !== undefined ||
    Boolean(
      yourMoveOf({ openSteps: v.openSteps ?? [] }, askOf(c, v))?.isMoveHidden
    );

/** A matter's newest step: the latest evidence it cites. Pure. */
const newestStepOf = <S extends Pick<MatterStepNow, "at">>(
  steps: readonly S[]
) =>
  steps.reduce<S | undefined>(
    (a, s) => (a && Date.parse(a.at) >= Date.parse(s.at) ? a : s),
    undefined
  );

/** The steps the open matters' cards show (`yourMoveOf`) and each one's newest step (`lastMentionedOf`): whose sentences the checks read. Pure. */
export const yourMoveStepsOf = (
  matters: readonly (AskedMatter & {
    lifecycle: MatterView["lifecycle"];
    openSteps: Step[];
    steps: readonly Pick<MatterStepNow, "at" | "ref">[];
  })[],
  c: MoveGate
) =>
  matters.flatMap((v) => {
    const move = isOpenMatter(v) ? yourMoveOf(v, askOf(c, v)) : undefined;
    return move ? [move.step.ref, newestStepOf(v.steps)?.ref ?? []].flat() : [];
  });

/** The place each observation an appointment was read from is at, by the observation's id; one at two places has none. Pure. */
export function observationPlacesOf(
  appointments: readonly { observations: string[]; place: string | null }[]
) {
  const at = new Map<string, string | null>();
  for (const a of appointments) {
    for (const o of a.place ? a.observations : []) {
      at.set(o, at.has(o) && at.get(o) !== a.place ? null : a.place);
    }
  }
  return new Map(
    [...at].flatMap(([o, place]) => (place ? [[o, place] as const] : []))
  );
}

/** The places of the night's appointments (`observationPlacesOf`). */
export const readPlaces = () =>
  observationPlacesOf(readStoredAppointments()?.appointments ?? []);

type Step = Pick<
  MatterStepNow,
  | "askAgainAt"
  | "at"
  | "by"
  | "channel"
  | "day"
  | "kind"
  | "quote"
  | "ref"
  | "text"
  | "when"
  | "with"
>;

/** What the cards are worked out from: a part of the checks' inputs (`RequestInputs`). */
export interface YourMoveInputs extends MoveGate {
  /** The ids of the matters he dismissed as new matter offers: no Start on their card either. */
  dismissed: ReadonlySet<string>;
  heldByAgents: readonly AgentHold[] | null;
  /** Whether automatic assignment takes a matter: then no Start on its card (as for the new matter offer). */
  isForAutomaticAssignment: (matter: string) => boolean;
  isParked: (matter: string) => boolean;
  /** Each open matter's place in his ranking (`rankedMattersOf`, as `read_matters` orders), by id: the order of the cards. */
  matterRank?: ReadonlyMap<string, number>;
  matters: readonly (Pick<
    MatterView,
    "goal" | "id" | "lifecycle" | "name" | "nextStep" | "status"
  > & {
    askAgainAt?: string | null;
    important?: boolean;
    /** Its open steps (`MatterView.openSteps`); none: no card. */
    openSteps?: Step[];
    steps: Pick<MatterStepNow, "at" | "day" | "ref">[];
  })[];
  /** His owner steps (`ownerStepsOf`): each asked by a card of its own, on no matter and with no Start. */
  ownerSteps?: YourMoveInputs["matters"];
  /** Who pays a matter's steps when not him: the project it shows under (`project:<id>`, `projectOf`), else none. */
  payerOf?: (matter: string) => string | undefined;
  /** The apps he pays with (`payments.payWith`): a step naming an amount shows his app for it (`needsShownOf`). */
  payWith?: PayWith;
  /** The places of appointments by the observation they were read from (`readPlaces`). */
  places?: ReadonlyMap<string, string>;
  requestsForOwner: readonly {
    matter?: string;
    question: string;
    subject?: string;
  }[];
}

/**
 * Each open matter whose step is his, by id: it has one (`yourMoveOf`), no open request is on it (an agent's card
 * already asks him), its project is not parked (his own word), and no active agent's open assignment holds it (one that
 * can work on it now: a stopped agent's, or any while the agent service is off, holds nothing here), or its agent waits on him
 * (`wait_owner`). A matter waiting on an event (`wait_event`) keeps its card on its page only. A closed try holds nothing here (`isHeldOf`'s rule for automatic assignment stays its own).
 * `held`: any open assignment holds it (then no Start); `isMoveHidden` and `isBlocking`: how its step is asked
 * (`askOfStep`, worked out here once per card). Pure.
 */
export function yourMovesOf(c: YourMoveInputs) {
  const open = (c.heldByAgents ?? []).filter((h) => h.closedAt === null);
  const isHeld = isHeldOf(open);
  const isWorkedOn = isHeldOf(open.filter((h) => h.status === "active"));
  return new Map(
    [...c.matters, ...(c.ownerSteps ?? [])].flatMap((v) => {
      const shown = isOpenMatter(v)
        ? yourMoveOf({ openSteps: v.openSteps ?? [] }, askOf(c, v))
        : undefined;
      const next = nextStepNow(v, c.requestsForOwner);
      const held = Boolean(isHeld(v));
      return shown &&
        next?.kind !== "wait_owner_request" &&
        !c.requestsForOwner.some((d) => d.matter === v.id) &&
        !c.isParked(v.id) &&
        (!isWorkedOn(v) || next?.kind === "wait_owner" || isOwnerPayment(c, v))
        ? [[v.id, { held, ...shown }] as const]
        : [];
    })
  );
}

/** The deadline instant for `due`: exact ISO instant if given, else the last instant of the local day his step is due (`dueOf`); none when it has no due day. */
const deadlineOf = (due?: string) => {
  if (due === undefined || due === "") {
    return null;
  }
  if (due.includes("T")) {
    return due;
  }
  return new Date(
    dayStart(daysBefore(due, -1), zoneNow()).getTime() - 1
  ).toISOString();
};

/** What the card says beside its step: what the matter also waits on, and when it was last mentioned. Never the matter's next step: its title is his step, and memory's next step names him in the third person (his word, 4 Dec 2026). */
function contextOf(
  next: { waitsOn?: string } | undefined,
  last: string | null
) {
  return [
    LIFE_OWNER_REQUESTS["your move"].context,
    next?.waitsOn && `Also waiting on: ${literalOf(next.waitsOn)}.`,
    last,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * When the matter was last mentioned, linked to that step (an observation, or the source a step stands on), when its newest step is newer than the one asked (the card
 * quotes the asked one already): "Last mentioned 12 Oct, in your chat with Mia." Only what the matter cites. Pure.
 */
function lastMentionedOf(
  asked: Pick<MatterStepNow, "at">,
  newest: Pick<MatterStepNow, "at" | "day" | "ref"> | undefined,
  line: SaidLine | undefined,
  titles: ReadonlyMap<string, string>,
  isHeld: boolean
) {
  if (!(newest && Date.parse(newest.at) > Date.parse(asked.at))) {
    return null;
  }
  const chat = line && titles.get(line.unit);
  const words = `${plain(newest.day)}${chat ? `, in your chat with ${literalOf(chat)}` : ""}`;
  return `Last mentioned ${isOpenableRef(newest.ref, undefined, isHeld) ? `[${words}](life:${newest.ref})` : words}.`;
}

type SaidLine = Parameters<typeof saidOfLine>[0];

const BAHT = /(?<=\d)[-\s]?baht\b/giu;
const stepAmountOf = (text: string): ReturnType<typeof parseAmount> =>
  parseAmount(text.replace(BAHT, " THB"));

/** A step naming one amount (`parseAmount`, its text, else its quote) is a payment: its `amount` need, with its matter's payer. */
const amountNeedOf = (
  step: Pick<Step, "quote" | "text">,
  payer: string | undefined
): RequestNeed[] => {
  const amount = stepAmountOf(step.text) ?? stepAmountOf(step.quote);
  return amount ? [{ ...amount, ...(payer && { payer }) }] : [];
};

type OwnerStepCardInputs = YourMoveInputs & {
  byId: ReadonlyMap<string, SaidLine>;
  people: Pick<People, "nameOf">;
  titles: ReadonlyMap<string, string>;
};

const moveNeedsOf = (
  step: Step,
  matterId: string,
  c: OwnerStepCardInputs
): ReturnType<typeof needsShownOf> => {
  // A place name `redact` would hide part of is not shown at all.
  const place = locationOf({ name: c.places?.get(step.ref) ?? null });
  const urls = place ? mapUrlsOf({ name: place }) : undefined;
  return needsShownOf(
    [
      ...amountNeedOf(step, c.payerOf?.(matterId)),
      ...(place
        ? [
            {
              kind: "place" as const,
              name: place.slice(0, 120),
              ...(urls && {
                appleMapsUrl: urls.apple,
                googleMapsUrl: urls.google,
              }),
            },
          ]
        : []),
    ],
    undefined,
    c.payWith
  );
};

const canStartMoveOf = (
  c: OwnerStepCardInputs,
  v: YourMoveInputs["matters"][number],
  move: NonNullable<
    ReturnType<typeof yourMovesOf> extends Map<string, infer M> ? M : never
  >,
  noStart: ReadonlySet<string>
): boolean =>
  // Automatic assignment takes only a running matter of his: a dormant one keeps its Start.
  !(move.isMoveHidden || move.isQuiet) &&
  c.heldByAgents !== null &&
  !move.held &&
  !noStart.has(v.id) &&
  !isOwnerPayment(c, v) &&
  !(c.isForAutomaticAssignment(v.id) && isOpenAndNotDormant(v));

/**
 * The your move cards: one per matter whose step is his (`yourMovesOf`), unless it is offered as a new matter
 * (`offered`: that card asks first, until its offer ends) or his Not now hides it; a hidden one (`isMoveHidden`) shows on
 * its matter's page only, a quiet one (`isQuiet`) at his inbox's bottom, neither with a Start; its step
 * as the question and `subject`, the matter's next step and what it waits on in its context, a `place` need from an
 * appointment read from its step, its `when` as the deadline; Mark step done closes the matter only after its last open step, Hand over starts one
 * on the matter (only while the agent service is readable, no agent holds it, he did not dismiss its offer and automatic assignment does
 * not take it), Not now hides it. Ranked by the matter's place in his ranking (`matterRank`), then `since`. Pure.
 */
export function ownerStepRequestsOf(
  c: OwnerStepCardInputs,
  offered: ReadonlyMap<string, unknown>
) {
  const moves = yourMovesOf(c);
  const ownerSteps = c.ownerSteps ?? [];
  // No Start on an owner step's card either: no matter to start on.
  const noStart = new Set([...c.dismissed, ...ownerSteps.map((v) => v.id)]);
  return [
    ...c.matters.map((v) => ({ matterIds: [v.id], v })),
    // An owner step rides on no matter.
    ...ownerSteps.map((v) => ({ matterIds: [], v })),
  ].flatMap(({ matterIds, v }) => {
    const move = moves.get(v.id);
    if (!move || offered.has(v.id)) {
      return [];
    }
    const { due, isBlocking, isMoveHidden, isQuiet, since, step } = move;
    const line = c.byId.get(step.ref);
    // An owner step rides on no matter: its to-do keys open nothing (`isOpenableRef`).
    const isHeld = matterIds.length > 0;
    const newest = newestStepOf(v.steps);
    const canStart = canStartMoveOf(c, v, move, noStart);
    const deadline = deadlineOf(due);
    const askAgainAt = effectiveAskAgainAtOf(
      step.askAgainAt ?? v.askAgainAt,
      deadline,
      clock()
    );
    const check: Omit<
      RequestForOwner,
      "cardVersion" | "confirm" | "lifeLinks" | "matter"
    > = {
      about: [],
      ...(askAgainAt === null ? {} : { askAgainAt }),
      asker: LIFE_ASKER,
      at: null,
      clips: [],
      context: contextOf(
        v.nextStep,
        lastMentionedOf(
          step,
          newest,
          newest && c.byId.get(newest.ref),
          c.titles,
          isHeld
        )
      ),
      deadline,
      draft: null,
      goal: v.goal?.text ?? v.name,
      group: "your move",
      [HOW_ASKED]: { isBlocking, isMoveHidden, isQuiet },
      kind: "your move",
      likelyPeople: [],
      links: [],
      needs: moveNeedsOf(step, v.id, c),
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: LIFE_OWNER_REQUESTS["your move"].options.filter(
        (o) => o.id !== "start" || canStart
      ),
      question: step.text,
      ref: `move:${v.id}/${step.ref}`,
      ridesOn: {
        matterIds,
        matters: matterIds.length,
        observations: 0,
        pages: 0,
      },
      said: line
        ? saidOfLine(line, c.people, c.titles)
        : saidOfQuote(step.quote, step.day),
      since: null,
      subject: step.ref,
      title: step.text,
    };
    const quote = stepQuoteOf({ ...step, isHeld }, c.people, line);
    return [
      {
        check,
        day: since,
        matter: matterIds[0],
        matterRank: c.matterRank?.get(v.id),
        quote,
      },
    ];
  });
}

/**
 * Life's own payment cards as his app reads them (his yes of 28 Nov 2026, SECURITY.md): a your move card with an
 * `amount` gets the payee's IBAN, exactly as written in its step's source (`sourceTextOf`, the message
 * and its files' lines, unredacted), when that holds exactly one (`parseIban`). Only on his app's reads (`read_pending_owner_requests`,
 * `read_matter`): never in the checks every other reader shares. Pure.
 */
export function withPayeeAccountsOf<
  C extends {
    kind: string;
    needs?: ReturnType<typeof needsShownOf>;
    subject: string | null;
  },
>(checks: readonly C[], sourceTextOf: (step: string) => string | undefined) {
  return checks.map((c) => {
    const needs = c.needs ?? [];
    const text =
      c.kind === "your move" && c.subject && amountOf(needs)
        ? sourceTextOf(c.subject)
        : undefined;
    const iban = text && parseIban(text);
    return iban
      ? {
          ...c,
          needs: [
            ...needsShownOf([
              { kind: "account", number: iban, scheme: "iban" },
            ]),
            ...needs,
          ],
        }
      : c;
  });
}
