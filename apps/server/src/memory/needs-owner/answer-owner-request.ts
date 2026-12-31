import { clock } from "../../core/clock";
import { cardMoved, notDone } from "../../core/refused";
import { readMonthlyUsd } from "../../core/settings";
import { isMatterCardRef } from "../../records/correction";
import { PersonRef } from "../../records/fields";
import type { ComputerHandoffSummary } from "../asks/computer-handoff";
import type { SentFrom } from "../asks/draft";
import { recordCorrection } from "../corrections/record-corrections";
import { nextLookOfMatter } from "../matters/matter-attention";
import { recordMatterControl, reopenMatter } from "../matters/matter-controls";
import {
  answerVoice,
  answerVoiceSamePerson,
  checkUntilOf,
  deferInLog,
  effectiveDeadlineOf,
  LATER,
  monthEndOf,
  NO_LONGER_OPEN,
  personIn,
  readVoice,
  thisIs,
  voiceTurn,
} from "../owner-requests/answer-owner-request-helpers";
import type {
  OwnerAnswer,
  Voice,
} from "../owner-requests/answer-owner-request-helpers";
import {
  laterKeyOf,
  laterMatterOf,
  laterUntilOf,
  readCardLaters,
  stepNotYetKeyOf,
} from "../owner-requests/defer-owner-request";
import type { Freshen, OnStep } from "../owner-requests/draft-send-parts";
import {
  effectiveAskAgainAtOf,
  laterInstructionOf,
  laterOf,
  laterOnOf,
} from "../owner-requests/later-time";
import type { AddEventByHisWord } from "../owner-requests/owner-request-add";
import {
  isLaterOptions,
  STALE_WORDS,
} from "../owner-requests/owner-request-version";
import type {
  LIFE_OWNER_REQUESTS,
  RequestForOwner,
} from "../owner-requests/requests-for-owner";
import type { HeldNow } from "../owner-requests/send-outcome";
import type { Answered } from "../owner-requests/submitted-request-events";
import { readAll } from "../owner-requests/submitted-request-state";
import {
  atOrganizationRefOf,
  readAtOrganizationPairs,
} from "../people/at-organization";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { samePersonPairOf } from "../people/same-person";
import type {
  EndByHisWord,
  LookForDone,
  RunAdminOnAnswer,
} from "./answer-submitted-request";
import { answerSubmittedRequest } from "./answer-submitted-request";
import { readVersionClosures } from "./submitted-request-version-reads";
import {
  isVoiceSamePersonRef,
  parseVoiceSamePersonRef,
} from "./voice-owner-requests";

export {
  LATER,
  NO_LONGER_OPEN,
  type OwnerAnswer,
} from "../owner-requests/answer-owner-request-helpers";

// His answer to a check (`answer_request_for_owner`, `bun life memory answer-request-for-owner`): one call for every kind. Each option goes to
// the writer its kind already has, and the line written names the check it settled (the request's id, the fact
// check's ref, the person, card or name, the matter's steps). A your move's Start and a request's `ends` option are
// the answers that act through host: it hands them in (`startAgent`, `end`, `addDirectoryEntry`), since only host reaches the
// agent service, the to-do list and his directory.

/** Asks the agent service to start an agent on `c`'s matter with the goal he saw as its brief (host: `changeRegisteredAgent`); gives the ask's ledger line id. */
export type StartAgent = (
  c: RequestForOwner,
  goal: string
) => Promise<{ ask: string }>;

/** Adds a person or an organization to his directory by the name he gave answering a check, with what it is to him (host: `addDirectoryEntryByHisWord`); gives its ref. */
export type AddDirectoryEntry = (
  kind: "person" | "organization",
  name: string,
  fields?: { relation?: string }
) => Promise<string>;

/** Adds a person of his directory to an organization of it with a role, by his Yes on an at organization card (host: `addOrganizationPersonByHisWord`); gives what was done. */
export type AddOrganizationPerson = (
  organization: string,
  person: string,
  role: string
) => Promise<string>;

/** Ends by his word a your move card's step (its matter with it when the last open one), on its Mark step done or Drop (read by host before the plan: host's `closingOf` and `endByHisWord`); gives the lines written. */
export type EndYourMove = () => Promise<unknown[]>;

/** Ends by his word an ending card's closing matter and any open linked to-dos (`endByHisWord`); gives the lines written. */
export type EndEnding = () => Promise<unknown[]>;

