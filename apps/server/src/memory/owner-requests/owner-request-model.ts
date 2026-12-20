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
import {
  desktopSurfaceOf,
  handoffSummaryOf,
  readComputerHandoffs,
} from "../asks/computer-handoff";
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
import { requestSubjectOf } from "../people/voice-guesses";
import type { OpeningPart } from "../reads/opening-part";
import { inboxOrderOf, openingPartOf } from "../reads/opening-part";
import { rankContextOf, rankedMattersOf } from "../reads/read-open-items";
import { ownerStepRequestsOf } from "../reads/your-move";
import { shownCardOf } from "../refs/refs";
import { isLocked } from "../store/memory-lock";
import { dayNow, localDate } from "../time/zone-store";
import { withDraftConfirms } from "./draft-ask";
import type { Fix, MonthBudget } from "./fix-owner-requests";
import { fixesNow } from "./fix-owner-requests";
import { effectiveAskAgainAtOf } from "./later-time";
import type {
  Ctx,
  MatterId,
  Ranked,
  RequestInputs,
} from "./owner-request-context";
import {
  ctxOf,
  keptBy,
  NO_SAID,
  optionClosuresLookupOf,
  ranked,
  ridesOn,
  ridingOf,
  versionClosuresOf,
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
import { cardVersionOf, draftVersionOf } from "./owner-request-version";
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
import { isHiddenByDeletion, isRevisingOf } from "./submitted-request-state";
import {
  agentQuestionCheckOf,
  doneSeenVersionOf,
} from "./submitted-request-summary";
import { isOnMatter, readOpenSubmittedRequests } from "./submitted-requests";
import { voiceConfirmationsOf } from "./voice-owner-requests";

// Requests for the owner: everything waiting on his word, in one shape, with no limit: a guess of Life's his word would settle,
// shown with its evidence while something rides on it (Life uses its guess meanwhile), a request an agent asks, or a
// new matter Life offers an agent for. Derived when read, never stored: his answer (`answerRequestForOwner`) goes to its kind's own
// store: a correction, a fact-check answer, the request's answer, the voice server's naming queue, or the agent service (a Start).

/** Each kind of check, from what is stored. A new kind (a voice, a tie, an appointment, a line with a doubt of its own) is one more entry. */
const BUILDERS: Record<RequestForOwnerKind, (c: Ctx) => Ranked[]> = {
  /** Every open request, but one he deleted what it rests on (`deletionsOf`: its own ref or its step); one on a matter step leaves once the matters holding it have all ended (a step no matter holds now, after a re-group, keeps it). */
  "agent question": (c) => {
    const access = readAccessStatuses();
    const handoffs = new Map(
      readComputerHandoffs().map((h) => [h.id, handoffSummaryOf(h)])
    );
    return c.requestsForOwner
      .filter(
        (d) =>
          !isHiddenByDeletion(c.deleted, d) &&
          (!isOnMatter(d.subject) ||
            c.mattersByStep.has(d.subject) ||
            !c.matterSteps.has(d.subject))
      )
      .map((d) => {
        const doneSeen = doneSeenVersionOf(d);
        const computerHandoff = handoffs.get(d.id);
        return {
          check: {
            ...agentQuestionCheckOf(
              d,
              access,
              c.payWith,
              isOnMatter(d.subject) ? c.mattersByStep.get(d.subject) : []
            ),
            ...(computerHandoff === undefined ? {} : { computerHandoff }),
          },
          day: d.at,
          draftNoReplyOptionId: d.options.find((o) => o.closesReply === true)
            ?.id,
          matter: d.matter,
          versionAct: { doneSeen },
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
  fix: (c) => {
    const handoffs = new Map(
      readComputerHandoffs().map((h) => [h.id, handoffSummaryOf(h)])
    );
    return (c.fixes ?? []).map((f) => {
      const needsAccess =
        f.options.includes("show-on-computer") ||
        f.options.includes("run-check");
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
  },
  /** Each new matter offer (`newMatterOffersOf`). No deadline: it never outranks an agent's request; on silence nothing starts and it leaves after its last day. */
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
                // The matter's own name, drawn as is: its group says it is a new one.
                title: v.name,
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
    const mattersById = new Map(c.matters.map((m) => [m.id, m]));
    const byGuess = keptBy(c, (l) => guessedOf(l, people));
    const guessed = [
      ...new Map(people.inferred.map((p) => [p.id, p])).values(),
    ].flatMap((p) => {
      const ref = `person:${p.id}`;
      const lines = byGuess.get(ref) ?? [];
      // Asked only while an open matter rides on it (his choice of 5 Dec 2026); else Life goes by its guess unasked.
      const [matterId] = ridesOn(c, lines, [ref]).matterIds;
      const matter = matterId ? mattersById.get(matterId) : undefined;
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

/** The subjects (`requestSubjectOf`) of Life's own questions he said are not worth asking (`owner-request-dismissed`): never asked again, a voice group's after a new recording too. */
const readDismissedChecks = () =>
  new Set(
    readCorrections().flatMap((c) =>
      c.kind === "owner-request-dismissed" ? [requestSubjectOf(c.ref)] : []
    )
  );

const rankedRequestOf = <T extends object, M extends object>(
  shown: T,
  meta: M
): T & M => ({ ...shown, ...meta });

export const requestsForOwnerOf = (
  inputs: RequestInputs
): RequestForOwner[] => {
  const c = ctxOf(inputs);
  const matterOf = matterFinderOf(inputs.matters);
  const byId = new Map(inputs.matters.map((m) => [m.id, m]));
  const closuresOf = optionClosuresLookupOf(inputs.matters, inputs.ownerSteps);
  const now = clock();
  const cardMatterOf = (m?: MatterId): RequestMatterSummary | undefined =>
    m && { id: m.id, important: m.important || undefined, name: m.name };
  const found = inboxOrderOf(
    Object.values(BUILDERS)
      .flatMap((build) => build(c))
      // One of Life's own questions he dismissed is never asked again.
      .filter(
        ({ check }) => !inputs.dismissedChecks.has(requestSubjectOf(check.ref))
      )
      .map(
        ({
          check,
          day,
          draftNoReplyOptionId,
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
          const optionClosures = closuresOf({
            draftNoReplyOptionId,
            group: check.group,
            hasDraft:
              check.group === "agent question" &&
              check.draft !== null &&
              check.draft !== undefined,
            matter:
              check.group === "agent question"
                ? pick
                : (pick ?? resolvedMatter?.id),
            options: check.options,
            subject: check.subject,
          });
          const askAgainAt = effectiveAskAgainAtOf(
            check.askAgainAt,
            check.deadline,
            now
          );
          const baseShown = shownCardOf({ ...check, context });
          const shownOptions: typeof baseShown.options = [];
          for (const o of baseShown.options) {
            const closes = optionClosures?.get(o.id);
            const optionAskAgainAt =
              askAgainAt !== null &&
              (o.role === "not-yet" || o.role === "later")
                ? askAgainAt
                : undefined;
            shownOptions.push({
              ...o,
              ...(closes === undefined ? {} : { closes }),
              ...(optionAskAgainAt === undefined
                ? {}
                : { askAgainAt: optionAskAgainAt }),
            });
          }
          const hasComputerHandoff =
            shownOptions.some((o) => o.role === "show-on-computer") ||
            baseShown.computerHandoff !== undefined;
          const shown = {
            ...baseShown,
            ...(askAgainAt === null ? {} : { askAgainAt }),
            ...(hasComputerHandoff
              ? { desktopSurface: desktopSurfaceOf() }
              : {}),
            options: shownOptions,
          };
          const closures = versionClosuresOf(optionClosures);
          return rankedRequestOf(shown, {
            cardVersion: cardVersionOf(shown, {
              ...versionAct,
              ...(askAgainAt === null ? {} : { askAgainAt }),
              ...(closures === undefined ? {} : { closures }),
            }),
            day,
            matter: resolvedMatter,
            matterRank,
            onMatters: check.ridesOn.matterIds.flatMap(
              (id) => cardMatterOf(byId.get(id)) ?? []
            ),
          });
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

/** The requests for the owner about matter `id`: every kind, open matters they ride on and the one holding their subject (an ending is about a matter that reads probably done). */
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
 * The open requests for the owner on no matter (`matter` null; one on a matter reaches its people through the matter's row), by each
 * party they are about now (`partiesOf`, folded by `canon`): a person's or an organization's read lists them, and their
 * row's `needsYou` counts them. Pure.
 */
export function requestsWithoutMatterByPartyOf<
  C extends CheckParties & Pick<RequestForOwner, "matter">,
>(list: readonly C[], canon: (ref: string) => string) {
  const by = new Map<string, C[]>();
  for (const c of list) {
    for (const ref of new Set(c.matter ? [] : partiesOf(c).map(canon))) {
      let bucket = by.get(ref);
      if (!bucket) {
        bucket = [];
        by.set(ref, bucket);
      }
      bucket.push(c);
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

// Both views use the same base. Retire both together on lock transitions, even if file stamps did not move.
type InboxLists = BoundedCache<string, Promise<InboxRequestForOwner[]>>;
const inboxViews = (
  lockedAt?: number
): { full: InboxLists; lockedAt?: number; matters: InboxLists } => ({
  full: new BoundedCache<string, Promise<InboxRequestForOwner[]>>(1),
  lockedAt,
  matters: new BoundedCache<string, Promise<InboxRequestForOwner[]>>(1),
});
let views = inboxViews();

const didRefreshInboxViews = (isWriting: boolean, now: number): boolean => {
  const shouldRefresh = isWriting
    ? views.lockedAt === undefined || now - views.lockedAt >= LOCKED_READ_MS
    : views.lockedAt !== undefined;
  if (shouldRefresh) {
    views = inboxViews(isWriting ? now : undefined);
    lockedSeq += 1;
  }
  return shouldRefresh;
};

/** Currently-future `askAgainAt` timestamps across open matters, steps, and submitted requests so the inbox cache key rotates once the earliest shown `askAgainAt` passes. */
const activeAskAgainKeyOf = (
  storedMatters: readonly BaseProjection["storedMatters"][number][],
  requestsForOwner: readonly SubmittedRequestForOwner[],
  now: Date
) => {
  const nowMs = now.getTime();
  const active = new Set<string>();
  const add = (at: string | null | undefined) => {
    if (at !== null && at !== undefined && at !== "") {
      const ms = Date.parse(at);
      if (Number.isFinite(ms) && ms > nowMs) {
        active.add(at);
      }
    }
  };
  for (const m of storedMatters) {
    add(m.askAgainAt);
    for (const s of m.steps) {
      if (s.ending === undefined) {
        add(s.askAgainAt);
      }
    }
  }
  for (const d of requestsForOwner) {
    add(d.askAgainAt);
  }
  return [...active].sort((a, b) => a.localeCompare(b)).join(",");
};

const ownerRequestsKeyOf = (
  held: HeldRead | null,
  requestsForOwner: readonly SubmittedRequestForOwner[],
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
    requestsForOwner.map((d) => [
      d.id,
      d.revision?.at ?? "",
      // The whole draft (every bubble, its files, its reply), and his newest edit of it in place.
      d.draft ? draftVersionOf(d.draft) : "",
      d.handEditedAt ?? "",
      d.askAgainAt ?? "",
    ]),
    held && [held.stamp, holders],
  ]);

/** Matter counts need neither speaker confirmations nor network avatars. Full readers always get both. */
export async function ownerRequestsAndKeyNow(
  held: HeldRead | null,
  budget?: MonthBudget,
  options?: {
    /** How long the first naming queue may hold this read (`readNamingQueue`); left out: until it is read. */
    coldNamingWaitMs?: number;
    forMatters?: boolean;
    isLocked?: () => boolean;
    nowMs?: () => number;
  }
) {
  const voices =
    options?.forMatters === true
      ? undefined
      : await readVoicesScoped(
          await readNamingQueue(undefined, options?.coldNamingWaitMs)
        );
  const today = dayNow();
  const fixes = fixesNow(budget, today);
  const requestsForOwner = readOpenSubmittedRequests();
  const holders = held?.cardHolders?.(requestsForOwner) ?? {};
  const contactStores = readContactStores();
  const key = ownerRequestsKeyOf(
    held,
    requestsForOwner,
    holders,
    fixes,
    contactStores
  );
  const isWriting = (options?.isLocked ?? isLocked)();
  const now = (options?.nowMs ?? realTime)();
  const shouldRefresh = didRefreshInboxViews(isWriting, now);
  // Capture before awaiting. A slow pre-lock build can only populate its retired view.
  const generation = lockedSeq;
  const { full, matters } = views;
  const cache = voices ? full : matters;
  const base = await readBaseScoped(today, shouldRefresh);
  const nowAt = clock();
  const waiting = waitingIdsOf(base.storedMatters, nowAt);
  const waitingKey = [...waiting].sort((a, b) => a.localeCompare(b)).join(",");
  const askAgainKey = activeAskAgainKeyOf(
    base.storedMatters,
    requestsForOwner,
    nowAt
  );
  // The cards still being redone: one whose `REVISION_WAIT` passed shows "not changed" and frees his Send.
  const revisingKey = requestsForOwner
    .filter((d) => isRevisingOf(d, nowAt))
    .map((d) => d.id)
    .join(",");
  const dynamicSuffix = [waitingKey, askAgainKey, revisingKey]
    .filter(Boolean)
    .join("|");
  const baseKey = dynamicSuffix ? `${key}#${dynamicSuffix}` : key;
  const viewKey = voices ? JSON.stringify([baseKey, voices]) : baseKey;
  let list = cache.get(viewKey);
  if (!list) {
    const task = readOpenOwnerRequests(
      base,
      waiting,
      held,
      voices ?? [],
      requestsForOwner.map((d) => ({ ...d, ...holders[d.id] })),
      fixes,
      contactStores,
      options?.forMatters
    );
    cache.set(viewKey, task);
    task.catch(() => {
      if (cache.get(viewKey) === task) {
        cache.delete(viewKey);
      }
    });
    list = task;
  }
  const cards = await list;
  // Only a completed full read can warm counts. A pending enrichment must never block them.
  if (voices && full.get(viewKey) === list && !matters.get(baseKey)) {
    matters.set(
      baseKey,
      Promise.resolve(cards.filter((c) => c.group !== "voice"))
    );
  }
  return {
    generation,
    key: isWriting ? `${viewKey}#lock-${generation}` : viewKey,
    requestsForOwner: cards,
  };
}

/** What waits on his word now (`ownerRequestsAndKeyNow`), without its key. */
export const readRequestsForOwner = async (
  held: HeldRead | null,
  budget?: MonthBudget,
  options?: Parameters<typeof ownerRequestsAndKeyNow>[2]
) => (await ownerRequestsAndKeyNow(held, budget, options)).requestsForOwner;

async function readOpenOwnerRequests(
  base: BaseProjection,
  waiting: ReadonlySet<string>,
  held: HeldRead | null,
  voices: RequestInputs["voices"],
  requestsForOwner: RequestInputs["requestsForOwner"],
  fixes: readonly Fix[],
  contactStores: readonly string[],
  isCountingMatters = false
): Promise<InboxRequestForOwner[]> {
  const {
    ask,
    forAutomaticAssignment,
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
  const mattersById = new Map(matters.map((v) => [v.id, v]));
  const openRequests = requestsForOwnerOf({
    ...ask,
    atOrganizations: readContactsScoped(people, contactStores),
    requestsForOwner,
    deleted: deletionsNow().refs,
    dismissed: readDismissedMatterIds(),
    dismissedChecks: readDismissedChecks(),
    fixes,
    heldByAgents: held?.read() ?? null,
    heldMatter: storedMatters.filter(
      (m) =>
        isClosingMatter(m) &&
        (m.closingRefs?.length ?? 0) > 0 &&
        Boolean(m.closingAskedAt)
    ),
    isForAutomaticAssignment: (id) => forAutomaticAssignment.has(id),
    isOwnerHolding: (id) => owned.has(id),
    isParked: (id) => parked.has(id),
    isWaiting: (id) => waiting.has(id),
    kept,
    lines,
    matterRank: new Map(
      rankedMattersOf(matters.filter(isAwaitingHisWord), people.nameOf, today, {
        ...rankContextOf(people),
        requestsForOwner,
      }).map((v, i) => [v.id, i])
    ),
    matters,
    nameContexts,
    nameGroups,
    ownerSteps,
    paged,
    payerOf: (id) => {
      const matter = mattersById.get(id);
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
  const picked = withIconPicks(openRequests, readIconPicks());
  return inboxRequestsForOwnerOf(
    isCountingMatters ? picked : await withNetworkIdentities(picked, people),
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
