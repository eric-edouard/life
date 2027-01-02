import { join } from "node:path";

import { clock, DAY, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { redact } from "../../core/redact";
import { notSent, refusalKindOf } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import type { Cursor, StoredDraft } from "../asks/draft";
import {
  isOneEmoji,
  isPastCursor,
  isSendable,
  secondOf,
  shownRecipientOf,
} from "../asks/draft";
import { OWNER } from "../identity/read-truth";
import { readPeople } from "../people/read-people";
import { enabledSources } from "../units/sources";
import { oneLineOf } from "../units/units";
import type { ChatSource, Freshen, OnStep } from "./draft-send-parts";
import {
  isSending,
  isThreadChecked,
  never,
  readPathRefusal,
  readRaw,
  STEP,
  deliverBubbles,
} from "./draft-send-parts";
import { readEditOriginal } from "./edit-original";
import { cloneToSend, newSendFolder, removeSendFolder } from "./send-files";

// A card's draft, sent, on his answer to its outgoing option (`answerSubmittedRequest`, the only caller of `sendDraft`):
// "someone wrote since" checked first (`wroteSince`). A source sends through its send path (`Descriptor.send`). What a
// draft names and holds is resolved when its card is asked (draft-ask.ts).

/** A send's checks: who hears its steps, where "someone wrote since" counts from, and his own sends it leaves out (`wroteSince`). */
interface SendSteps {
  /** Called after every pre-send check passes and immediately before the first hand-off (`send-started`). */
  beforeHandOff?: () => Promise<void>;
  /** Indices of bubbles edited by hand in his own words (`bubblesByOwner`). */
  bubblesByOwner?: readonly number[];
  /** Host's catch-up of the channel's archive before each bubble after the first (`Freshen`); none: the gap alone. */
  freshen?: Freshen;
  /** Whether "someone wrote since" is checked, before every bubble (`isChatCheckedOf`). */
  isChatChecked: boolean;
  /** His typed card's send: its edit of a sent message was made on that message as he saw it. */
  isTyped?: boolean;
  /** Hears every id of the draft once its last message is taken (`sendBubbles`). */
  onAllHanded?: (ids: readonly string[]) => void;
  /** Hears each bubble's actual emitted wire body (`sendBubbles`). */
  onBody?: (index: number, body: string) => void;
  onStep?: OnStep;
  ownIds?: ReadonlySet<string>;
  since: Cursor;
}

/**
 * What was written in each card's draft chat (or any chat or mail thread, by its channel and id) past its `since`
 * (`isPastCursor`), oldest first, his own messages too, but not `ownIds` (his own sends, `ownIdsOf`) nor a reaction
 * (`isReaction`): the one test of "someone wrote since" (the send's refusal, `withdrawDraftsAnsweredInChat`, and an
 * arrival he answered before its wake). None for a draft with no chat (a mail draft has none). Each channel is read
 * once, from its earliest `since`; a chat matches under each of its keys (`keysOf`: a new 1:1 chat's `@lid` too). A
 * channel that can't be read now leaves its cards `undefined` (logged), never the others' (#1845): the send refuses on
 * it, the watcher and the arrivals wait for the next read.
 * ponytail: the archive's copy can trail the network by its copier's interval, so a message written seconds ago may be missed.
 */
export function wroteSince(
  cards: {
    draft: Pick<StoredDraft, "channel" | "chat">;
    ownIds?: ReadonlySet<string>;
    since: Cursor;
  }[],
  sources = enabledSources()
) {
  const read = new Map<string | undefined, SourceEvent[] | undefined>(
    sources.filter(isSending).flatMap((s) => {
      const since = cards
        .filter((c) => c.draft.channel === s.name && Boolean(c.draft.chat))
        .map((c) => secondOf(c.since.at));
      return since.length > 0
        ? [[s.name, readOrLog(s, new Date(Math.min(...since)))] as const]
        : [];
    })
  );
  return cards.map(({ draft, ownIds, since }) => {
    const events = read.has(draft.channel) ? read.get(draft.channel) : [];
    const keys = events && keysOrLog(draft, sources);
    return keys
      ? events
          .filter(
            (e) =>
              keys.has(e.chat) &&
              e.isReaction !== true &&
              ownIds?.has(e.id) !== true &&
              isPastCursor(e, since)
          )
          .toSorted((a, b) => a.at.localeCompare(b.at))
      : undefined;
  });
}

/** A draft's chat under each of its keys (`keysOf`), or `undefined` when its source can't tell now (logged). */
function keysOrLog(
  draft: Pick<StoredDraft, "channel" | "chat">,
  sources: Descriptor[]
): Set<string> | undefined {
  const send = sources.find((s) => s.name === draft.channel)?.send;
  try {
    return new Set(
      draft.chat !== undefined && draft.chat !== ""
        ? (send?.keysOf?.(draft.chat) ?? [draft.chat])
        : []
    );
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, source: draft.channel });
  }
  return undefined;
}