/**
 * His "Check Messages again" (`run-check`) on the Messages automation fix ask (host: `checkMessagesAutomation`):
 * `messages-check` once the live test started, or Life's `done-seen` `not_found` (with `computerHandoff` and Life's
 * words) when Accessibility or Automation is off and the step was put in Life's menu bar on his computer.
 */
export type CheckMessagesAutomation = (ref?: string) => Promise<
  | { at: string; kind: "messages-check" }
  | {
      at: string;
      computerHandoff?: ComputerHandoffSummary;
      kind: "done-seen";
      line: string;
      state: "not_found";
    }
>;

/**
 * His "Show on my computer" on the Messages permission card leaves the card open until fixed. Never starts a
 * live Messages test; if live access is already complete on a stale Messages card, returns a ready notice instead.
 */
export type ShowMessagesAutomationOnComputer = (ref: string) => Promise<{
  at: string;
  computerHandoff?: ComputerHandoffSummary;
  kind: "done-seen";
  line: string;
  state: "not_found";
}>;

/** Changes his settings on his answer to a card (host: the settings gate's `changeSetting`, confirmed by the card). */
export type ChangeSettingByCard = (
  changes: { key: string; value: unknown }[],
  allowedBy: string
) => Promise<unknown>;

/** What a writer is given besides the check and his answer: a voice's queue item with the people it was read with, the steps to report, the agent service's start, a your move's end, the settings gate and the Messages automation check (his phone's own `answer_request_for_owner` only). */
interface WriterExtras {
  addDirectoryEntry?: AddDirectoryEntry;
  addOrganizationPerson?: AddOrganizationPerson;
  changeSetting?: ChangeSettingByCard;
  checkMessagesAutomation?: CheckMessagesAutomation;
  endEnding?: EndEnding;
  endYourMove?: EndYourMove;
  onStep?: OnStep;
  showMessagesAutomationOnComputer?: ShowMessagesAutomationOnComputer;
  startAgent?: StartAgent;
  voice?: Voice;
}

type Writer = (
  c: RequestForOwner,
  a: OwnerAnswer,
  x: WriterExtras
) => Promise<unknown[]>;

/**
 * A name his app typed as `person`, read as the one person it names, so his answer is never written against a guess: only
 * by his own word, his truth/ or his Contacts, and only a name no two of them share. Gives the answer with that person's
 * ref and their name, to show what was recorded; a `person:<id>`, or no person, passes as it is.
 */
async function resolveTypedPerson(a: OwnerAnswer, read?: People) {
  if (!a.person || PersonRef.safeParse(a.person).success) {
    return { a, recordedAs: undefined };
  }
  const people = read ?? (await readPeople());
  const r = people.readingNow(a.person);
  if (!r || r.by === "guess" || (r.isShared && r.by !== "his word")) {
    throw notDone(
      `Life doesn't know who "${a.person}" is for sure; pick from the card or use their full name.`
    );
  }
  return { a: { ...a, person: r.ref }, recordedAs: people.nameOf(r.ref) };
}

/** Who an answer that takes "person or name" names: its `person`, else his new person's `name` (`partyNamed`), his `note` as who they are. */
const namedIn = (a: OwnerAnswer, x: WriterExtras) =>
  a.name ? partyNamed(a.name, "person", x, a.note) : personIn(a);

/**
 * The one party of `kind` his word, truth/ or Contacts already holds by `name`, else a new `kind` added to his directory
 * with what it is to him (`addDirectoryEntry`, his own token's answer only). A party of the other kind by that name is
 * refused, never reused nor doubled.
 */
async function partyNamed(
  name: string,
  kind: "person" | "organization",
  x: WriterExtras,
  relation?: string
) {
  const people = await readPeople();
  const r = people.readingNow(name);
  if (r && r.by !== "guess" && !r.isShared) {
    if (people.isOrganization(r.ref) !== (kind === "organization")) {
      throw notDone(
        `"${name}" is already ${kind === "organization" ? "a person" : "an organization"} he knows.`
      );
    }
    return r.ref;
  }
  if (!x.addDirectoryEntry) {
    throw notDone(
      `Life knows no one called "${name}"; add them to his directory first.`
    );
  }
  return await x.addDirectoryEntry(kind, name, relation ? { relation } : {});
}

const correct = (said: object[], a: OwnerAnswer) =>
  Promise.all(
    said.map((s) =>
      recordCorrection({ ...s, ...(a.note ? { note: a.note } : {}) })
    )
  );

