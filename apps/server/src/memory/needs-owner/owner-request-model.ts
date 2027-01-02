import { BoundedCache } from "../../core/cached";
import { clock, realTime } from "../../core/clock";
import { LIFE_ASKER } from "../../core/life-names";
import { pushIdOf } from "../../core/push-id";
import { secretIn } from "../../core/secret";
import { settings } from "../../core/settings";
import { lap } from "../../core/trace";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import { readContactStores } from "../../sources/contacts/contacts";
import { readNamingQueue } from "../../voice-server/voice-server-speakers";
import { readAccessStatuses } from "../asks/access";
import {
  desktopSurfaceOf,
  handoffSummaryOf,
  readComputerHandoffs,
} from "../asks/computer-handoff";
import { needsShownOf } from "../asks/needs";
import { isWaitingOnOwner, requestOrderOf } from "../asks/what-waits";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { OWNER } from "../identity/read-truth";
import { readIconPicks, withIconPicks } from "../ledger/icon-picks";
import { rankContextOf, rankedMattersOf } from "../lookups/read-open-items";
import { isClosingMatter } from "../matters/matter-events";
import { readDismissedMatterIds } from "../matters/matter-index-reads";
import {
  currentStepsOf,
  isAwaitingHisWord,
  matterFinderOf,
  matterPeopleOf,
} from "../matters/matter-steps";
import { matterBookStampOf } from "../matters/matters";
import { draftPersonOf, withDraftConfirms } from "../owner-requests/draft-ask";
import type { Fix, HostChecks } from "../owner-requests/fix-owner-requests";
import { fixesNow } from "../owner-requests/fix-owner-requests";
import { effectiveAskAgainAtOf } from "../owner-requests/later-time";
import { eventTargetOf } from "../owner-requests/owner-request-add";
import { cardVersionOf } from "../owner-requests/owner-request-version";
import type {
  HeldRead,
  RequestForOwner,
  RequestForOwnerKind,
  RequestMatterSummary,
} from "../owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import {
  isHiddenByDeletion,
  isRevisingOf,
} from "../owner-requests/submitted-request-state";
import {
  isOnMatter,
  readOpenSubmittedRequests,
  readSubmittedRequestById,
} from "../owner-requests/submitted-requests";
import { guessedOf } from "../pages/doubts";
import { projectOf } from "../pages/situation-parts";
import { atOrganizationAsksOf } from "../people/at-organization";
import { withNetworkIdentities } from "../people/network-identity";
import { samePersonAsksOf } from "../people/same-person";
import { requestSubjectOf } from "../people/voice-guesses";
import { shownCardOf } from "../refs/refs";
import { isLocked } from "../store/memory-lock";
import { dayNow, localDate } from "../time/zone-store";
import { quoteKeyOf } from "../units/unit-lines";
import { UNKNOWN } from "../units/units";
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
  POLL_SLICE_INPUTS,
  readBaseScoped,
  readContactsScoped,
  readVoicesScoped,
} from "./owner-request-poll-slices";
import { withQuoteOf } from "./owner-request-quotes";
import {
  lineQuoteOf,
  saidOfLine,
  saidOfQuote,
  stepQuoteOf,
} from "./owner-request-sentences";
import { activeAskAgainKeyOf, ownerRequestsKeyOf } from "./owner-request-views";
import { guessQuestionOf, ownerRequestAskOf } from "./person-asks";
import {
  agentQuestionCheckOf,
  agentQuestionVersionOf,
} from "./submitted-request-summary";
import { voiceConfirmationsOf } from "./voice-owner-requests";
import { ownerStepRequestsOf } from "./your-move";

export { byAsked, requestsOnMatterOf } from "./owner-request-views";

