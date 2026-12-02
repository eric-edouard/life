import { daysBefore } from "../core/clock";
import { LIFE_ASKER } from "../core/names";
import { parseIban } from "../core/redact";
import type { PayWith } from "../core/settings";
import { isoDate } from "../records/fields";
import { readAppointments } from "./appointments";
import { locationOf, mapUrlsOf } from "./calendar-events";
import { literalOf, type Quote } from "./check-quotes";
import { saidOfLine, saidOfQuote, whereOf } from "./check-sentences";
import { askOfStep, HOW_ASKED, type StepReading } from "./check-urgency";
import { plain } from "./doubts";
import { type AgentHold, isHeldOf } from "./held-matters";
import { type Check, LIFE_CHECKS } from "./life-checks";
import { dismissedIdsOf } from "./matter-pins";
import {
  isRunning,
  type MatterStepNow,
  type MatterView,
  matterFinderOf,
  nextStepNow,
  OWED_BY_HIM,
} from "./matter-read";
import { amountOf, type Need, needsShownOf, parseAmount } from "./needs";
import type { People } from "./who";
import { dayStart, zoneNow } from "./zones";

// "Your move" (his yes of 21 Nov 2026): a matter's open step that is his stays asked, dormant or stuck, until it ended
// (its evidence) or his word: done, dropped, his Later on it (`deferred`, any check's), or handed to an agent that can
// work on it. Its age never hides it; only his words, or its being someone else's or his own work done elsewhere, put it
// on its matter's page alone, and never a promise, a date or money without his words (`askOfStep`, his words of
// 28 Nov 2026). A check of Life's like the others (`checks.ts`), worked out when read.

/** The day a step is due: its `when` as a whole date (never a yearly one), past or ahead; none otherwise. */
const dueOf = (when?: string) =>
  when && isoDate.safeParse(when).success ? when : undefined;

type MoveStep = Pick<MatterStepNow, "at" | "day" | "kind" | "when" | "with">;

