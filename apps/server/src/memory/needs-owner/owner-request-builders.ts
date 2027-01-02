import { clock } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { settings } from "../../core/settings";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import {
  handoffSummaryOf,
  readComputerHandoffs,
} from "../asks/computer-handoff";
import { needsShownOf } from "../asks/needs";
import { OWNER } from "../identity/read-truth";
import { isClosingMatter } from "../matters/matter-events";
import { currentStepsOf, matterPeopleOf } from "../matters/matter-steps";
import { effectiveAskAgainAtOf } from "../owner-requests/later-time";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import { guessedOf } from "../pages/doubts";
import { atOrganizationAsksOf } from "../people/at-organization";
import { samePersonAsksOf } from "../people/same-person";
import { localDate } from "../time/zone-store";
import { quoteKeyOf } from "../units/unit-lines";
import { UNKNOWN } from "../units/units";
import type { Ctx, MatterId, Ranked } from "./owner-request-context";
import {
  keptBy,
  NO_SAID,
  ranked,
  ridesOn,
  ridingOf,
} from "./owner-request-context";
import {
  lineQuoteOf,
  saidOfLine,
  saidOfQuote,
  stepQuoteOf,
} from "./owner-request-sentences";
import { guessQuestionOf, ownerRequestAskOf } from "./person-asks";

/** Every closing matter with a closing ref, as the current log surfaces it. */
export function buildEndingRequests(c: Ctx): Ranked[] {
  return (c.heldMatter ?? []).flatMap((m) => {
    const closingRef = m.closingRefs?.[0]?.ref;
    if (
      !(
        typeof closingRef === "string" &&
        closingRef !== "" &&
        isClosingMatter(m)
      ) ||
      c.deleted.has(m.id)
    ) {
      return [];
    }
    const closingSource = sourcesOfMatter(m).find((s) => s.ref === closingRef);
    const quote = closingSource?.quote ?? titleOfMatter(m);
    const deadline = m.deadline ?? null;
    const askAgainAt = effectiveAskAgainAtOf(m.askAgainAt, deadline, clock());
    return [
      {
        check: {
          about: [],
          ...(askAgainAt === null ? {} : { askAgainAt }),
          asker: LIFE_ASKER,
          at: closingSource?.at ?? m.lastEventAt,
          clips: [],
          context: LIFE_OWNER_REQUESTS.ending.context,
          deadline,
          draft: null,
          goal: null,
          group: "ending" as const,
          kind: "ending" as const,
          likelyPeople: [],
          links: [],
          notSent: null,
          onMatters: [],
          onSilence: null,
          options: [...LIFE_OWNER_REQUESTS.ending.options],
          question: "Is this done?",
          ref: m.id,
          ridesOn: {
            matterIds: [m.id],
            matters: 1,
            observations: 0,
            pages: 0,
          },
          said: saidOfQuote(m.goal, null),
          since: saidOfQuote(quote, null),
          subject: null,
          // The row names what looks done; the card asks "Is this done?" (his ask of 5 Dec 2026).
          title: titleOfMatter(m),
        },
        day: closingSource?.at ?? m.lastEventAt,
        matter: m.id,
        quote: stepQuoteOf(
          {
            by: closingSource?.by,
            channel: closingSource?.channel,
            day: localDate(closingSource?.at ?? m.lastEventAt),
            quote,
            ref: closingRef,
          },
          c.people
        ),
        versionAct: { endingBasis: closingRef },
      },
    ];
  });
}

/** Each fix ask (`fixesOf`): what is broken and needs him, with only its own options. */
export function buildFixRequests(c: Ctx): Ranked[] {
  const handoffs = new Map(
    readComputerHandoffs().map((h) => [h.id, handoffSummaryOf(h)])
  );
  return (c.fixes ?? []).map((f) => {
    const needsAccess =
      f.options.includes("show-on-computer") || f.options.includes("run-check");
    const computerHandoff = needsAccess ? handoffs.get(f.ref) : undefined;
    return {
      check: {
        ...NO_SAID,
        about: [],
        asker: LIFE_ASKER,
        at: null,
        clips: [],
        ...(computerHandoff === undefined ? {} : { computerHandoff }),
        context: f.context,
        deadline: null,
        ...(needsAccess ? { doneSeenBy: "access" as const } : {}),
        draft: null,
        goal: null,
        group: "fix",
        kind: "fix",
        likelyPeople: [],
        ...(f.needs ? { needs: needsShownOf(f.needs) } : {}),
        links: [],
        notSent: null,
        onMatters: [],
        onSilence: null,
        options: LIFE_OWNER_REQUESTS.fix.options.filter((o) =>
          f.options.some((id) => id === o.id)
        ),
        question: f.question,
        ref: f.ref,
        ridesOn: { ...ridingOf([]), observations: 0, pages: 0 },
        subject: null,
        title: f.title,
      },
      day: c.today,
      ...(f.budgetMonthly === undefined
        ? {}
        : { versionAct: { budgetMonthly: f.budgetMonthly } }),
    };
  });
}