// Requests for the owner: everything waiting on his word, in one shape, with no limit: a guess of Life's his word would settle,
// shown with its evidence while something rides on it (Life uses its guess meanwhile), or a request an agent
// asks. Derived when read, never stored: his answer (`answerRequestForOwner`) goes to its kind's own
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
        const computerHandoff = handoffs.get(d.id);
        const eventTarget = eventTargetOf(d);
        return {
          check: {
            ...agentQuestionCheckOf(
              d,
              access,
              c.payWith,
              isOnMatter(d.subject) ? c.mattersByStep.get(d.subject) : [],
              undefined,
              eventTarget
            ),
            ...(computerHandoff === undefined ? {} : { computerHandoff }),
          },
          day: d.at,
          draftNoReplyOptionId: d.options.find((o) => o.closesReply === true)
            ?.id,
          matter: d.matter,
          versionOf: (closures) =>
            agentQuestionVersionOf(d, closures, eventTarget),
        };
      });
  },
  /** Every closing matter with a closing ref, as the current log surfaces it. */
  ending: (c) =>
    (c.heldMatter ?? []).flatMap((m) => {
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
              quote,
              ref: closingRef,
            },
            c.people
          ),
          versionAct: { endingBasis: closingRef },
        },
      ];
    }),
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
  "your move": (c) => ownerStepRequestsOf(c),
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
const onlyPartyOf = (m: MatterId, { byId, people }: Ctx) => {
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

export const requestsForOwnerOf = (
  inputs: RequestInputs,
  scope?: {
    kinds?: readonly RequestForOwnerKind[];
    onlyRefs?: ReadonlySet<string>;
  }
): RequestForOwner[] => {
  const c = ctxOf(inputs);
  const matterOf = matterFinderOf(inputs.matters);
  const byId = new Map(inputs.matters.map((m) => [m.id, m]));
  const closuresOf = optionClosuresLookupOf(inputs.matters, inputs.ownerSteps);
  const now = clock();
  const cardMatterOf = (m?: MatterId): RequestMatterSummary | undefined =>
    m && { id: m.id, important: m.important || undefined, name: m.name };
  const builders = scope?.kinds
    ? scope.kinds.map((k) => BUILDERS[k])
    : Object.values(BUILDERS);
  const built = builders
    .flatMap((build) => build(c))
    .filter(
      ({ check }) =>
        (scope?.onlyRefs === undefined || scope.onlyRefs.has(check.ref)) &&
        !inputs.dismissedChecks.has(requestSubjectOf(check.ref))
    );
  if (built.length === 0) {
    return [];
  }
  const found = requestOrderOf(
    built.map(
      ({
        check,
        day,
        draftNoReplyOptionId,
        matter: pick,
        quote,
        matterRank,
        versionAct,
        versionOf,
      }) => {
        const context = withQuoteOf(
          check.context,
          (id) => inputs.where.has(id),
          quote
        );
        const heldBy = matterOf([check.subject ?? check.ref], pick);
        const cardMatter = cardMatterOf(heldBy);
        const resolvedMatter =
          heldBy && cardMatter
            ? { ...cardMatter, onlyParty: onlyPartyOf(heldBy, c) }
            : null;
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
            askAgainAt !== null && (o.role === "not-yet" || o.role === "later")
              ? askAgainAt
              : undefined;
          shownOptions.push({
            ...o,
            // The apps draw Later in place of a put-off: with no time to come back, its own button stays.
            ...(o.role === "put-off" &&
              o.icon !== "later" &&
              askAgainAt === null &&
              !check.draft && { role: undefined }),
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
          ...(hasComputerHandoff ? { desktopSurface: desktopSurfaceOf() } : {}),
          options: shownOptions,
        };
        const closures = versionClosuresOf(optionClosures);
        return rankedRequestOf(shown, {
          cardVersion:
            versionOf?.(closures) ??
            cardVersionOf(shown, {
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

/** A check as the open requests list it: with its `pushId` and whether it waits on him now. */
export type OpenRequestForOwner = RequestForOwner & {
  /** `isWaitingOnOwner`: counted on the app's badge. */
  isWaitingOnOwner: boolean;
  pushId: string;
};

const LOCKED_READ_MS = 5000;
let lockedSeq = 0;

// Both views use the same base. Retire both together on lock transitions, even if file stamps did not move.
type RequestLists = BoundedCache<string, Promise<OpenRequestForOwner[]>>;
const requestViews = (
  lockedAt?: number
): { full: RequestLists; lockedAt?: number; matters: RequestLists } => ({
  full: new BoundedCache<string, Promise<OpenRequestForOwner[]>>(1),
  lockedAt,
  matters: new BoundedCache<string, Promise<OpenRequestForOwner[]>>(1),
});
let views = requestViews();

const didRefreshRequestViews = (isWriting: boolean, now: number): boolean => {
  const shouldRefresh = isWriting
    ? views.lockedAt === undefined || now - views.lockedAt >= LOCKED_READ_MS
    : views.lockedAt !== undefined;
  if (shouldRefresh) {
    views = requestViews(isWriting ? now : undefined);
    lockedSeq += 1;
  }
  return shouldRefresh;
};

/** The matters the open requests were last read from, built again only when a file moved since. */
export const readRequestMatters = async (today: string) =>
  (await readBaseScoped(today)).matters;

/** What moves them (`readRequestMatters`), with `extra`: one key for a cache of what is drawn from them. */
export const requestMattersStampOf = (extra: readonly string[]) =>
  matterBookStampOf([...extra, ...POLL_SLICE_INPUTS.base]);

/** Matter counts need neither speaker confirmations nor network avatars. Full readers always get both. */
export async function ownerRequestsAndKeyNow(
  held: HeldRead | null,
  checks?: HostChecks,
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
  lap("requests.voices", voices?.length);
  const today = dayNow();
  const fixes = fixesNow(checks, today);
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
  const shouldRefresh = didRefreshRequestViews(isWriting, now);
  // Capture before awaiting. A slow pre-lock build can only populate its retired view.
  const generation = lockedSeq;
  const { full, matters } = views;
  const cache = voices ? full : matters;
  lap("requests.key");
  const base = await readBaseScoped(today, shouldRefresh);
  lap("requests.base");
  const nowAt = clock();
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
  const dynamicSuffix = [askAgainKey, revisingKey].filter(Boolean).join("|");
  const baseKey = dynamicSuffix ? `${key}#${dynamicSuffix}` : key;
  const viewKey = voices ? JSON.stringify([baseKey, voices]) : baseKey;
  let list = cache.get(viewKey);
  if (!list) {
    const task = readOpenOwnerRequests(
      base,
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
  lap("requests.list", cards.length);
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
  checks?: HostChecks,
  options?: Parameters<typeof ownerRequestsAndKeyNow>[2]
) => (await ownerRequestsAndKeyNow(held, checks, options)).requestsForOwner;

/**
 * Looks up a single open request by `ref`, running only the builder(s) and inputs that `ref`'s kind needs
 * (never reading the full naming queue, contacts, or projecting every other card in the inbox).
 */
export async function readSingleOpenRequestForOwner(
  ref: string,
  held: HeldRead | null,
  checks?: HostChecks,
  options?: { isLocked?: () => boolean; nowMs?: () => number }
): Promise<OpenRequestForOwner | undefined> {
  const today = dayNow();
  let kinds: readonly RequestForOwnerKind[];
  let requestsForOwner: RequestInputs["requestsForOwner"] = [];
  let fixes: readonly Fix[] = [];
  let voices: RequestInputs["voices"] = [];
  let contactStores: readonly string[] = [];

  if (ref.startsWith("fix:")) {
    fixes = fixesNow(checks, today).filter((f) => f.ref === ref);
    if (fixes.length === 0) {
      return undefined;
    }
    kinds = ["fix"];
  } else if (ref.startsWith("voice:")) {
    voices = await readVoicesScoped(await readNamingQueue());
    kinds = ["voice"];
  } else if (ref.startsWith("move:")) {
    kinds = ["your move"];
  } else if (ref.startsWith("req_") || ref.startsWith("dec_")) {
    const card = readSubmittedRequestById(ref);
    if (!card || card.state !== "open") {
      return undefined;
    }
    const holders = held?.cardHolders?.([card]) ?? {};
    requestsForOwner = [{ ...card, ...holders[card.id] }];
    kinds = ["agent question"];
  } else if (
    ref.startsWith("person:") ||
    ref.startsWith("name:") ||
    ref.startsWith("same:") ||
    ref.startsWith("at:") ||
    ref.startsWith("card:")
  ) {
    if (ref.startsWith("at:")) {
      contactStores = readContactStores();
    }
    kinds = ["person"];
  } else {
    const card = readSubmittedRequestById(ref);
    if (card?.state === "open") {
      const holders = held?.cardHolders?.([card]) ?? {};
      requestsForOwner = [{ ...card, ...holders[card.id] }];
      kinds = ["agent question"];
    } else {
      kinds = ["ending", "your move", "person"];
    }
  }

  if (kinds.includes("your move")) {
    requestsForOwner = readOpenSubmittedRequests();
  }

  const isWriting = (options?.isLocked ?? isLocked)();
  const now = (options?.nowMs ?? realTime)();
  const shouldRefresh = didRefreshRequestViews(isWriting, now);
  const base = await readBaseScoped(today, shouldRefresh);
  let onlyRefs: ReadonlySet<string> = new Set([ref]);
  if (kinds.includes("agent question") && requestsForOwner.length === 1) {
    const draft = requestsForOwner[0]?.draft;
    const draftPerson = draft ? draftPersonOf(base.people, draft) : null;
    if (draftPerson !== null && base.people.isGuess(draftPerson)) {
      kinds = ["agent question", "person"];
      onlyRefs = new Set([ref, base.people.refOf(draftPerson)]);
    }
  }
  const list = await readOpenOwnerRequests(
    base,
    kinds.includes("your move") ? held : null,
    voices,
    requestsForOwner,
    fixes,
    contactStores,
    false,
    { kinds, onlyRefs }
  );
  return list.find((c) => c.ref === ref);
}

async function readOpenOwnerRequests(
  base: BaseProjection,
  held: HeldRead | null,
  voices: RequestInputs["voices"],
  requestsForOwner: RequestInputs["requestsForOwner"],
  fixes: readonly Fix[],
  contactStores: readonly string[],
  isCountingMatters = false,
  scope?: {
    kinds?: readonly RequestForOwnerKind[];
    onlyRefs?: ReadonlySet<string>;
  }
): Promise<OpenRequestForOwner[]> {
  const {
    ask,
    forAutomaticAssignment,
    kept,
    lines,
    matters,
    nameContexts,
    nameGroups,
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
  const openRequests = requestsForOwnerOf(
    {
      ...ask,
      atOrganizations:
        contactStores.length > 0
          ? readContactsScoped(people, contactStores)
          : [],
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
      isParked: (id) => parked.has(id),
      kept,
      lines,
      matterRank: scope?.onlyRefs
        ? new Map()
        : new Map(
            rankedMattersOf(
              matters.filter(isAwaitingHisWord),
              people.nameOf,
              today,
              {
                ...rankContextOf(people),
                requestsForOwner,
              }
            ).map((v, i) => [v.id, i])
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
      today,
      voices,
      where,
    },
    scope
  );
  if (openRequests.length === 0) {
    return [];
  }
  const picked = withIconPicks(openRequests, readIconPicks());
  return openRequestsForOwnerOf(
    isCountingMatters ? picked : await withNetworkIdentities(picked, people),
    key
  );
}

/** The open requests' cards as finally shown (their network identities attached), each with its push id and whether it waits on him now. */
export const openRequestsForOwnerOf = (
  identified: readonly RequestForOwner[],
  key: string
) =>
  identified.map((c) => ({
    ...c,
    contactsCard: c.contactsCard ?? null,
    isWaitingOnOwner: isWaitingOnOwner(c),
    pushId: pushIdOf(c.ref, key),
  }));

export {
  agentQuestionCheckOf,
  agentQuestionVersionOf,
  revisionShownOf,
} from "./submitted-request-summary";
export {
  readSubmittedRequestVersion,
  readSubmittedRequestVersionAndClosures,
  readVersionClosures,
} from "./submitted-request-version-reads";
