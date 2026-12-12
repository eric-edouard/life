import { BoundedCache } from "../../core/cached";
import { clock, realTime } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { pushIdOf } from "../../core/push-id";
import { secretIn } from "../../core/secret";
import { settings } from "../../core/settings";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import { readContactStores } from "../../sources/contacts/contacts";
import { readNamingQueue } from "../../sources/voice-server/voice-server-speakers";
import { readAccessStatuses } from "../asks/access";
import { needsShownOf } from "../asks/needs";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { readIconPicks, withIconPicks } from "../ledger/icon-picks";
import { isClosingMatter } from "../matters/matter-events";
import { readDismissedMatterIds } from "../matters/matter-index-reads";
import { waitingIdsOf } from "../matters/matter-list";
import { isAwaitingHisWord, matterFinderOf } from "../matters/matter-steps";
import { matterBookStampOf } from "../matters/matters";
import { guessedOf, plain } from "../pages/doubts";
import { projectOf } from "../pages/situation-parts";
import {
  atOrganizationAsksOf,
  atOrganizationPairOf,
} from "../people/at-organization";
import { withNetworkIdentities } from "../people/network-identity";
import { samePersonAsksOf, samePersonPairOf } from "../people/same-person";
import { decisionSubjectOf } from "../people/voice-guesses";
import type { OpeningPart } from "../reads/opening-part";
import { inboxOrderOf, openingPartOf } from "../reads/opening-part";
import { rankContextOf, rankedMattersOf } from "../reads/read-open-items";
import { ownerStepRequestsOf } from "../reads/your-move";
import { shownCardOf } from "../refs/refs";
import { isLocked } from "../store/memory-lock";
import { dayNow, localDate } from "../time/zone-store";
import { fixingOf, withComplaintFields } from "./complaint-owner-requests";
import { withDraftConfirms } from "./draft-ask";
import type { Fix, MonthBudget } from "./fix-owner-requests";
import { fixesNow } from "./fix-owner-requests";
import type {
  Ctx,
  MatterId,
  Ranked,
  RequestInputs,
} from "./owner-request-context";
import {
  closingStepsForVersion,
  ctxOf,
  keptBy,
  NO_SAID,
  ranked,
  ridesOn,
  ridingOf,
} from "./owner-request-context";
import type { BaseProjection } from "./owner-request-poll-slices";
import {
  CHECKS_READ,
  readBaseScoped,
  readContactsScoped,
  readVoicesScoped,
} from "./owner-request-poll-slices";
import { literalOf, withQuoteOf } from "./owner-request-quotes";
import {
  lineQuoteOf,
  saidOfLine,
  saidOfQuote,
  stepQuoteOf,
} from "./owner-request-sentences";
import { cardVersionOf } from "./owner-request-version";
import { guessQuestionOf, ownerRequestAskOf } from "./person-asks";
import type {
  HeldRead,
  RequestForOwner,
  RequestForOwnerKind,
  RequestHoldersById,
  RequestMatterSummary,
} from "./requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "./requests-for-owner";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { isHiddenByDeletion } from "./submitted-request-state";
import {
  agentQuestionCheckOf,
  doneSeenVersionOf,
} from "./submitted-request-summary";
import { isOnMatter, readOpenSubmittedRequests } from "./submitted-requests";
import { voiceConfirmationsOf } from "./voice-owner-requests";

// The checks: everything waiting on his word, in one shape, with no limit: a guess of Life's his word would settle,
// shown with its evidence while something rides on it (Life uses its guess meanwhile), a decision an agent asks, or a
// new matter Life offers an agent for. Derived when read, never stored: his answer (`answerRequestForOwner`) goes to its kind's own
// store: a correction, a fact-check answer, the decision's answer, the voice server's naming queue, or the agent service (a Start).

