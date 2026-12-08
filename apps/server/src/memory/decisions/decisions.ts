import { clock, realTime } from "../../core/clock";
import { readChangeStamp } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_ASKER } from "../../core/names";
import { secretIn } from "../../core/secret";
import { type PayWith, SETTINGS, settings } from "../../core/settings";
import { answerIconOf } from "../../records/answer-icon";
import { KEEP_AT } from "../../records/unit";
import { readContactStores } from "../../sources/contacts";
import { pushIdOf } from "../../sources/voice-server-push";
import { readNamingQueue } from "../../sources/voice-speakers";
import {
  ACCESS_STATUSES,
  type AccessStatuses,
  readAccessStatuses,
} from "../access";
import {
  atOrganizationAsksOf,
  atOrganizationPairOf,
  readAtOrganizationPairs,
} from "../at-organization";
import { pagedNow } from "../closeness";
import { guessedOf, plain } from "../doubts";
import { withDraftConfirms } from "../draft-send";
import { INSTRUCTIONS } from "../instructions";
import { MATTER_ICON_PICKS } from "../matters/matter-icons";
import {
  isOneOfHis,
  isParkedMatterOf,
  ownerHeldIdsOf,
  waitingIdsOf,
} from "../matters/matter-list";
import { isAwaitingHisWord, matterFinderOf } from "../matters/matter-steps";
import { readMattersForGateNow } from "../matters/matter-store";
import {
  MATTER_BOOK_READS,
  matterBookOf,
  ownerStepsAgain,
  readMatterRecords,
} from "../matters/matters";
import {
  APPOINTMENTS,
  CLOSENESS,
  deletionsNow,
  PAGES,
  readCorrections,
  readDismissedMatterPins,
  readUnitsWithHisWords,
  ZONES,
} from "../memory-files";
import { isLocked } from "../memory-lock";
import { needsShownOf } from "../needs";
import { withNetworkIdentities } from "../network-identity";
import { inboxOrderOf, type OpeningPart, openingPartOf } from "../opening-part";
import { PERSON_PICTURES_INDEX } from "../party";
import { rankContextOf, rankedMattersOf } from "../read-open-items";
import { lifeLinksOf } from "../refs";
import {
  samePersonAsksOf,
  samePersonPairOf,
  samePersonPairsOf,
} from "../same-person";
import { PROJECT_SITUATIONS, projectOf } from "../situation-parts";
import {
  decisionSubjectOf,
  withConversations,
  withVoiceGuesses,
} from "../voice-guesses";
import { readPeople, readUnresolvedPeople } from "../who";
import {
  moveGateNow,
  readPlaces,
  yourMoveDecisionsOf,
  yourMoveStepsOf,
} from "../your-move";
import { dayNow } from "../zones";
import {
  type AgentQuestion,
  DECISIONS,
  doneSeenByOf,
  doneSeenShownOf,
} from "./agent-question-lines";
import { isPlainNoOf, isRevisingOf, readAll } from "./agent-question-state";
import { agentQuestionsNow, isOnMatter } from "./agent-questions";
import { fixingOf, withComplaintFields } from "./complaint-decisions";
import { notSentOf } from "./decision-after-answer";
import {
  type Ctx,
  ctxOf,
  type DecisionInputs,
  keptBy,
  type MatterId,
  NO_SAID,
  type Ranked,
  ranked,
  ridesOn,
  ridingOf,
  sessionOf,
  type Where,
} from "./decision-context";
import { planRoleOf } from "./decision-problems";
import { literalOf, withQuoteOf } from "./decision-quotes";
import {
  nameGroupsOf,
  readSentences,
  saidOfLine,
  saidOfQuote,
  shownStepsOf,
  whereOf,
} from "./decision-sentences";
import { type Fix, fixesNow, type MonthBudget } from "./fix-decisions";
import {
  type Decision,
  type DecisionHolders,
  type DecisionKind,
  type DecisionMatter,
  type HeldRead,
  LIFE_DECISIONS,
} from "./life-decisions";
import { decisionAskOf, guessQuestionOf } from "./person-asks";
import { voiceDecisionsOf } from "./voice-decisions";