/** His "I don't care" on one of Life's own questions: that question (`ref`) is never asked again (`owner-request-dismissed`), as his words through Ask Life dismiss it. */
const dismissedOf = (c: Pick<RequestForOwner, "ref">, a: OwnerAnswer) =>
  correct([{ kind: "owner-request-dismissed", ref: c.ref }], a);

/** The pair an at organization card asks about, while Life still finds it as he saw it, its role too (its ref). */
async function atOrganizationNow(c: Pick<RequestForOwner, "ref">) {
  const found = readAtOrganizationPairs(await readPeople()).find(
    (p) => atOrganizationRefOf(p) === c.ref
  );
  if (!found) {
    throw new Error(NO_LONGER_OPEN);
  }
  return found;
}

/**
 * His Later on check `c`: one `deferred` correction by its ref, plus its `Matter` if any held the same way. A
 * Later with a time of its own (his `until`, the card's persisted `askAgainAt`, his `later` instruction, home, or the
 * check's deadline) snoozes until that time (never after a known future deadline); one with none defers the matter.
 */
const deferOf = (c: RequestForOwner, a: OwnerAnswer) => {
  const now = clock();
  const futureDeadline = effectiveDeadlineOf(c, now);
  const on = { ...laterOnOf(c), deadline: futureDeadline };
  const persisted = effectiveAskAgainAtOf(c.askAgainAt, futureDeadline, now);
  const instruction = laterInstructionOf(on, now);
  const isHome = instruction?.home === true;
  const isDated =
    (a.until !== undefined && a.until !== "") ||
    persisted !== null ||
    isHome ||
    instruction?.times !== undefined ||
    (c.deadline ?? "") !== "" ||
    futureDeadline !== null;
  const matterId = on.matter?.id;
  const { until, written } = deferInLog(
    matterId,
    isDated,
    a.note,
    (d) =>
      a.until ??
      persisted ??
      (d?.now && nextLookOfMatter(d.now)) ??
      laterOf(on, now, instruction)
  );
  // A matter's own card (`move:<id>/…`, `matter_<id>`) keeps its Later in the matter log alone (unless waiting for home).
  if (written && isMatterCardRef(c.ref) && !(isHome && !a.until)) {
    return Promise.resolve([written]);
  }
  return correct(
    [
      {
        kind: "deferred",
        ref: c.ref,
        until,
        ...(isHome && !a.until ? { home: true } : {}),
        ...(matterId ? { matter: matterId } : {}),
      },
    ],
    a
  );
};

/**
 * His "Not yet" on a `your move` or `ending` check: keeps the step and matter open with its due date untouched (never
 * writes a matter `defer` or `snooze` control), and persists the exact return time `until` (his `until`, else the
 * card's persisted `askAgainAt`, else bounded strictly before any known future deadline).
 */
const notYetOf = (c: RequestForOwner, a: OwnerAnswer) => {
  const now = clock();
  const deadline = effectiveDeadlineOf(c, now);
  const on = { ...laterOnOf(c), deadline };
  const persisted = effectiveAskAgainAtOf(c.askAgainAt, deadline, now);
  const until = a.until ?? persisted ?? laterOf(on, now, undefined);
  const matterId =
    c.matter?.id ?? (c.ref.startsWith("matter_") ? c.ref : undefined);
  return correct(
    [
      {
        kind: "step-not-yet",
        ...(matterId === undefined ? {} : { matter: matterId }),
        ref: c.ref,
        ...((c.subject ?? "") === "" ? {} : { step: c.subject ?? undefined }),
        until,
      },
    ],
    a
  );
};

/**
 * His Undo of his Later or "Not yet" on check `ref`: the hold lifted now, the matter a Later held (`laterMatterOf`)
 * snoozed until now (which its fold reads as lifted), and a lifting `step-not-yet` / `deferred` line when one holds it;
 * none while nothing holds it.
 */
