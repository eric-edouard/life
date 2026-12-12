import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { log } from "../../core/log";
import { answeredAlready, cardMoved, notDone } from "../../core/refused";
import { isNewMessageDraft } from "../asks/draft";
import { takeMattersHeAnswered } from "./answered-himself";
import { isPending, isSameChat } from "./draft-contest";
import { sendDraft } from "./draft-send";
import type { Freshen, OnStep } from "./draft-send-parts";
import type { AddEventByHisWord, RunApifyByHisWord } from "./owner-request-add";
import { sendOnAnswer } from "./owner-request-send";
import { STALE_WORDS } from "./owner-request-version";
import { appendWithdrawals } from "./submit-owner-request";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  Added,
  Answered,
  DECISIONS,
  DECISIONS_VERSION,
  DoneSeen,
  doneSeenShownOf,
  Ended,
  isOwnerComposedMessage,
  Ran,
  SendFailed,
  withdrawnOf,
} from "./submitted-request-events";
import type { Act } from "./submitted-request-state";
import {
  actDueOf,
  actOfOption,
  isPlainNoOf,
  isRevisingOf,
  readAll,
} from "./submitted-request-state";
import {
  agentQuestionsNow,
  readOpenSubmittedRequest,
} from "./submitted-requests";

// His answer to a card (submitted-requests.ts) and the act it runs, each with its outcome line: his Send of its draft
// (`sendDraft`, the only caller), withdrawing every other card into its chat first; an end, an add, a run or a look.

/** Closes the step or matter of the decision `d` by his word (host: `endByHisWord`); throws when it could not. */
export type EndByHisWord = (
  d: Omit<SubmittedRequestForOwner, "state">
) => Promise<unknown>;

/** What makes the acts an answer would do refused, in words; false when none is. */
function actProblemOf(
  acts: (Act | undefined)[],
  via: Answered["via"],
  can: { canAdd: boolean; canEnd: boolean; canLook: boolean; canRun: boolean }
) {
  const own =
    "only on his own answer, through `answer_request_for_owner` in his app.";
  return (
    (acts.includes("send") &&
      via !== "connector" &&
      `a draft is sent ${own}`) ||
    (acts.includes("add") && !can.canAdd && `an event is added ${own}`) ||
    (acts.includes("run") && !can.canRun && `an Apify run starts ${own}`) ||
    (acts.includes("end") && !can.canEnd && `a step is closed ${own}`) ||
    (acts.includes("look") &&
      !can.canLook &&
      `Life looks for a step done ${own}`)
  );
}

/** What makes an answer to `d` refused, in words; false when nothing does. An act (`actOfOption`) is his own app's alone: a send `via` the connector, an end or a look only where host gives `end` or `look` (`canEnd`, `canLook`). */
function answerProblemOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  options: string[],
  note: string | undefined,
  {
    canAdd,
    canEnd,
    canLook,
    canRun,
    now,
    via,
  }: {
    canAdd: boolean;
    canEnd: boolean;
    canLook: boolean;
    canRun: boolean;
    now: Date;
    via: Answered["via"];
  }
) {
  const unknown = options.filter((o) => !d.options.some((x) => x.id === o));
  const picked = d.options.filter((o) => options.includes(o.id));
  const acts = picked.map((o) => actOfOption(d, o));
  const wordless = note ? undefined : picked.find((o) => o.takes);
  return (
    (unknown.length > 0 &&
      `${unknown.join(", ")} not among ${d.id}'s options.`) ||
    (options.length === 0 &&
      !note &&
      "pick an option or give his words as `note`.") ||
    (!d.multiSelect &&
      new Set(options).size > 1 &&
      "this card takes one pick.") ||
    (d.multiSelect &&
      options.length > 1 &&
      picked.some(isPlainNoOf) &&
      "its plain no is picked alone.") ||
    (acts.includes("send") &&
      isRevisingOf(d, now) &&
      "he asked to change its draft: the new one comes first.") ||
    actProblemOf(acts, via, { canAdd, canEnd, canLook, canRun }) ||
    (wordless && `${wordless.id} takes his words: give them as \`note\`.`)
  );
}

/** Looks once for the card `d`'s step done (host: `lookForDone`): seen (with the event that shows it, when one does), a `maybe` to put to him, or undefined; throws when it could not look. On an access card, a step still missing is shown on his Mac (its prompt or its System Settings pane): what his "I'm at my Mac" asks. */
export type LookForDone = (
  d: Omit<SubmittedRequestForOwner, "state">
) => Promise<
  Pick<DoneSeen, "eventId" | "paidAt" | "payee" | "state"> | undefined