/** Each kind of check, from what is stored. A new kind (a voice, a tie, an appointment, a line with a doubt of its own) is one more entry. */
const BUILDERS: Record<RequestForOwnerKind, (c: Ctx) => Ranked[]> = {
  /** Every open decision, but one he deleted what it rests on (`deletionsOf`: its own ref or its step); one on a matter step leaves once the matters holding it have all ended (a step no matter holds now, after a re-group, keeps it). */
  "agent question": (c) => {
    const access = readAccessStatuses();
    return c.decisions
      .filter(
        (d) =>
          !isHiddenByDeletion(c.deleted, d) &&
          (!isOnMatter(d.subject) ||
            c.mattersByStep.has(d.subject) ||
            !c.matterSteps.has(d.subject))
      )
      .map((d) => {
        const doneSeen = doneSeenVersionOf(d);
        return {
          check: agentQuestionCheckOf(
            d,
            access,
            c.payWith,
            isOnMatter(d.subject) ? c.mattersByStep.get(d.subject) : []
          ),
          day: d.at,
          matter: d.matter,
          ...(doneSeen ? { versionAct: { doneSeen } } : {}),
        };
      });
  },
  /** Every closing matter with a closing ref, as the current log surfaces it. */
  ending: (c) => [
    ...(c.heldMatter ?? []).flatMap((m) => {
      const closingRef = m.closingRefs?.[0]?.ref;
      if (!(closingRef && isClosingMatter(m)) || c.deleted.has(m.id)) {
        return [];
      }
      const closingSource = sourcesOfMatter(m).find(
        (s) => s.ref === closingRef
      );
      const quote = closingSource?.quote ?? titleOfMatter(m);
      return [
        {
          basis: closingRef,
          check: {
            about: [],
            asker: LIFE_ASKER,
            at: closingSource?.at ?? m.lastEventAt,
            clips: [],
            context: LIFE_OWNER_REQUESTS.ending.context,
            deadline: null,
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
              isHeld: true,
              quote,
              ref: closingRef,
            },
            c.people
          ),
          versionAct: { endingBasis: closingRef },
        },
      ];
    }),
  ],
  /** Each fix ask (`fixesOf`): what is broken and needs him, with only its own options. */
  fix: (c) =>
    (c.fixes ?? []).map((f) => ({
      check: {
        ...NO_SAID,
        about: [],
        asker: LIFE_ASKER,
        at: null,
        clips: [],
        context: f.context,
        deadline: null,
        ...(f.options.includes("mac") ? { doneSeenBy: "access" as const } : {}),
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
          (f.options as readonly string[]).includes(o.id)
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
    })),
  /** Each new matter offer (`newMatterOffersOf`). No deadline: it never outranks an agent's decision; on silence nothing starts and it leaves after its last day. */
  "new matter": (c) =>
    c.matters.flatMap((v) => {
      const [first] = v.steps;
      const { lastDay, next } = c.offered.get(v.id) ?? {};
      const firstLine = first && c.byId.get(first.ref);
      return first && lastDay && next && v.goal
        ? [
            {
              check: {
                ...NO_SAID,
                about: [],
                asker: LIFE_ASKER,
                at: null,
                clips: [],
                context: `${LIFE_OWNER_REQUESTS["new matter"].context} Next step: ${literalOf(next.text)}. Asked until ${plain(lastDay)}.`,
                deadline: null,
                draft: null,
                goal: v.goal.text,
                group: "new matter",
                kind: "new matter",
                likelyPeople: [],
                links: [],
                notSent: null,
                onMatters: [],
                // Nothing starts on silence: no option is taken.
                onSilence: null,
                options: [...LIFE_OWNER_REQUESTS["new matter"].options],
                question: "Start an agent on this?",
                ref: v.id,
                ridesOn: { ...ridingOf([v]), observations: 0, pages: 0 },
                said: firstLine
                  ? saidOfLine(firstLine, c.people, c.titles)
                  : saidOfQuote(first.quote, first.day),
                subject: null,
                title: `${LIFE_OWNER_REQUESTS["new matter"].title}: ${v.name}`,
              },
              day: first.day,
              quote: stepQuoteOf(
                { ...first, isHeld: true },
                c.people,
                firstLine
              ),
            },
          ]
        : [];
    }),
  /** The asks about who someone is: a guessed person, a Contacts card or a name Life cannot place, a same person, an at organization. */
  person: (c) => {
    const { people } = c;
    const byGuess = keptBy(c, (l) => guessedOf(l, people));
    const guessed = [
      ...new Map(people.inferred.map((p) => [p.id, p])).values(),
    ].flatMap((p) => {
      const ref = `person:${p.id}`;
      const lines = byGuess.get(ref) ?? [];
      // Asked only while an open matter rides on it (his choice of 5 Dec 2026); else Life goes by its guess unasked.
      const [matterId] = ridesOn(c, lines, [ref]).matterIds;
      const matter = c.matters.find((m) => m.id === matterId);
      // One ask per person: a guess folded into another is asked through the one it folds into.
      if (!(matter && people.isGuess(ref) && people.refOf(ref) === ref)) {
        return [];
      }
      // The message it rests on, shown whole (the phone translates it); none from a recording, whose quote is Life's summary.
      const message = p.evidence
        .map((e) => ({ quote: e.quote, where: c.where.get(e.unit) }))
        .find((e) => e.where && !e.where.isHeard);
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
      const handles =
        people.contacts.find((x) => x.id === a.card)?.handles ?? [];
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
            likelyPeople: people
              .candidatesFor(as[0] ?? key)
              .map(people.partyOf),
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
  },
  voice: (c) => voiceConfirmationsOf(c.people, c.voices),
  "your move": (c) => ownerStepRequestsOf(c, c.offered),
};

/** The subjects (`decisionSubjectOf`) of Life's own questions he said are not worth asking (`decision-dismissed`): never asked again, a voice group's after a new recording too. */
const readDismissedChecks = () =>
  new Set(
    readCorrections().flatMap((c) =>
      c.kind === "decision-dismissed" ? [decisionSubjectOf(c.ref)] : []
    )
  );

export const requestsForOwnerOf = (
  inputs: RequestInputs
): RequestForOwner[] => {
  const c = ctxOf(inputs);
  const matterOf = matterFinderOf(inputs.matters);
  const byId = new Map(inputs.matters.map((m) => [m.id, m]));
  const cardMatterOf = (m?: MatterId): RequestMatterSummary | undefined =>
    m && { id: m.id, important: m.important || undefined, name: m.name };
  const found = inboxOrderOf(
    Object.values(BUILDERS)
      .flatMap((build) => build(c))
      // One of Life's own questions he dismissed is never asked again.
      .filter(
        ({ check }) => !inputs.dismissedChecks.has(decisionSubjectOf(check.ref))
      )
      .map(
        ({
          basis,
          check,
          day,
          matter: pick,
          quote,
          matterRank,
          versionAct,
        }) => {
          const context = withQuoteOf(
            check.context,
            (id) => inputs.where.has(id),
            quote
          );
          const resolvedMatter =
            cardMatterOf(matterOf([check.subject ?? check.ref], pick)) ?? null;
          const closingSteps = closingStepsForVersion(
            {
              group: check.group,
              matter: pick ?? resolvedMatter?.id,
              options: check.options,
              subject: check.subject,
            },
            inputs.matters,
            inputs.ownerSteps
          );
          const shown = shownCardOf({ ...check, context });
          const card = {
            ...shown,
            cardVersion: cardVersionOf(shown, {
              ...versionAct,
              ...(closingSteps === undefined ? {} : { closingSteps }),
            }),
            matter: resolvedMatter,
            onMatters: check.ridesOn.matterIds.flatMap(
              (id) => cardMatterOf(byId.get(id)) ?? []
            ),
          };
          return {
            ...withComplaintFields(card, inputs.fixing, basis, quote?.text),
            day,
            matterRank,
          };
        }
      ),
    // A deadline from today on still ranks: one passed before today no longer does.
    new Date(c.today)
  ).map(({ day: _, matterRank: __, ...check }) => check);
  return withDraftConfirms(found, c.people);
};

/** Checks in the order they were asked, the newest last (a matter's thread stacks them so); Life's own guesses, never asked (`at` null), after. */
export const byAsked = (
  a: Pick<RequestForOwner, "at">,
  b: Pick<RequestForOwner, "at">
) =>
  Number(a.at === null) - Number(b.at === null) ||
  (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0);

/** The checks about matter `id`: every kind, open matters they ride on and the one holding their subject (an ending is about a matter that reads probably done). */
export const requestsOnMatterOf = <
  C extends Pick<RequestForOwner, "matter" | "ridesOn">,
>(
  list: readonly C[],
  id: string
) =>
  list.filter((c) => c.matter?.id === id || c.ridesOn.matterIds.includes(id));

/** The people and organizations a check is about: who it may be (`likelyPeople`, never a guess's `suggestedPeople`), and the person refs its `ref` and
 * `subject` name (a guessed person's own ref, the pair a same person or an at organization card joins, the person a voice is guessed to be). Pure. */
type CheckParties = Pick<RequestForOwner, "likelyPeople" | "ref" | "subject">;
const partiesOf = (c: CheckParties) =>
  [
    ...c.likelyPeople.map((p) => p.ref),
    c.ref,
    c.subject ?? "",
    ...Object.values(samePersonPairOf(c.ref)),
    ...Object.values(atOrganizationPairOf(c.ref)),
  ].filter((r) => r.startsWith("person:"));

/**
 * The open checks on no matter (`matter` null; one on a matter reaches its people through the matter's row), by each
 * party they are about now (`partiesOf`, folded by `canon`): a person's or an organization's read lists them, and their
 * row's `needsYou` counts them. Pure.
 */
export function requestsWithoutMatterByPartyOf<
  C extends CheckParties & Pick<RequestForOwner, "matter">,
>(list: readonly C[], canon: (ref: string) => string) {
  const by = new Map<string, C[]>();
  for (const c of list.filter((x) => !x.matter)) {
    for (const ref of new Set(partiesOf(c).map(canon))) {
      by.set(ref, [...(by.get(ref) ?? []), c]);
    }
  }
  return by;
}

/** A check as the inbox lists it: with its `pushId` and its `openingPart`. */
export type InboxRequestForOwner = RequestForOwner & {
  openingPart: OpeningPart | null;
  pushId: string;
};

const LOCKED_READ_MS = 5000;
let lockedSeq = 0;

const inboxCache = new BoundedCache<
  string,
  {
    list: Promise<InboxRequestForOwner[]>;
    lockedAt?: number;
    lockedKey?: string;
    waitingKey: string;
  }
>(4);

const checksKeyOf = (
  held: HeldRead | null,
  voices: RequestInputs["voices"],
  decisions: readonly SubmittedRequestForOwner[],
  holders: RequestHoldersById,
  fixes: readonly Fix[],
  contactStores: readonly string[]
) =>
  JSON.stringify([
    // The question too: a PIN Life got for a sign-in changes it under the same ref; budgetMonthly changes fix:budget's cardVersion.
    fixes.map((f) => [f.ref, f.question, f.budgetMonthly]),
    // His Contacts, which the at organization cards read (`readAtOrganizationPairs`).
    matterBookStampOf([...CHECKS_READ, ...contactStores]),
    dayNow(),
    decisions.map((d) => [d.id, d.revision?.at ?? "", d.draft?.text ?? ""]),
    held && [held.stamp, holders],
    voices,
  ]);

/** What waits on his word now, over scoped projections (`voices`, `base`, `contacts`, `inbox`), and its deterministic `key` (while locked, refreshed every `LOCKED_READ_MS` under a monotonic `#lock-` key). */
export async function ownerRequestsAndKeyNow(
  held: HeldRead | null,
  budget?: MonthBudget,
  clockOpts?: { isLocked?: () => boolean; nowMs?: () => number }
) {
  const today = dayNow();
  const fixes = fixesNow(budget, today);
  const voices = await readVoicesScoped(await readNamingQueue());
  const decisions = readOpenSubmittedRequests();
  const holders = held?.cardHolders?.(decisions) ?? {};
  const contactStores = readContactStores();
  const key = checksKeyOf(
    held,
    voices,
    decisions,
    holders,
    fixes,
    contactStores
  );
  const isLockedNow = (clockOpts?.isLocked ?? isLocked)();
  const now = (clockOpts?.nowMs ?? realTime)();
  const hit = inboxCache.get(key);
  const needsForceRefresh = isLockedNow
    ? !hit || hit.lockedAt === undefined || now - hit.lockedAt >= LOCKED_READ_MS
    : hit?.lockedAt !== undefined;
  const base = await readBaseScoped(today, needsForceRefresh);
  const waiting = waitingIdsOf(base.storedMatters, clock());
  const waitingKey = [...waiting].sort().join(",");
  const baseKey = waitingKey ? `${key}#${waitingKey}` : key;
  if (
    hit &&
    hit.waitingKey === waitingKey &&
    (isLockedNow
      ? hit.lockedAt !== undefined &&
        hit.lockedKey !== undefined &&
        now - hit.lockedAt < LOCKED_READ_MS
      : hit.lockedAt === undefined)
  ) {
    return {
      checks: await hit.list,
      key: isLockedNow ? (hit.lockedKey as string) : baseKey,
    };
  }
  const list = readChecks(
    base,
    waiting,
    held,
    voices,
    decisions.map((d) => ({ ...d, ...holders[d.id] })),
    decisions,
    fixes,
    contactStores
  );
  if (isLockedNow) {
    lockedSeq += 1;
    const lockedKey = `${baseKey}#lock-${lockedSeq}`;
    inboxCache.set(key, { list, lockedAt: now, lockedKey, waitingKey });
    list.catch(() => {
      if (inboxCache.get(key)?.list === list) {
        inboxCache.delete(key);
      }
    });
    return { checks: await list, key: lockedKey };
  }
  inboxCache.set(key, { list, waitingKey });
  list.catch(() => {
    if (inboxCache.get(key)?.list === list) {
      inboxCache.delete(key);
    }
  });
  return { checks: await list, key: baseKey };
}

/** What waits on his word now (`ownerRequestsAndKeyNow`), without its key. */
export const readRequestsForOwner = async (
  held: HeldRead | null,
  budget?: MonthBudget
) => (await ownerRequestsAndKeyNow(held, budget)).checks;

async function readChecks(
  base: BaseProjection,
  waiting: ReadonlySet<string>,
  held: HeldRead | null,
  voices: RequestInputs["voices"],
  decisions: RequestInputs["decisions"],
  openCards: SubmittedRequestForOwner[],
  fixes: readonly Fix[],
  contactStores: readonly string[]
): Promise<InboxRequestForOwner[]> {
  const {
    ask,
    forHandOut,
    kept,
    lines,
    matters,
    nameContexts,
    nameGroups,
    owned,
    ownerSteps,
    paged,
    parked,
    people,
    places,
    samePersons,
    storedMatters,
    titles,
    today,
    where,
  } = base;
  const key = secretIn("pushIdKey");
  const checks = requestsForOwnerOf({
    ...ask,
    atOrganizations: readContactsScoped(people, contactStores),
    decisions,
    deleted: deletionsNow().refs,
    dismissed: readDismissedMatterIds(),
    dismissedChecks: readDismissedChecks(),
    fixes,
    fixing: fixingOf(held?.complaints?.(openCards) ?? []),
    heldByAgents: held?.read() ?? null,
    heldMatter: storedMatters.filter(
      (m) =>
        isClosingMatter(m) &&
        (m.closingRefs?.length ?? 0) > 0 &&
        Boolean(m.closingAskedAt)
    ),
    isForHandOut: (id) => forHandOut.has(id),
    isOwnerHolding: (id) => owned.has(id),
    isParked: (id) => parked.has(id),
    isWaiting: (id) => waiting.has(id),
    kept,
    lines,
    matterRank: new Map(
      rankedMattersOf(matters.filter(isAwaitingHisWord), people.nameOf, today, {
        ...rankContextOf(people),
        decisions,
      }).map((v, i) => [v.id, i])
    ),
    matters,
    nameContexts,
    nameGroups,
    ownerSteps,
    paged,
    payerOf: (id) => {
      const matter = matters.find((v) => v.id === id);
      const project = matter && projectOf(people.truth)(matter);
      return project && `project:${project.id}`;
    },
    payWith: settings().payments?.payWith,
    people,
    places,
    samePersons,
    titles,
    voices,
    where,
  });
  return inboxRequestsForOwnerOf(
    await withNetworkIdentities(withIconPicks(checks, readIconPicks()), people),
    key
  );
}

/** The inbox's cards as finally shown (their network identities attached): with their push ids and opening part. */
export const inboxRequestsForOwnerOf = (
  identified: readonly RequestForOwner[],
  key: string
) =>
  identified.map((c) => ({
    ...c,
    contactsCard: c.contactsCard ?? null,
    openingPart: openingPartOf(c),
    pushId: pushIdOf(c.ref, key),
  }));