export async function liftLaterOf(ref: string) {
  if (!laterUntilOf(ref)) {
    return;
  }
  const at = clock().toISOString();
  const cards = readCardLaters();
  const written: unknown[] = [];
  const notYetKey = stepNotYetKeyOf(ref);
  if (cards.stepNotYet.has(notYetKey)) {
    written.push(
      ...(await correct([{ kind: "step-not-yet", ref, until: at }], {
        options: [],
      }))
    );
  }
  const matterId = laterMatterOf(ref);
  if (ref.startsWith("move:") && matterId && cards.stepNotYet.has(matterId)) {
    written.push(
      ...(await correct([{ kind: "step-not-yet", ref: matterId, until: at }], {
        options: [],
      }))
    );
  }
  if (cards.deferred.has(laterKeyOf(ref))) {
    written.push(
      ...(await correct([{ kind: "deferred", ref, until: at }], {
        options: [],
      }))
    );
  }
  const lifted =
    matterId && (written.length === 0 || cards.deferred.has(laterKeyOf(ref)))
      ? recordMatterControl(matterId, { kind: "snooze", until: at })
      : undefined;
  if (lifted?.now) {
    written.push(lifted.now);
  }
  return written;
}

/** His answer to an ending check: written on its matter (`write`), the one kind of ending check left. */
function endingOf<T>(ref: string, write: (id: string) => T | null | undefined) {
  const done = ref.startsWith("matter_") ? write(ref) : null;
  if (!done) {
    throw notDone(`no open ending question ${ref}.`);
  }
  return done;
}

/** Mark step done or Drop on a your move card: only through his own answer_request_for_owner, which gives `endYourMove`. */
function endYourMoveOf(x: WriterExtras) {
  if (!x.endYourMove) {
    throw notDone(
      "Mark step done and Drop come only through his own answer_request_for_owner."
    );
  }
  return x.endYourMove();
}