>;

/** Appends Life's outcome of a look for `id`'s step done: `seen` with its event, a `maybe`, or `not_found` (with the look's error). Never his answer. */
export function recordDoneSeen(
  id: string,
  outcome: Pick<DoneSeen, "error" | "eventId" | "paidAt" | "payee" | "state">,
  now = clock()
) {
  const line: DoneSeen = {
    at: now.toISOString(),
    id,
    kind: "done-seen",
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  };
  appendJsonl(DECISIONS, DoneSeen, [line]);
  return line;
}

/** His answer's look (`look`): `looking`, then its outcome line (`done_seen`); a failed look found nothing, with its error. */
async function lookOnAnswer(
  d: Omit<SubmittedRequestForOwner, "state">,
  look: LookForDone,
  onStep?: OnStep
) {
  onStep?.("looking");
  const outcome = await look(d).then(
    (seen) => seen ?? { state: "not_found" as const },
    (e: Error) => ({ error: e.message, state: "not_found" as const })
  );
  const line = recordDoneSeen(d.id, outcome);
  onStep?.("done_seen", doneSeenShownOf(line, d.needs) ?? undefined);
  return line;
}

/** Runs the act of his answer that writes outside Life (`end` closes the step or matter, `add` writes the calendar event, `run` starts the Apify run) and appends its outcome line, `ended`, `added` or `ran`, with the error when it failed. Never retried. */
async function settleOnAnswer(
  kind: "added" | "ended" | "ran",
  d: Omit<SubmittedRequestForOwner, "state">,
  run: () => Promise<unknown>,
  onStep?: OnStep
) {
  // A run gives its id, an add its event and calendar (`AddEventByHisWord`), an end nothing kept.
  const outcome = await run().then(
    (r) =>
      ({
        added: r as Pick<Added, "account" | "calendar" | "eventId">,
        ended: {},
        ran: { runId: r },
      })[kind],
    (e: Error) => ({ error: e.message })
  );
  const line = {
    at: clock().toISOString(),
    id: d.id,
    kind,
    schemaVersion: DECISIONS_VERSION,
    ...outcome,
  } as Added | Ended | Ran;
  appendJsonl(DECISIONS, z.union([Added, Ended, Ran]), [line]);
  onStep?.(kind, "error" in line ? { error: line.error } : undefined);
  return line;
}

/**
 * His Send of a new message (`isNewMessageDraft`, an agent's card or his typed one) withdraws every other card into its chat
 * first, open or waiting (the one it `replaces`, any other a contest opened): one draft per chat when it goes. A
 * reaction or edit, typed or an agent's, contests nothing. His typed card's words in their place: he answered himself, as in the chat (`withdrawDraftsAnsweredInChat`),
 * so each withdrawn card's matter becomes his (`take`); his pick of one agent's draft over another's is no answer of his own.
 */
function preemptChatOf(d: Omit<SubmittedRequestForOwner, "state">, now: Date) {
  if (!isNewMessageDraft(d.draft)) {
    return;
  }
  const preempted = agentQuestionsNow(now, {
    includeOwnerComposedMessages: true,
  }).filter((x) => x.id !== d.id && isPending(x) && isSameChat(x, d));
  appendWithdrawals(
    preempted.map((x) =>
      withdrawnOf(x.id, now, "he sent a newer draft into its chat instead", {
        replacedBy: d.id,
      })
    ),
    "send"
  );
  if (isOwnerComposedMessage(d)) {
    takeMattersHeAnswered(
      preempted.map((x) => x.matter),
      now
    );
  }
}

/** Card `d`'s newest read-time void, when the stored answer is the one it voided: never another process's answer just written. */
export const unstoredVoidOf = (
  d: Pick<SubmittedRequestForOwner, "voided">,
  storedAnswer: Answered | undefined
): NonNullable<SubmittedRequestForOwner["voided"]>[number] | undefined => {
  const last = d.voided?.at(-1);
  return storedAnswer && isDeepStrictEqual(storedAnswer, last?.answer)
    ? last
    : undefined;
};

/**
 * Records his answer to an open decision: option ids, or none with his words. The first answer stands; a second is
 * refused, unless its send ended `not sent:` (then the card is open and the next answer is the first). When it is a
 * draft's outgoing option alone, through his app (`via` connector), Life sends the draft once (`deliver`) and records
 * the outcome: the answer is written first, so a repeated or concurrent answer never sends again. When it is an `ends`
 * option alone, `end` (host's `endByHisWord`, given only for his own token's `answer_request_for_owner`) closes its step or matter
 * once, and the `ended` line records it. `onStep` hears `recorded` and then the act's own steps (an end's: `ended`).
 */