/** A source's events since `since`, or `undefined` when it can't be read now (logged). */
function readOrLog(
  s: ChatSource,
  since: Date,
  before?: Date
): ReturnType<typeof readRaw> | undefined {
  try {
    return readRaw(s, since, before);
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, source: s.name });
  }
  return undefined;
}

/** How far back to scan a mail source without `messageAt` to resolve a reply's thread key (`KNOWN_FOR`). */
const MAIL_THREAD_LOOKBACK_MS = 365 * DAY;

/** Resolves the thread key (`chat`) of a mail reply (`draft.onMessage`), or `undefined` if unreadable or not found. */
function threadOfMailDraft(
  draft: StoredDraft,
  s: Descriptor
): string | undefined {
  if (
    draft.onMessage === undefined ||
    draft.onMessage === "" ||
    !isSending(s)
  ) {
    return undefined;
  }
  let events: SourceEvent[] | undefined;
  if (s.messageAt) {
    let at: ReturnType<NonNullable<Descriptor["messageAt"]>>;
    try {
      at = s.messageAt(draft.onMessage);
    } catch (error) {
      log("source.read", { ...errorOf(error), ok: false, source: s.name });
      return undefined;
    }
    if (!at) {
      return undefined;
    }
    events = readOrLog(
      { name: s.name, read: s.read },
      new Date(at.first),
      new Date(Date.parse(at.last) + SECOND)
    );
  } else {
    events = readOrLog(
      { name: s.name, read: s.read },
      new Date(clock().getTime() - MAIL_THREAD_LOOKBACK_MS)
    );
  }
  const chat = events?.find((e) => e.id === draft.onMessage)?.chat;
  return chat !== undefined && chat !== "" ? chat : undefined;
}

/** Throws `not sent:` when someone wrote in new message `draft`'s chat past `since` (`wroteSince`), or it can't be read now. */
async function refuseIfWroteSince(
  draft: StoredDraft,
  s: Descriptor,
  { ownIds, since }: Pick<SendSteps, "ownIds" | "since">
) {
  const [all] = wroteSince([{ draft, since }], [s]);
  // His sends' ids as the chat names them now, after the read: a large file's changes once its bridge records it.
  const own = new Set(
    Array.from(
      ownIds ?? [],
      (id) => s.send?.messageIdOf?.(draft.chat ?? "", id) ?? id
    )
  );
  const read = all?.filter((e) => !own.has(e.id));
  const to = shownRecipientOf(draft);
  if (!read) {
    throw notSent(
      `${s.label} can't be read now to check no one wrote in ${to} since this draft was written`
    );
  }
  const wrote = read.at(-1);
  if (wrote) {
    throw Object.assign(
      notSent(`someone wrote in ${to} since this draft was written`),
      {
        wrote: {
          at: wrote.at,
          by: wrote.fromMe ? (await readPeople()).nameOf(OWNER) : to,
          id: wrote.id,
          // Every message read in its second is seen with it: none blocks his next Send again (`sinceOf`).
          sameSecond: read
            .filter((e) => e !== wrote && secondOf(e.at) === secondOf(wrote.at))
            .map((e) => e.id),
          text: oneLineOf(redact(wrote.text), 120),
        },
      }
    );
  }
}