/** The step readings as the cards and the hand-out read them now (`readStepReadings`), with his day. */
export interface StepReadings {
  /** Unified attention-store move-hiding gate (`attentionMoveHiddenOf`): overrides legacy `stepReadings` when set. */
  isAttentionHidden?: (matter: string) => boolean;
  /** A step's reading (`step-readings.ts`), by its matter's id; none: not read yet (then only its due day counts). */
  stepReadingOf?: (matter: string, s: Step) => StepReading | undefined;
  today: string;
  /** The ids of his `what-to-ask` instructions in force on a step, by its matter's id. */
  whatToAskOf?: (matter: string, s: Step) => ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/** How each of matter `matter`'s steps is asked (`askOfStep`) over `c`'s readings. Pure. */
const askOf =
  (c: StepReadings, matter: string) =>
  (s: Step & MoveStep, due: string | undefined) => {
    const base = askOfStep(
      c.stepReadingOf?.(matter, s),
      {
        due,
        first: s.day,
        isPromiseToPerson: s.kind === "promise" && Boolean(s.with),
      },
      c.whatToAskOf?.(matter, s) ?? NONE,
      c.today
    );
    if (!c.isAttentionHidden) {
      return base;
    }
    const isMoveHidden = c.isAttentionHidden(matter);
    return {
      ...base,
      isBlocking: !isMoveHidden && base.isBlocking,
      isMoveHidden,
    };
  };

/**
 * His step on a matter, what its card shows: of its open steps he owes (`OWED_BY_HIM`), one asked before one hidden
 * (`ask`), then the one due first (`dueOf`: a missed day comes first), else the newest; none when nothing is his to do,
 * with how it is asked, `due` and `since` (the day of the oldest of them: how long the matter has waited on him). Pure.
 */
export function yourMoveOf<S extends MoveStep>(
  v: { openSteps: readonly S[] },
  ask: (s: S, due: string | undefined) => ReturnType<typeof askOfStep>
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

/** Whether matter `v`'s card shows a hidden step (`yourMoveOf`: every step he owes on it is hidden): the hand-out's `move_hidden`. Pure. */
export const isMoveHiddenOf =
  (c: StepReadings) =>
  (v: { id: string; openSteps?: readonly (Step & MoveStep)[] }) =>
    Boolean(
      yourMoveOf({ openSteps: v.openSteps ?? [] }, askOf(c, v.id))?.isMoveHidden
    );

/** The steps the open matters' cards show (`yourMoveOf`): whose sentences the checks read. Pure. */
export const yourMoveStepsOf = (
  matters: readonly {
    id: string;
    open: boolean;
    openSteps: Step[];
  }[],
  c: StepReadings
) =>
  matters.flatMap((v) =>
    v.open ? (yourMoveOf(v, askOf(c, v.id))?.step.ref ?? []) : []
  );

/** The place each observation an appointment was read from is at, by the observation's id; one at two places has none. Pure. */
export function placesOf(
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

/** The places of the night's appointments (`placesOf`). */
export const readPlaces = () =>
  placesOf(readAppointments()?.appointments ?? []);

type Step = Pick<
  MatterStepNow,
  "at" | "day" | "kind" | "quote" | "ref" | "text" | "when" | "with"
>;

/** What the cards are worked out from: a part of the checks' inputs (`CheckInputs`). */
export interface YourMoveInputs extends StepReadings {
  decisions: readonly { matter?: string; question: string; subject?: string }[];
  /** The matters he dismissed as new matter offers, as pinned steps: no Start on their card either. */
  dismissed: readonly (readonly string[])[];
  heldByAgents: readonly AgentHold[] | null;
  /** Whether the hand-out takes a matter: then no Start on its card (as for the new matter offer). */
  isForHandOut: (matter: string) => boolean;
  isParked: (matter: string) => boolean;
  /** Each open matter's place in his ranking (`rankedMattersOf`, as `read_matters` orders), by id: the order of the cards. */
  matterRank?: ReadonlyMap<string, number>;
  matters: readonly (Pick<
    MatterView,
    "goal" | "id" | "name" | "nextStep" | "open" | "status"
  > & {
    important?: boolean;
    /** Its open steps (`MatterView.openSteps`); none: no card. */
    openSteps?: Step[];
    steps: Pick<MatterStepNow, "at" | "day" | "ref">[];
  })[];
  /** Who pays a matter's steps when not him: the project it shows under (`project:<id>`, `projectOf`), else none. */
  payerOf?: (matter: string) => string | undefined;
  /** The apps he pays with (`payments.payWith`): a step naming an amount shows his app for it (`needsShownOf`). */
  payWith?: PayWith;
  /** The places of appointments by the observation they were read from (`readPlaces`). */
  places?: ReadonlyMap<string, string>;
}

/**
 * Each open matter whose step is his, by id: it has one (`yourMoveOf`), no open decision is on it (an agent's card
 * already asks him), its project is not parked (his own word), and no active agent's open assignment holds it (one that
 * can work on it now: a stopped agent's, or any while the desk is off, holds nothing here), or its agent waits on him
 * (`wait_owner`). A closed try holds nothing here (`isHeldOf`'s rule for the hand-out stays its own).
 * `held`: any open assignment holds it (then no Start); `isMoveHidden` and `isBlocking`: how its step is asked
 * (`askOfStep`, worked out here once per card). Pure.
 */
export function yourMovesOf(c: YourMoveInputs) {
  const open = (c.heldByAgents ?? []).filter((h) => h.closedAt === null);
  const isHeld = isHeldOf(open);
  const isWorkedOn = isHeldOf(open.filter((h) => h.status === "active"));
  return new Map(
    c.matters.flatMap((v) => {
      const move = v.open
        ? yourMoveOf({ openSteps: v.openSteps ?? [] }, askOf(c, v.id))
        : undefined;
      const next = nextStepNow(v, c.decisions);
      const held = Boolean(isHeld(v));
      return move &&
        next?.kind !== "wait_decision" &&
        !c.decisions.some((d) => d.matter === v.id) &&
        !c.isParked(v.id) &&
        (!isWorkedOn(v) || next?.kind === "wait_owner")
        ? [[v.id, { held, ...move }] as const]
        : [];
    })
  );
}

/** The last instant of the local day his step is due (`dueOf`), as a deadline; none when it has no due day. */
const deadlineOf = (due?: string) =>
  due
    ? new Date(
        dayStart(daysBefore(due, -1), zoneNow()).getTime() - 1
      ).toISOString()
    : null;

const FULL_STOP = /\.$/;

/** What the card says beside its step: what the matter also waits on, else Life's next step when it is not the step itself. */
function contextOf(
  next: { text: string; waitsOn?: string } | undefined,
  step: string
) {
  const base = LIFE_CHECKS["your move"].context;
  if (next?.waitsOn) {
    return `${base} Also waiting on: ${literalOf(next.waitsOn)}.`;
  }
  return next && next.text !== step
    ? `${base} Next step: ${literalOf(next.text.replace(FULL_STOP, ""))}.`
    : base;
}

type SaidLine = Parameters<typeof saidOfLine>[0];

/** A step naming one amount (`parseAmount`, its text, else its quote) is a payment: its `amount` need, with its matter's payer. */
const amountNeedOf = (
  step: Pick<Step, "quote" | "text">,
  payer: string | undefined
): Need[] => {
  const amount = parseAmount(step.text) ?? parseAmount(step.quote);
  return amount ? [{ ...amount, ...(payer && { payer }) }] : [];
};

/**
 * The your move cards: one per matter whose step is his (`yourMovesOf`), unless it is offered as a new matter
 * (`offered`: that card asks first, until its offer ends) or his Not now hides it; a hidden one (`isMoveHidden`) shows on
 * its matter's page only, with no Start; its step
 * as the question and `subject`, the matter's next step and what it waits on in its context, a `place` need from an
 * appointment read from its step, its `when` as the deadline; Mark as done ends its matter, Hand over starts one
 * on the matter (only while the desk is readable, no agent holds it, he did not dismiss its offer and the hand-out does
 * not take it), Not now hides it. Ranked by the matter's place in his ranking (`matterRank`), then `since`. Pure.
 */
export function yourMoveChecksOf(
  c: YourMoveInputs & {
    byId: ReadonlyMap<string, SaidLine>;
    people: Pick<People, "nameOf">;
    titles: ReadonlyMap<string, string>;
  },
  offered: ReadonlyMap<string, unknown>
) {
  const moves = yourMovesOf(c);
  const dismissed = dismissedIdsOf(matterFinderOf(c.matters), c.dismissed);
  return c.matters.flatMap((v) => {
    const move = moves.get(v.id);
    if (!move || offered.has(v.id)) {
      return [];
    }
    const { due, held, isBlocking, isMoveHidden, since, step } = move;
    const line = c.byId.get(step.ref);
    // A place name `redact` would hide part of is not shown at all.
    const place = locationOf({ name: c.places?.get(step.ref) ?? null });
    const urls = place ? mapUrlsOf({ name: place }) : undefined;
    // The hand-out takes only a running matter of his: a dormant one keeps its Start.
    const canStart =
      !isMoveHidden &&
      c.heldByAgents !== null &&
      !held &&
      !dismissed.has(v.id) &&
      !(c.isForHandOut(v.id) && isRunning(v));
    const check: Omit<Check, "confirm" | "lifeLinks" | "matter"> = {
      about: [],
      asker: LIFE_ASKER,
      at: null,
      clips: [],
      context: contextOf(v.nextStep, step.text),
      deadline: deadlineOf(due),
      draft: null,
      goal: v.goal?.text ?? v.name,
      group: "your move",
      [HOW_ASKED]: { isBlocking, isMoveHidden },
      kind: "your move",
      likelyPeople: [],
      links: [],
      needs: needsShownOf(
        [
          ...amountNeedOf(step, c.payerOf?.(v.id)),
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
      ),
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: LIFE_CHECKS["your move"].options.filter(
        (o) => o.id !== "start" || canStart
      ),
      question: step.text,
      ref: `move:${v.id}/${step.ref}`,
      ridesOn: { matterIds: [v.id], matters: 1, observations: 0, pages: 0 },
      said: line
        ? saidOfLine(line, c.people, c.titles)
        : saidOfQuote(step.quote, step.day),
      since: null,
      subject: step.ref,
      title: v.name,
    };
    const quote: Quote = {
      text: step.quote,
      unit: line?.unit,
      where: line ? whereOf(line) : plain(step.day),
    };
    return [
      {
        check,
        day: since,
        matter: v.id,
        matterRank: c.matterRank?.get(v.id),
        quote,
      },
    ];
  });
}

/**
 * Life's own payment cards as his app reads them (his yes of 28 Nov 2026, SECURITY.md): a your move card with an
 * `amount` gets the payee's IBAN, exactly as written in its step's source (`sourceTextOf`, the message
 * and its files' lines, unredacted), when that holds exactly one (`parseIban`). Only on his app's reads (`read_inbox`,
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