export async function answerSubmittedRequest(
  id: string,
  options: string[],
  note?: string,
  {
    add,
    answerKey,
    deliver = sendDraft,
    end,
    freshen,
    look,
    now = clock(),
    onStep,
    run,
    version,
    via = "session",
  }: {
    add?: AddEventByHisWord;
    answerKey?: string;
    deliver?: typeof sendDraft;
    end?: EndByHisWord;
    freshen?: Freshen;
    look?: LookForDone;
    now?: Date;
    onStep?: OnStep;
    run?: RunApifyByHisWord;
    /** The card's version his answer names (`named`) and the version of the card as Life shows it now (`shown`): a moved card is refused before anything is written. */
    version?: { named?: string; shown: string };
    via?: Answered["via"];
  } = {}
) {
  if (version && version.named !== version.shown) {
    throw cardMoved(STALE_WORDS);
  }
  const d = readOpenSubmittedRequest(id, now, {
    includeOwnerComposedMessages: true,
  });
  const problem = answerProblemOf(d, options, note, {
    canAdd: Boolean(add),
    canEnd: Boolean(end),
    canLook: Boolean(look),
    canRun: Boolean(run),
    now,
    via,
  });
  if (problem) {
    throw notDone(`${problem}`);
  }
  const line: Answered = {
    at: now.toISOString(),
    ...(answerKey ? { answerKey } : {}),
    id,
    kind: "answered",
    ...(note ? { note } : {}),
    options,
    schemaVersion: DECISIONS_VERSION,
    via,
  };
  // A void worked out only when read (a look that never finished, a send whose turn never came): write its outcome
  // line, so the stored fold voids the old answer too and this one is kept.
  const voidedNow = unstoredVoidOf(d, readAll().get(id)?.answer);
  if (voidedNow?.doneSeen) {
    appendJsonl(DECISIONS, DoneSeen, [voidedNow.doneSeen]);
  } else if (voidedNow?.notSent) {
    appendJsonl(DECISIONS, SendFailed, [voidedNow.notSent]);
  }
  appendJsonl(DECISIONS, Answered, [line]);
  const stored = readAll().get(id);
  if (!(stored && isDeepStrictEqual(stored.answer, line))) {
    throw answeredAlready(`${id} was answered already.`);
  }
  log("decision.answered", { id, note: !!note, options: options.length, via });
  onStep?.("recorded");
  return [
    line,
    ...(await actOnAnswer(
      { ...stored, answer: line },
      d.doneSeen,
      { add, deliver, end, freshen, look, onStep, run },
      now
    )),
  ];
}

/** The act his recorded answer `line` on card `stored` is due (`actDueOf`), run once: an act outside Life with its outcome line, the look for it done, or the send of its draft; none when nothing is due or its writer isn't given. */
async function actOnAnswer(
  stored: Omit<SubmittedRequestForOwner, "state"> & { answer: Answered },
  seenBefore: SubmittedRequestForOwner["doneSeen"],
  {
    add,
    deliver,
    end,
    freshen,
    look,
    onStep,
    run,
  }: {
    add?: AddEventByHisWord;
    deliver: typeof sendDraft;
    end?: EndByHisWord;
    freshen?: Freshen;
    look?: LookForDone;
    onStep?: OnStep;
    run?: RunApifyByHisWord;
  },
  now: Date
) {
  const act = actDueOf(stored);
  // The acts that write outside Life once, each with its outcome line's kind and its host writer (given or not).
  const settles = {
    add: ["added", add],
    end: ["ended", end],
    run: ["ran", run],
  } as const;
  const [kind, write] =
    (act && act in settles && settles[act as keyof typeof settles]) || [];
  if (kind && write) {
    return [await settleOnAnswer(kind, stored, () => write(stored), onStep)];
  }
  if (act === "look" && look) {
    // The look reads the `maybe` he was shown before this answer (the answer's fold clears it): his tap is its yes.
    return [
      await lookOnAnswer({ ...stored, doneSeen: seenBefore }, look, onStep),
    ];
  }
  const { draft } = stored;
  if (act !== "send" || !draft) {
    return [];
  }
  preemptChatOf(stored, now);
  return [
    await sendOnAnswer(
      { ...stored, draft },
      {
        deliver,
        freshen,
        onStep,
        readCards: () =>
          agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
      }
    ),
  ];
}