/** What each option of Life's guesses writes, by group; typed by `LIFE_OWNER_REQUESTS`, so every option has its writer. */
const WRITERS: {
  [G in keyof typeof LIFE_OWNER_REQUESTS]: Record<
    | (typeof LIFE_OWNER_REQUESTS)[G]["options"][number]["id"]
    // Still accepted from installed builds, no longer offered.
    | (G extends "voice" ? "not-anyone-i-know" : never),
    Writer
  >;
} = {
  // Bound to the pair he saw, while Life still finds it (`readAtOrganizationPairs`): Yes adds the link to his directory
  // (his own token's answer_request_for_owner only), No is his `not-at-organization`, so the pair is never asked again.
  "at organization": {
    "not-at-organization": async (c, a) => {
      const { organization, person } = await atOrganizationNow(c);
      return await correct(
        [{ kind: "not-at-organization", organization, person }],
        a
      );
    },
    yes: async (c, _a, x) => {
      if (!x.addOrganizationPerson) {
        throw notDone(
          "Yes comes only through his own answer_request_for_owner."
        );
      }
      const { organization, person, role } = await atOrganizationNow(c);
      return [await x.addOrganizationPerson(organization, person, role)];
    },
  },
  "contacts card": {
    "same-person": async (c, a, x) =>
      await correct(
        [{ from: c.ref, kind: "same-person", to: await namedIn(a, x) }],
        a
      ),
  },
  ending: {
    false: async (c, a) => {
      const reopened = endingOf(c.ref, reopenMatter);
      const held = await notYetOf(c, a);
      return [reopened, ...held];
    },
    outdated: async (c, _a, x) =>
      x.endEnding
        ? await x.endEnding()
        : [
            endingOf(
              c.ref,
              (id) => recordMatterControl(id, { kind: "handled" })?.now
            ),
          ],
  },
  // A fix ask: Raise doubles the monthly amount (`changeSetting`, his answer its confirm); Keep holds it until the month's end; Later, Life's
  // time. Only the Messages permission card can place a step on the computer.
  fix: {
    keep: (c, a) =>
      correct([{ kind: "deferred", ref: c.ref, until: monthEndOf() }], a),
    later: deferOf,
    raise: async (c, _a, x) => {
      const monthly = readMonthlyUsd();
      if (monthly === undefined) {
        throw notDone("no monthly amount is set.");
      }
      if (!x.changeSetting) {
        throw notDone("his settings change only from his app.");
      }
      return [
        await x.changeSetting(
          [{ key: "budget.monthlyUsd", value: monthly * 2 }],
          `his answer "Raise" to "${c.question}"`
        ),
      ];
    },
    "run-check": async (c, _a, x) => {
      if (
        !(
          c.ref.startsWith("fix:messages-automation/") &&
          c.options.some((o) => o.id === "run-check")
        )
      ) {
        throw notDone("this card does not run a live check.");
      }
      if (x.checkMessagesAutomation === undefined) {
        throw notDone("only his own app checks his computer.");
      }
      return [await x.checkMessagesAutomation(c.ref)];
    },
    "show-on-computer": async (c, _a, x) => {
      if (
        !c.ref.startsWith("fix:messages-automation/") ||
        x.showMessagesAutomationOnComputer === undefined
      ) {
        throw notDone("only his own app shows steps on his computer.");
      }
      return [await x.showMessagesAutomationOnComputer(c.ref)];
    },
  },
  "guessed person": {
    // His "I don't care": this guess is never asked again, and Life keeps it; another going by the same name still is.
    "not-relevant": dismissedOf,
    "same-person": async (c, a, x) =>
      await correct(
        [{ from: c.ref, kind: "same-person", to: await namedIn(a, x) }],
        a
      ),
    // One name or handle is enough: his `this-is` to the guess is what confirms it (`guessTestOf`).
    "this-is": (c, a) =>
      correct(
        c.about
          .slice(0, 1)
          .map((n) => ({ kind: "this-is", nameOrHandle: n, person: c.ref })),
        a
      ),
  },
  name: {
    "not-relevant": dismissedOf,
    // His name for it (default the card's first name) and his words as what it is to him; each name of the card is it.
    organization: async (c, a, x) => {
      const party = await partyNamed(
        a.name ?? c.about[0] ?? "",
        "organization",
        x,
        a.note
      );
      return await correct(
        c.about.map((n) => ({
          kind: "this-is",
          nameOrHandle: n,
          person: party,
        })),
        a
      );
    },
    "this-is": async (c, a, x) => {
      const person = await namedIn(a, x);
      return await correct(
        c.about.map((n) => ({ kind: "this-is", nameOrHandle: n, person })),
        a
      );
    },
  },
  // Bound to the pair he saw (`samePersonRefOf` or acoustic `voice:same-person:`): "Same person" folds the guess
  // (or merges voice profiles); "Different" refuses/dismisses the pair so it is never asked again.
  "same person": {
    "not-this-person": (c, a, { voice }) => {
      const voicePair = parseVoiceSamePersonRef(c.ref);
      if (voicePair) {
        return answerVoiceSamePerson(voice, "different_people", voicePair);
      }
      return correct(
        c.about.map((n) => ({
          kind: "not-this-person",
          nameOrHandle: n,
          person: samePersonPairOf(c.ref).other,
        })),
        a
      );
    },
    "same-person": (c, a, { voice }) => {
      const voicePair = parseVoiceSamePersonRef(c.ref);
      if (voicePair) {
        return answerVoiceSamePerson(voice, "same_person", voicePair);
      }
      const { guess, other } = samePersonPairOf(c.ref);
      return correct([{ from: guess, kind: "same-person", to: other }], a);
    },
  },
  voice: {
    "different-people": (_c, _a, { voice }) =>
      answerVoice(voice, () => ({
        kind: "several",
        people: [],
        unknown: false,
      })),
    // "Yes" to the guess in use: the person the voice server suggests (the check's `subject`).
    "is-them": (c, a, { voice }) => {
      if (a.name || (a.person && a.person !== c.subject)) {
        throw notDone(
          `"Yes" names the person on ${c.ref}; another person or a name goes with "Someone else…".`
        );
      }
      return answerVoice(
        voice,
        (i) => thisIs(i, c, { ...a, person: c.subject ?? undefined }),
        a.excludeVoices
      );
    },
    media: (_c, a, { voice }) =>
      answerVoice(voice, () => ({ kind: "media" }), a.excludeVoices),
    "not-anyone-i-know": (_c, a, { voice }) =>
      answerVoice(voice, () => ({ kind: "stranger" }), a.excludeVoices),
    "not-relevant": (_c, a, { voice }) =>
      answerVoice(voice, () => ({ kind: "not_relevant" }), a.excludeVoices),
    "this-is": (c, a, { voice }) =>
      answerVoice(voice, (v) => thisIs(v, c, a), a.excludeVoices),
  },
  // Done, Drop and Hand over act through host (`endYourMove`, `startAgent`), only as the card offers them now.
  // "Not yet" keeps the step open with its due date unchanged and persists the return time (`notYetOf`).
  "your move": {
    done: (_c, _a, x) => endYourMoveOf(x),
    drop: (_c, _a, x) => endYourMoveOf(x),
    "not-yet": notYetOf,
    start: async (c, a, x) => {
      if (!(x.startAgent && c.options.some((o) => o.id === "start"))) {
        throw notDone(
          "Hand over comes only through his own answer_request_for_owner, while the request offers it."
        );
      }
      return [await x.startAgent(c, a.note ?? "")];
    },
  },
};