/** The asks about who someone is: a guessed person, a Contacts card or a name Life cannot place, a same person, an at organization. */
export function buildPersonRequests(c: Ctx): Ranked[] {
  const { people } = c;
  const mattersById = new Map(c.matters.map((m) => [m.id, m]));
  const byGuess = keptBy(c, (l) => guessedOf(l, people));
  const guessed = [
    ...new Map(people.inferred.map((p) => [p.id, p])).values(),
  ].flatMap((p) => {
    const ref = `person:${p.id}`;
    const lines = byGuess.get(ref) ?? [];
    // Asked only while an open matter rides on it (his choice of 5 Dec 2026); else Life goes by its guess unasked.
    const [matterId] = ridesOn(c, lines, [ref]).matterIds;
    const matter =
      typeof matterId === "string" && matterId !== ""
        ? mattersById.get(matterId)
        : undefined;
    // One ask per person: a guess folded into another is asked through the one it folds into.
    if (!(matter && people.isGuess(ref) && people.refOf(ref) === ref)) {
      return [];
    }
    // Drop evidence quotes whose unit is gone or whose quote no longer stands in its unit after deletions.
    // When all evidence of a guess is gone, skip the card (its name/relation may come from deleted words).
    const liveEvidence = p.evidence.filter(
      (e) =>
        !c.deleted.has(e.unit) &&
        !(c.deletedEvidence?.has(quoteKeyOf(e.unit, e.quote)) ?? false)
    );
    if (p.evidence.length > 0 && liveEvidence.length === 0) {
      return [];
    }
    // The message it rests on, shown whole (the phone translates it); none from a recording, whose quote is Life's summary.
    const message = liveEvidence
      .map((e) => ({ quote: e.quote, where: c.where.get(e.unit) }))
      .find((e) => e.where !== undefined && !e.where.isHeard);
    return ranked(
      c,
      "guessed person",
      {
        about: p.namesAndHandles,
        question: guessQuestionOf(
          p,
          message?.where?.channel,
          settings().memoryLanguage
        ),
        ref,
        said: message?.where
          ? {
              at: message.where.at,
              by: null,
              channel: message.where.channel,
              text: message.quote,
              to: null,
            }
          : null,
        // Who it may be instead (his "Someone else…" suggests them first): the people its matter is with.
        suggestedPeople: [
          ...new Set(
            [...matter.waitingOn, ...matter.owedTo, ...matter.with]
              .map((r) => people.refOf(r))
              .filter((r) => r !== ref)
          ),
        ].map(people.partyOf),
      },
      lines,
      [ref],
      null
    );
  });
  const byRef = keptBy(c, (l) =>
    [l.about ?? "", ...l.subjects].map((r) => people.refOf(r))
  );
  const cards = people.ambiguousCards.flatMap((a) => {
    // The people its name and handles say, named once: his answer is one of them.
    const handles = people.contacts.find((x) => x.id === a.card)?.handles ?? [];
    return ranked(
      c,
      "contacts card",
      {
        about: handles,
        likelyPeople: a.people.map(people.partyOf),
        ...ownerRequestAskOf(people.nameOf(a.card), handles),
        ref: a.card,
      },
      byRef.get(a.card) ?? [],
      [a.card],
      null
    );
  });
  const named = c.nameGroups.flatMap(
    ({ key, last: held, lines, names: as }) => {
      const read = c.nameContexts.get(key);
      return ranked(
        c,
        "name",
        {
          about: as,
          clips: read?.clips,
          likelyPeople: people.candidatesFor(as[0] ?? key).map(people.partyOf),
          question: `Who is "${as.join(" / ")}"?`,
          ref: `name:${key}`,
          said: read?.said ?? (held && saidOfLine(held, c.people, c.titles)),
        },
        lines,
        [],
        held ? lineQuoteOf(held.quote, people, held) : null
      );
    }
  );
  const same = samePersonAsksOf(people, c.samePersons).flatMap((a) =>
    ranked(c, "same person", a, a.linesOf(byRef), a.refs, null)
  );
  const at = atOrganizationAsksOf(people, c.atOrganizations).flatMap((a) =>
    ranked(c, "at organization", a, a.linesOf(byRef), a.refs, null)
  );
  return [...guessed, ...cards, ...same, ...at, ...named];
}

/**
 * Everyone a step's record names: its observation's speaker and subjects, or who sent the message it was made from
 * (`by`, a stranger too, whom the matter's `people` never holds). Undefined when Life can't list them: an episode, an
 * observation that doesn't show, or a voice turn, a unit or a message with no sender kept.
 */
const namedInStepOf = (
  { by, kind, ref }: MatterId["steps"][number],
  lines: Ctx["byId"]
) => {
  const line = lines.get(ref);
  if (line) {
    return [line.speaker, ...line.subjects].filter(
      (r) => r.startsWith("person:") || r.startsWith(UNKNOWN)
    );
  }
  if (by !== undefined) {
    return [by];
  }
  // A to-do item and a ledger entry name no one.
  return kind === "todo_item" || kind === "ledger" ? [] : undefined;
};

/**
 * The one person or organization a matter is with, besides him; undefined when several, none, not known by Life, or
 * only a guess. A matter's roles keep one person a step, so everyone its current steps name counts too (all its
 * steps once each has ended, as on a closing matter).
 */
export const onlyPartyOf = (m: MatterId, { byId, people }: Ctx) => {
  const current = currentStepsOf(m.steps);
  const named = (current.length > 0 ? current : m.steps).map((s) =>
    namedInStepOf(s, byId)
  );
  if (named.includes(undefined)) {
    return undefined;
  }
  const refs = new Set(
    [...matterPeopleOf(m), ...named.flatMap((r) => r ?? [])].map((ref) =>
      people.refOf(ref)
    )
  );
  refs.delete(OWNER);
  const [ref] = refs;
  return refs.size !== 1 ||
    ref === undefined ||
    ref.startsWith(UNKNOWN) ||
    people.isGuess(ref)
    ? undefined
    : people.partyOf(ref);
};