/** Everything before the hand-off: the path and its source, and the files as he saw them, each cloned into `folder`, or why nothing goes (`sendDraft`). */
async function readySend(
  draft: StoredDraft,
  { freshen, isChatChecked, isTyped, onStep, ownIds, since }: SendSteps,
  sources: Descriptor[],
  folder: string
) {
  const s = sources.find((x) => x.name === draft.channel);
  if (draft.sendBlocked !== undefined && draft.sendBlocked !== "") {
    throw never(
      `Life couldn't send into it when asked (${draft.sendBlocked}): his to copy`
    );
  }
  if (!isSendable(draft)) {
    throw never("the card has no chat to send into");
  }
  if (!s?.send) {
    throw never(s ? `${s.label} doesn't send` : `${draft.channel} is off`);
  }
  const block = await s.send.block();
  if (block !== undefined && block !== "") {
    throw notSent(block);
  }
  const refusal =
    draft.reaction !== undefined &&
    draft.reaction !== "" &&
    !isOneEmoji(draft.reaction)
      ? "a reaction is one emoji"
      : await readPathRefusal(s.send, draft);
  if (refusal !== undefined && refusal !== "") {
    throw typeof refusal === "string" ? never(refusal) : refusal;
  }
  const paths: string[] = [];
  // Each in a folder of its own: two files of one name never overwrite each other.
  for (const [i, f] of (draft.files ?? []).entries()) {
    paths.push(await cloneToSend(f, join(folder, String(i))));
  }
  if (draft.replacesMessage !== undefined && isTyped !== true) {
    await freshen?.(s.name);
    const original = readEditOriginal(
      s,
      draft.chat ?? "",
      draft.replacesMessage,
      clock()
    );
    if (original !== draft.quoted?.text)
      throw notSent("the original message changed. Ask for a new edit.");
  }
  if (isThreadChecked(draft, s) && isChatChecked) {
    let target = draft;
    if (s.kind === "mail") {
      const thread = threadOfMailDraft(draft, s);
      if (thread === undefined) {
        throw notSent(
          `${s.label} can't be read now to check no one wrote in ${shownRecipientOf(draft)} since this draft was written`
        );
      }
      target = { ...draft, chat: thread };
    }
    await refuseIfWroteSince(target, s, { ownIds, since });
    onStep?.(STEP.chatChecked);
  }
  return { paths, s: { ...s, send: s.send } };
}

/** Before each bubble after the first of a checked send: nobody wrote since, the bubbles `sent` so far his own. */
const checkNextBubble = async (
  draft: StoredDraft,
  s: Descriptor,
  { isChatChecked, ownIds, since }: SendSteps,
  sent: readonly string[]
) => {
  if (isChatChecked) {
    await refuseIfWroteSince(draft, s, {
      ownIds: new Set([...(ownIds ?? []), ...sent]),
      since,
    });
  }
};

/**
 * Sends a stored draft once per `txn` (its request's id, `<id>.v<n>` once an answer of his was voided, `answerRevisionOf`), exactly as the card showed it: each file is cloned now and
 * the clone must hash to its stamp, and (`isChatChecked`: Life's words, not sent from their chat) a chat nobody wrote in past `since` (`sinceOf`; his own messages
 * count, but not his sends `ownIds`) else nothing goes; draft bubbles one by one, checked again before each (`sendBubbles`).
 * `onStep` hears `chat_checked` (a chat only), `handed` and `confirmed`. Returns the sent messages' ids, in order (Life's own where the path knows them). Throws why not:
 * anything that fails before the hand-off is `not sent:` (nothing left), whatever it says; bubbles stopped after some went are `laterPartFailed`'s, with `stopped`.
 */
export async function sendDraft(
  draft: StoredDraft,
  txn: string,
  steps: SendSteps,
  sources = enabledSources()
) {
  const sent = (outcome: string) =>
    log("draft.send", {
      channel: draft.channel,
      id: txn,
      ok: outcome === "sent",
      outcome,
    });
  const folder = newSendFolder();
  let handedOff = false;
  try {
    refuseOutwardInCopy("a send");
    const { paths, s } = await readySend(draft, steps, sources, folder).catch(
      (e: unknown) => {
        throw refusalKindOf(e) === "not_sent"
          ? e
          : notSent(e instanceof Error ? e.message : String(e));
      }
    );
    await steps.beforeHandOff?.();
    handedOff = true;
    const ids = await deliverBubbles(draft, txn, {
      bubblesByOwner: steps.bubblesByOwner,
      check: (sentSoFar) => checkNextBubble(draft, s, steps, sentSoFar),
      // The catch-up is the check's alone.
      freshen: steps.isChatChecked ? steps.freshen : undefined,
      isTyped: steps.isTyped,
      onAllHanded: steps.onAllHanded,
      onBody: steps.onBody,
      onStep: steps.onStep,
      path: s.send,
      paths,
    });
    sent("sent");
    return ids;
  } catch (e) {
    // Its class only (the error's words name the chat): anything before hand-off or `not sent:` did not leave; the rest may have gone.
    sent(
      !handedOff || refusalKindOf(e) === "not_sent"
        ? "not sent"
        : "may have gone"
    );
    throw e;
  } finally {
    // A send with no files made none.
    if (draft.files) {
      await removeSendFolder(folder);
    }
  }
}