/** What card `ref`'s closing options would close as its version reads it (`readVersionClosures`), for the version check in the answer's own turn. */
const readVersionClosuresOfCard = async (ref: string) => {
  const stored = readAll().get(ref);
  return stored ? await readVersionClosures(stored) : undefined;
};

/**
 * Records his answer to the open check `check` (host finds it: `readOpenRequestForOwner`) through its kind's writer (a request's
 * draft is sent only `via` his app); returns the check, the lines written and, for a voice, its queue item. `onStep`
 * hears `recorded` once they are, and a send's or a start's own steps; `answerKey` is his app's key for this tap, kept on a
 * request's answer; `startAgent` (a your move's Start), `end` (a request's `ends` option), `look` (its `looks` option) and `addDirectoryEntry` (a new
 * person or organization he names, `partyNamed`), `addOrganizationPerson` (an at organization card's Yes) and `checkMessagesAutomation` (the Messages automation fix ask's "Check Messages again" / `run-check`, his phone's alone) are given only for his own token's `answer_request_for_owner`. Throws when the
 * option is not one of its own.
 */
type AgentQuestionOptions = {
  add?: AddEventByHisWord;
  answerKey?: string;
  deliver?: Parameters<typeof answerSubmittedRequest>[3] extends
    | { deliver?: infer D }
    | undefined
    ? D
    : never;
  end?: EndByHisWord;
  expectedDraftVersion?: string;
  freshen?: Freshen;
  grant?: string;
  fromScheduled?: "fire" | "send_at_once";
  heldNow?: HeldNow;
  /** Only from his phone's `POST /admin/run`, once macOS accepted the password, with `run`. */
  isAdminApproved?: true;
  purchase?: Answered["purchase"];
  isOwnerApp?: boolean;
  /** Only from his paired phone app after Face ID, a fingerprint or the phone's lock passed (`isHisPhone` and `ownerVerified: true`). */
  isOwnerVerified?: true;
  /** Only from his card's own sign-in form, once the site showed him signed in (`signInByHisWord`). */
  isSignedIn?: true;
  look?: LookForDone;
  onStep?: OnStep;
  run?: RunAdminOnAnswer;
  scheduledAt?: string;
  /** Only from his paired phone app: a draft answered on its chat's page, or elsewhere in the app. */
  sentFrom?: SentFrom;
};

async function answerAgentQuestion(
  check: RequestForOwner,
  a: OwnerAnswer,
  via: Answered["via"],
  isActing: boolean,
  {
    add,
    answerKey,
    deliver,
    end,
    expectedDraftVersion,
    freshen,
    grant,
    fromScheduled,
    heldNow,
    purchase,
    isOwnerApp,
    isAdminApproved,
    isOwnerVerified,
    isSignedIn,
    look,
    onStep,
    run,
    scheduledAt,
    sentFrom,
  }: AgentQuestionOptions
) {
  const { ref } = check;
  return {
    answer: a,
    check,
    // The entry checks the version his answer names against the card as shown (`card_moved`), before any write.
    done: await answerSubmittedRequest(ref, a.options, a.note, {
      add,
      answerKey,
      ...(deliver === undefined ? {} : { deliver }),
      end,
      ...(expectedDraftVersion === undefined ? {} : { expectedDraftVersion }),
      freshen,
      grant,
      ...(fromScheduled === undefined ? {} : { fromScheduled }),
      heldNow,
      purchase,
      isOwnerApp,
      ...(isAdminApproved === true ? { isAdminApproved, run } : {}),
      ...(isOwnerVerified === true ? { isOwnerVerified } : {}),
      ...(isSignedIn === true ? { isSignedIn } : {}),
      look,
      onStep,
      ...(scheduledAt === undefined ? {} : { scheduledAt }),
      sentFrom,
      ...(isActing
        ? {
            version: {
              closures: await readVersionClosuresOfCard(ref),
              named: a.cardVersion,
              shown: check.cardVersion,
            },
          }
        : {}),
      via,
    }),
    item: undefined,
    recordedAs: undefined,
    ref,
  };
}