// The checks: everything waiting on his word, in one shape, with no limit: a guess of Life's his word would settle,
// shown with its evidence while something rides on it (Life uses its guess meanwhile), a decision an agent asks, or a
// new matter Life offers an agent for. Derived when read, never stored: his answer (`answerDecision`) goes to its kind's own
// store: a correction, a fact-check answer, the decision's answer, the voice server's naming queue, or the desk (a Start).

/** What a decision's card holds beyond every check's shape (`decisions.ts`): its `ask` line, its `recommended` option, a draft's quick `edits`, what a replacing card `changed`, its needs with their lines (an access need's steps with their status, from `access`, the Mac's statuses read once per inbox), how and whether Life saw it done, its plan's steps and what they were gathered from, its options with what each takes (and, on a plan card, its `role`: its id), its last send that did not go, the older card it replaces ("Replaces an older draft"), his change asked of its draft
 * (`revision`: being redone, or not changed once `REVISION_WAIT` passed) and, on the card that made it, his words it
 * answered (`revised`). */
export const decisionOfAgentQuestion = (
  d: AgentQuestion,
  access: AccessStatuses = { statuses: {} },
  payWith: PayWith = []
) => ({
  ask: d.ask ?? null,
  changed: d.changed ?? null,
  doneSeen: doneSeenShownOf(d.doneSeen, d.needs),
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

/** An agent's card as he is asked it, open or answered (the thread's closed card is this card plus its state): its `riding`, the matters its step rides on. */
export const agentQuestionCheckOf = (
  d: AgentQuestion,
  access: AccessStatuses,
  payWith: PayWith = [],
  riding: Iterable<MatterId> = []
) => ({
  ...NO_SAID,
  about: [],
  agent: d.agent ?? null,
  asker: d.asker,
  at: d.at,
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

/** Each kind of check, from what is stored. A new kind (a voice, a tie, an appointment, a line with a doubt of its own) is one more entry. */
const BUILDERS: Record<DecisionKind, (c: Ctx) => Ranked[]> = {
  /** Every open decision, but one he deleted what it rests on (`deletionsOf`: its own ref or its step); one on a matter step leaves once the matters holding it have all ended (a step no matter holds now, after a re-group, keeps it). */
  "agent question": (c) => {
    const access = readAccessStatuses();
    return c.decisions
      .filter(
        (d) =>
          !(c.deleted.has(d.id) || (d.subject && c.deleted.has(d.subject))) &&
          (!isOnMatter(d.subject) ||
            c.mattersByStep.has(d.subject) ||
            !c.matterSteps.has(d.subject))
      )
      .map((d) => ({
        check: agentQuestionCheckOf(
          d,
          access,
          c.payWith,
          isOnMatter(d.subject) ? c.mattersByStep.get(d.subject) : []
        ),
        day: d.at,
        matter: d.matter,
      }));
  },
  /** Every held (`probably_done`) matter whose observer judged his word worth asking (`endingAskedAt`). */
  ending: (c) => [
    ...(c.heldMatter ?? []).flatMap((m) => {
      const closingRef = m.closingRefs?.[0];
      if (!(closingRef && m.endingAskedAt) || c.deleted.has(m.id)) {
        return [];
      }
      const closingSource = m.sources.find((s) => s.sourceRef === closingRef);
      const quote = closingSource?.quote ?? m.title;
      return [
        {
          basis: closingRef,
          check: {
            about: [],
            asker: LIFE_ASKER,
            at: closingSource?.at ?? m.at,
            clips: [],
            context: LIFE_DECISIONS.ending.context,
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
            options: [...LIFE_DECISIONS.ending.options],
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
            title: m.title,
          },
          day: closingSource?.at ?? m.at,
          matter: m.id,
          quote: { text: quote, where: closingSource?.channel },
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
        options: LIFE_DECISIONS.fix.options.filter((o) =>
          (f.options as readonly string[]).includes(o.id)
        ),
        question: f.question,
        ref: f.ref,
        ridesOn: { ...ridingOf([]), observations: 0, pages: 0 },
        subject: null,
        title: f.title,
      },
      day: c.today,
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
                context: `${LIFE_DECISIONS["new matter"].context} Next step: ${literalOf(next.text)}. Asked until ${plain(lastDay)}.`,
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
                options: [...LIFE_DECISIONS["new matter"].options],
                question: "Start an agent on this?",
                ref: v.id,
                ridesOn: { ...ridingOf([v]), observations: 0, pages: 0 },
                said: firstLine
                  ? saidOfLine(firstLine, c.people, c.titles)
                  : saidOfQuote(first.quote, first.day),
                subject: null,
                title: `${LIFE_DECISIONS["new matter"].title}: ${v.name}`,
              },
              day: first.day,
              quote: {
                text: first.quote,
                unit: firstLine?.unit,
                where: plain(first.day),
              },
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
          ...decisionAskOf(people.nameOf(a.card), handles),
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
          held
            ? { text: held.quote, unit: held.unit, where: whereOf(held) }
            : null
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
  voice: (c) => voiceDecisionsOf(c.people, c.voices),
  "your move": (c) => yourMoveDecisionsOf(c, c.offered),
};

/** The subjects (`decisionSubjectOf`) of Life's own questions he said are not worth asking (`decision-dismissed`): never asked again, a voice group's after a new recording too. */
const readDismissedChecks = () =>
  new Set(
    readCorrections().flatMap((c) =>
      c.kind === "decision-dismissed" ? [decisionSubjectOf(c.ref)] : []
    )
  );

/** A card as he is shown it: its `life:` links (`lifeLinksOf`) and each option's answer icon (`answerIconOf`), worked out when read. Pure. */
export const shownCardOf = <
  O extends Parameters<typeof answerIconOf>[0],
  C extends { context: string | null; options: readonly O[] },
>(
  card: C & { options: readonly O[] }
) => ({
  ...card,
  lifeLinks: lifeLinksOf(card.context),
  options: card.options.map((o) => {
    const icon = answerIconOf(o);
    return icon ? { ...o, icon } : o;
  }),
});

export const decisionsOf = (inputs: DecisionInputs): Decision[] => {
  const c = ctxOf(inputs);
  const matterOf = matterFinderOf(inputs.matters);
  const byId = new Map(inputs.matters.map((m) => [m.id, m]));
  const cardMatterOf = (m?: MatterId): DecisionMatter | undefined =>
    m && { id: m.id, important: m.important || undefined, name: m.name };
  const found = inboxOrderOf(
    Object.values(BUILDERS)
      .flatMap((build) => build(c))
      // One of Life's own questions he dismissed is never asked again.
      .filter(
        ({ check }) => !inputs.dismissedChecks.has(decisionSubjectOf(check.ref))
      )
      .map(({ basis, check, day, matter: pick, quote, matterRank }) => {
        const context = withQuoteOf(
          check.context,
          (id) => inputs.where.has(id),
          quote
        );
        const card = shownCardOf({
          ...check,
          context,
          matter:
            cardMatterOf(matterOf([check.subject ?? check.ref], pick)) ?? null,
          onMatters: check.ridesOn.matterIds.flatMap(
            (id) => cardMatterOf(byId.get(id)) ?? []
          ),
        });
        return {
          ...withComplaintFields(card, inputs.fixing, basis, quote?.text),
          day,
          matterRank,
        };
      })
  ).map(({ day: _, matterRank: __, ...check }) => check);
  return withDraftConfirms(found, c.people);
};

/** Checks in the order they were asked, the newest last (a matter's thread stacks them so); Life's own guesses, never asked (`at` null), after. */
export const byAsked = (a: Pick<Decision, "at">, b: Pick<Decision, "at">) =>
  Number(a.at === null) - Number(b.at === null) ||
  (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0);

/** The checks about matter `id`: every kind, open matters they ride on and the one holding their subject (an ending is about a matter that reads probably done). */
export const decisionsOnMatterOf = <
  C extends Pick<Decision, "matter" | "ridesOn">,
>(
  list: readonly C[],
  id: string
) =>
  list.filter((c) => c.matter?.id === id || c.ridesOn.matterIds.includes(id));

/** The people and organizations a check is about: who it may be (`likelyPeople`, never a guess's `suggestedPeople`), and the person refs its `ref` and
 * `subject` name (a guessed person's own ref, the pair a same person or an at organization card joins, the person a voice is guessed to be). Pure. */
type CheckParties = Pick<Decision, "likelyPeople" | "ref" | "subject">;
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
export function noMatterDecisionsByPartyOf<
  C extends CheckParties & Pick<Decision, "matter">,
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
export type InboxDecision = Decision & {
  openingPart: OpeningPart | null;
  pushId: string;
};

/** The last list `decisionsNow` read, what it was read from (`checksKeyOf`) and the key it gave; `lockedAt`, a read while locked. */
let last:
  | {
      from: string;
      key: string;
      list: Promise<InboxDecision[]>;
      lockedAt?: number;
    }
  | undefined;
/** How long readers share one read while a run holds the lock: a read costs seconds then, and his phone and Ask Life read at once. */
const LOCKED_READ_MS = 5000;

/** Every file the checks read as stored (truth/ included; the project situations: a project head's answer is kept under this key), never units or their publications: the watcher's syncs write those every few minutes, and the checks don't read them but for an inferred person's evidence; the pictures' index. */
const CHECKS_READ = [
  ...MATTER_BOOK_READS,
  ACCESS_STATUSES,
  APPOINTMENTS,
  CLOSENESS,
  DECISIONS,
  INSTRUCTIONS,
  MATTER_ICON_PICKS,
  PAGES,
  PERSON_PICTURES_INDEX,
  PROJECT_SITUATIONS,
  // His preferences (`askWithinDays`, `minInterruptImpact`): a change shows in his inbox at once.
  SETTINGS,
  ZONES,
];

/** What the checks are read from, cheaply: the files they read (`readChangeStamp`: stats, no read), his day, the open decisions (one lapses), the stamp of what agents hold and the voices the voice server queues. The same key, the same list. */
const checksKeyOf = (
  held: HeldRead | null,
  voices: DecisionInputs["voices"],
  decisions: readonly AgentQuestion[],
  holders: DecisionHolders,
  fixes: readonly Fix[]
) =>
  JSON.stringify([
    // The question too: a PIN Life got for a sign-in changes it under the same ref.
    fixes.map((f) => [f.ref, f.question]),
    // His Contacts, which the at organization cards read (`readAtOrganizationPairs`).
    readChangeStamp([...CHECKS_READ, ...readContactStores()]),
    dayNow(),
    decisions.map((d) => d.id),
    held && [held.stamp, holders],
    voices,
  ]);

/** What waits on his word now, over what is stored today and `held` (`DecisionInputs`; host's `openDecisionsNow` reads it from the desk), and its `key` (`checksKeyOf`): read-only, no model call. Read again when the key changed, and while a run holds the lock also every `LOCKED_READ_MS`, under a key never given twice (its list may change under the same files' stamp): every reader of the inbox shares one read per change, and never mutates the list. */
export async function decisionsAndKeyNow(
  held: HeldRead | null,
  budget?: MonthBudget
) {
  const fixes = fixesNow(budget, dayNow());
  const queue = await readNamingQueue();
  // Guesses that cannot be read leave the cards as the voice server suggests; the answer reads them again and refuses then.
  const guessed = await (queue.length > 0
    ? readPeople().then((p) =>
        withVoiceGuesses(queue, undefined, undefined, undefined, p)
      )
    : Promise.resolve(queue)
  ).catch((e) => {
    log("run.error", { ...errorOf(e), step: "voice.guesses" });
    return queue;
  });
  // Conversations that cannot be read leave the clips unnamed, never the guesses.
  const voices = await withConversations(guessed).catch((e) => {
    log("run.error", { ...errorOf(e), step: "voice.conversations" });
    return guessed;
  });
  const all = agentQuestionsNow();
  const decisions = all.filter((d) => d.state === "open");
  const holders = held?.cardHolders?.(decisions) ?? {};
  const key = checksKeyOf(held, voices, decisions, holders, fixes);
  const isLockedNow = isLocked();
  if (
    !last ||
    last.from !== key ||
    (isLockedNow
      ? realTime() - (last.lockedAt ?? 0) >= LOCKED_READ_MS
      : last.lockedAt !== undefined)
  ) {
    const list = readChecks(
      held,
      voices,
      decisions.map((d) => ({ ...d, ...holders[d.id] })),
      all,
      fixes
    );
    last = isLockedNow
      ? {
          from: key,
          key: `${key} ${crypto.randomUUID()}`,
          list,
          lockedAt: realTime(),
        }
      : { from: key, key, list };
    list.catch(() => {
      if (last?.list === list) {
        last = undefined;
      }
    });
  }
  const read = last;
  return { checks: await read.list, key: read.key };
}

/** What waits on his word now (`decisionsAndKeyNow`), without its key. */
export const decisionsNow = async (
  held: HeldRead | null,
  budget?: MonthBudget
) => (await decisionsAndKeyNow(held, budget)).checks;

async function readChecks(
  held: HeldRead | null,
  voices: DecisionInputs["voices"],
  decisions: DecisionInputs["decisions"],
  all: AgentQuestion[],
  fixes: readonly Fix[]
): Promise<InboxDecision[]> {
  const people = await readPeople();
  const [records, unresolved, paged] = await Promise.all([
    readMatterRecords(people),
    readUnresolvedPeople(),
    pagedNow(people),
  ]);
  const today = dayNow();
  const storedMatters = readMattersForGateNow(deletionsNow(), people.refOf);
  const matters = matterBookOf(storedMatters, records, today);
  const ownerSteps = ownerStepsAgain(records, matters, today);
  const isParked = isParkedMatterOf(people.truth);
  const parked = new Set(matters.filter(isParked).map((v) => v.id));
  const waiting = waitingIdsOf(storedMatters, clock());
  const owned = ownerHeldIdsOf(storedMatters);
  const forHandOut = new Set(
    settings().desk
      ? matters.filter((v) => isOneOfHis(v, people)).map((v) => v.id)
      : []
  );
  const lines = records.observations;
  const kept = new Set(
    lines
      .filter((o) => o.importance >= KEEP_AT && !records.retired.has(o.id))
      .map((o) => o.id)
  );
  const nameGroups = nameGroupsOf({
    hisUnitsOf: readUnitsWithHisWords,
    kept,
    lines,
    people,
    unresolved,
  });
  const ask = moveGateNow(storedMatters, today);
  const { nameContexts, titles, where } = await readSentences({
    lines,
    names: nameGroups,
    people,
    steps: new Set([
      ...shownStepsOf({ matters, today }),
      ...yourMoveStepsOf([...matters, ...ownerSteps], ask),
    ]),
  });
  const key = secretIn("pushIdKey");
  const checks = decisionsOf({
    ...ask,
    atOrganizations: readAtOrganizationPairs(people),
    decisions,
    deleted: deletionsNow().refs,
    dismissed: readDismissedMatterPins(),
    dismissedChecks: readDismissedChecks(),
    fixes,
    fixing: fixingOf(held?.complaints?.(all) ?? []),
    heldByAgents: held?.read() ?? null,
    heldMatter: storedMatters.filter(
      (m) =>
        m.state === "ending_unconfirmed" && (m.closingRefs?.length ?? 0) > 0
    ),
    isForHandOut: (id) => forHandOut.has(id),
    isOwnerHolding: (id) => owned.has(id),
    isParked: (id) => parked.has(id),
    isWaiting: (id) => waiting.has(id),
    // Kept: shown, not retired, at or above KEEP_AT (what `observationStatusOf` calls active).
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
    places: readPlaces(),
    samePersons: samePersonPairsOf(people),
    titles,
    voices,
    where: new Map([
      ...where,
      ...records.episodes.map((m): [string, Where] => [
        m.id,
        { at: m.day, channel: "an episode", isHeard: false },
      ]),
    ]),
  });
  return inboxDecisionsOf(await withNetworkIdentities(checks, people), key);
}

/** The inbox's cards as finally shown (their network identities attached): with their push ids and opening part. */
export const inboxDecisionsOf = (
  identified: readonly Decision[],
  key: string
) =>
  identified.map((c) => ({
    ...c,
    contactsCard: c.contactsCard ?? null,
    openingPart: openingPartOf(c),
    pushId: pushIdOf(c.ref, key),
  }));