export async function answerRequestForOwner(
  check: RequestForOwner,
  a: OwnerAnswer,
  via: Answered["via"],
  {
    addDirectoryEntry,
    addOrganizationPerson,
    add,
    answerKey,
    changeSetting,
    checkMessagesAutomation,
    deliver,
    end,
    endEnding,
    endYourMove,
    expectedDraftVersion,
    freshen,
    grant,
    fromScheduled,
    heldNow,
    purchase,
    isOwnerApp,
    isAdminApproved,
    isOwnerVerified,
    isSignedIn,
    look,
    onStep,
    run,
    scheduledAt,
    sentFrom,
    showMessagesAutomationOnComputer,
    startAgent,
  }: Omit<WriterExtras, "voice"> & AgentQuestionOptions = {}
) {
  const { ref } = check;
  // Before Later, which keeps his note as a deferral's words: a sign-in or admin card takes none, so no password lands there.
  const secretNeed = check.needs?.find(
    (n): boolean => n.kind === "signin" || n.kind === "admin"
  );
  if (
    a.note !== undefined &&
    check.group === "agent question" &&
    check.options.some((o) => o.pays === true || o.purchaseReport !== undefined)
  )
    throw notDone("A purchase takes no words.");
  if (a.note !== undefined && a.note !== "" && secretNeed) {
    throw notDone(
      `${secretNeed.kind === "admin" ? "an admin" : "a sign-in"} card takes no words: pick one of its options.`
    );
  }
  if (a.options.length === 1 && a.options[0] === LATER) {
    checkUntilOf(a, check);
    const done = await deferOf(check, a);
    onStep?.("recorded");
    return {
      answer: a,
      check,
      done,
      item: undefined,
      recordedAs: undefined,
      ref,
    };
  }
  const isActing = !isLaterOptions(a.options, check.group);
  if (isActing && a.cardVersion !== check.cardVersion) {
    throw cardMoved(STALE_WORDS);
  }
  // Checked after `cardVersion` so an answer tapped after a shown `askAgainAt` passed returns `card_moved` (re-show) instead of a past-time error.
  checkUntilOf(a, check);
  if (check.group === "agent question") {
    return await answerAgentQuestion(check, a, via, isActing, {
      add,
      answerKey,
      deliver,
      end,
      expectedDraftVersion,
      freshen,
      grant,
      fromScheduled,
      heldNow,
      purchase,
      isOwnerApp,
      isAdminApproved,
      isOwnerVerified,
      isSignedIn,
      look,
      onStep,
      run,
      scheduledAt,
      sentFrom,
    });
  }
  const writers: Partial<Record<string, Writer>> = WRITERS[check.group];
  const [option = "", ...more] = a.options;
  const write = Object.hasOwn(writers, option) ? writers[option] : undefined;
  if (!write || more.length > 0) {
    throw notDone(`pick one of ${Object.keys(writers).join(", ")} for ${ref}.`);
  }
  const answer = async (read?: Voice) => {
    const typed = await resolveTypedPerson(a, read?.people);
    const done = await write(check, typed.a, {
      addDirectoryEntry,
      addOrganizationPerson,
      changeSetting,
      checkMessagesAutomation,
      endEnding,
      endYourMove,
      onStep,
      showMessagesAutomationOnComputer,
      startAgent,
      voice: read,
    });
    return { done, typed, voice: read };
  };
  // A voice (including an acoustic same-person merge card) is read and answered in its turn: each reads the voice server's queue after the answer before it landed.
  const isVoiceCard =
    check.group === "voice" || isVoiceSamePersonRef(check.ref);
  const { done, typed, voice } = await (isVoiceCard
    ? voiceTurn(async () => await answer(await readVoice(check)))
    : answer());
  if (done.length === 0) {
    throw notDone(`${ref} names no one to correct.`);
  }
  onStep?.("recorded");
  return {
    answer: typed.a,
    check,
    done,
    item: voice?.item,
    recordedAs: typed.recordedAs ?? a.name,
    ref,
  };
}

export type { EndByHisWord, LookForDone } from "./answer-submitted-request";
export { resolveOptionClosureOf } from "./owner-request-context";

export { withdrawDraftsAnsweredInChat } from "./answered-himself";

export type { BubbleEdit } from "./hand-edit";
export { editDraftByHand } from "./hand-edit";
export {
  askRevision,
  isRevisableOf,
  stopRevision,
} from "./owner-request-revision";
export {
  recordDeliveredIfPending,
  recordDoneSeenIfOpen,
} from "./checked-background-writes";

export { atOrganizationPairOf } from "../people/at-organization";
