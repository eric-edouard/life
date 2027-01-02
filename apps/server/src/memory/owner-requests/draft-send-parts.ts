import { isAbsolute } from "node:path";

import { abortableWait, readEndOf } from "../../core/clock";
import { isThere } from "../../core/files";
import { sha256Of } from "../../core/hash";
import { log } from "../../core/log";
import type { Refused } from "../../core/refused";
import { notSent, refusalWordsOf } from "../../core/refused";
import { thrownErrorOf } from "../../core/thrown-error";
import type { SourceEvent } from "../../records/source";
import type { Outgoing, SendPath } from "../../sources/shared/chat-contract";
import { laterPartFailed } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { StoredDraft } from "../asks/draft";
import { enabledSources } from "../units/sources";
import { sentIdsOf } from "./submitted-request-events";

// How one answered draft reaches its send path (`sendDraft`, draft-send.ts): the draft as the path takes it, the bubble loop, the steps a send reports, and how long it may take.

/** A `not sent:` that his next tap would meet again (the file, the chat or the channel is not there): the outcome stores `canRetry: false`. */
export const never = (why: string) => notSent(why, { canRetry: false });

/** Whether a stamped file still holds the bytes he saw, hashed as it is read. */
export const isAsStamped = async (
  file: NonNullable<StoredDraft["files"]>[number]
) =>
  isAbsolute(file.path) &&
  isThere(file.path) &&
  (await sha256Of(file.path)) === file.sha256;

/** The draft as a send path takes it, its files with `paths` (each the send's own copy, in order) once it goes. */
export const outgoingOf = (
  d: StoredDraft,
  paths: string[] = [],
  options?: { preserveLiteral?: boolean }
): Outgoing => ({
  ...(typeof d.cc === "string" && d.cc !== "" ? { cc: d.cc } : {}),
  chat: d.chat ?? d.to,
  ...(d.files
    ? {
        files: d.files.map((f, i) => ({
          mime: f.mime,
          name: f.name,
          path: paths[i] ?? "",
          size: f.size,
        })),
      }
    : {}),
  ...(d.formatting ? { formatting: d.formatting } : {}),
  ...(typeof d.from === "string" && d.from !== ""
    ? { from: d.from, to: d.to }
    : {}),
  ...(d.mentions ? { mentions: d.mentions } : {}),
  ...(typeof d.onMessage === "string" && d.onMessage !== ""
    ? { onMessage: d.onMessage }
    : {}),
  ...(options?.preserveLiteral !== undefined
    ? { preserveLiteral: options.preserveLiteral }
    : {}),
  ...(typeof d.reaction === "string" && d.reaction !== ""
    ? { reaction: d.reaction }
    : {}),
  ...(typeof d.subject === "string" && d.subject !== ""
    ? { subject: d.subject }
    : {}),
  ...(typeof d.text === "string" && d.text !== "" ? { text: d.text } : {}),
});

/**
 * The steps a send of `draft` reports, in order, the one place that decides them: a chat is checked
 * for anyone writing since (`chat_checked`), a mail has no chat; then the network takes it (`handed`) and it is seen
 * (`confirmed`).
 */
export const sendStepsOf = (
  draft: StoredDraft | undefined,
  sources = enabledSources()
): CardStep[] =>
  draft
    ? [
        ...(isThreadChecked(
          draft,
          sources.find((x) => x.name === draft.channel)
        )
          ? [STEP.chatChecked]
          : []),
        STEP.handed,
        STEP.confirmed,
      ]
    : [];

/** The names of a send's steps, as `onStep` hears them and the progress plan lists them: written here only. */
export const STEP = {
  chatChecked: "chat_checked",
  confirmed: "confirmed",
  handed: "handed",
} as const;

/** Every step a card's answer reports as it passes (his app's `ActionStepKind`): its send's, its act's, its look's. */
export type CardStep =
  | (typeof STEP)[keyof typeof STEP]
  | "added"
  | "done_seen"
  | "ended"
  | "looking"
  | "queued"
  | "recorded";
/** Hears each step of a card's answer as it passes. */
export type OnStep = (step: CardStep, detail?: Record<string, unknown>) => void;

/** Whether a send goes into a chat, not a mail. */
export const isChat = (s?: Descriptor): s is Descriptor & { kind: "chat" } =>
  s?.kind === "chat";

/** Whether a send checks "someone wrote since": any chat, or a mail reply into an existing thread (`onMessage`). */
export const isThreadChecked = (
  draft: Pick<StoredDraft, "onMessage">,
  s?: Descriptor
): boolean => isChat(s) || (s?.kind === "mail" && Boolean(draft.onMessage));

/** The gap between two draft bubbles: the later of it and the freshen probe (`Freshen`). */
export const BUBBLE_GAP_MS = 1000;
/** The longest a bubble's freshen probe is waited for. */
export const FRESHEN_MS = 1500;

/**
 * Brings the archive's copy of `channel` up to the network before a bubble's check (`wroteSince` reads the copy, which
 * trails by its copier's interval): host's, which asks that source's copy and waits for it; at once for a store read
 * live. `memory/` never touches the archive's triggers.
 */
export type Freshen = (channel: string) => Promise<void>;

/** The messages a draft sends, in order: one one-bubble draft per bubble, the first carrying `files`, `onMessage` (and its `quoted`) and `mentions`; any other draft whole. */
export function bubbleDraftsOf(d: StoredDraft): StoredDraft[] {
  if (!d.bubbles) {
    return [d];
  }
  const {
    bubbles,
    files,
    mentions,
    onMessage,
    quoted,
    translations: _,
    ...rest
  } = d;
  return bubbles.map((text, i) => ({
    ...rest,
    ...(i === 0 ? { files, mentions, onMessage, quoted } : {}),
    text,
  }));
}

/** Bubble `i`'s send id of a draft of `n` bubbles: `<txn>.b<i>`, so a network deduping ids never gives back bubble 0's event; a one-message draft keeps `txn`. */
export const bubbleTxnOf = (txn: string, i: number, n: number) =>
  n > 1 ? `${txn}.b${i}` : txn;

/** A bubble run that stopped after `sent` of its `of` bubbles: why, in his words (`SendFailed.stopped`). */
export interface BubbleStop {
  of: number;
  sent: number;
  why: string;
}

/** Waits `ms` (a timer: a test's fake clock moves it). */
const waitMs = (ms: number) => abortableWait(ms);

/** The wait before a bubble after the first: the later of `BUBBLE_GAP_MS` and `channel`'s freshen, capped at `FRESHEN_MS`. */
const gapBefore = (channel: string, freshen?: Freshen) =>
  Promise.all([
    waitMs(BUBBLE_GAP_MS),
    Promise.race([
      freshen?.(channel).catch((error: unknown) => {
        log("draft.send", {
          channel,
          error: error instanceof Error ? error.message : String(error),
          freshenFailed: true,
        });
      }),
      waitMs(FRESHEN_MS),
    ]),
  ]);

/** The error of a bubble run stopped at bubble `sent` of `of` by `e`: `laterPartFailed`'s, with `stopped` and the check's `wrote`. */
function stopOf(thrown: unknown, ids: string[], of: number, sent: number) {
  const e: Error & { wrote?: { by: string } } = thrownErrorOf(thrown);
  const why = e.wrote
    ? `${e.wrote.by} wrote since`
    : refusalWordsOf(e, "not_sent", "may_have_gone");
  return Object.assign(laterPartFailed(e, ids, of, sent), {
    stopped: { of, sent, why } satisfies BubbleStop,
    ...(e.wrote ? { wrote: e.wrote } : {}),
  });
}

/**
 * Sends `draft`'s bubbles in order through `path`, each once (its own id `bubbleTxnOf`; the files' `paths` with the
 * first), the one loop: before each after the first, the later of `BUBBLE_GAP_MS` and the archive's freshen (capped at
 * `FRESHEN_MS`), the path still open, then `check` with the ids sent so far (throws `not sent:` when someone wrote).
 * `onStep` hears `handed` (with the ids taken, where the path knows them then) and each bubble's `confirmed` (its ids,
 * and its `part` of `of`). A failure after `k`
 * bubbles stops the rest: the error is `laterPartFailed`'s, with `stopped` and the check's `wrote`. Returns every id
 * sent, in order.
 */
export async function deliverBubbles(
  draft: StoredDraft,
  txn: string,
  {
    bubblesByOwner,
    check,
    freshen,
    isTyped,
    onAllHanded,
    onBody,
    onStep,
    path,
    paths,
  }: {
    bubblesByOwner?: readonly number[];
    check: (sent: readonly string[]) => Promise<void>;
    freshen?: Freshen;
    isTyped?: boolean;
    /** Hears every id of the draft once its last message is taken: only confirmations are left to wait for. */
    onAllHanded?: (ids: readonly string[]) => void;
    /** Hears the actual wire `body` emitted for bubble `index` (used to record `sentBodies` when altered). */
    onBody?: (index: number, body: string) => void;
    onStep?: OnStep;
    path: SendPath;
    paths: string[];
  }
) {
  const ownerEdited = new Set(bubblesByOwner);
  if (
    typeof draft.replacesMessage === "string" &&
    draft.replacesMessage !== ""
  ) {
    const preserveLiteral =
      isTyped === true || Boolean(draft.forwards) || ownerEdited.has(0);
    return [
      await sendEdit(draft, draft.replacesMessage, path, onStep, {
        onBody: (body) => onBody?.(0, body),
        preserveLiteral,
      }),
    ];
  }
  const parts = bubbleDraftsOf(draft);
  const of = parts.length;
  const ids: string[] = [];
  const taken = new Set<string>();
  for (const [i, part] of parts.entries()) {
    try {
      if (i > 0) {
        await gapBefore(draft.channel ?? "", freshen);
        const block = await path.block();
        if (typeof block === "string" && block !== "") {
          throw notSent(block);
        }
        await check(ids);
      }
      const preserveLiteral =
        isTyped === true || Boolean(draft.forwards) || ownerEdited.has(i);
      const got = await path.send(
        outgoingOf(part, i === 0 ? paths : [], { preserveLiteral }),
        bubbleTxnOf(txn, i, of),
        (handed = [], isLast = false) => {
          for (const id of handed) {
            taken.add(id);
          }
          onStep?.(
            STEP.handed,
            handed.length > 0 ? sentIdsOf(handed) : undefined
          );
          if (isLast && i === of - 1) {
            onAllHanded?.([...taken]);
          }
        },
        (body) => onBody?.(i, body)
      );
      ids.push(...got);
      onStep?.(STEP.confirmed, {
        ...sentIdsOf(got),
        ...(of > 1 ? { of, part: i + 1 } : {}),
      });
    } catch (error) {
      throw i === 0 ? error : stopOf(error, ids, of, i);
    }
  }
  return ids;
}

/** His edit of his own message `id` (a draft's `replacesMessage`): its new text through the path's `edit`, the one caller; the edited message's id. */
async function sendEdit(
  draft: StoredDraft,
  id: string,
  path: SendPath,
  onStep?: OnStep,
  options?: { onBody?: (body: string) => void; preserveLiteral?: boolean }
) {
  if (!path.edit) {
    throw never("this chat allows no editing");
  }
  await path.edit(draft.chat ?? "", id, draft.text ?? "", {
    ...(draft.formatting ? { formatting: draft.formatting } : {}),
    ...(options?.onBody ? { onBody: options.onBody } : {}),
    ...(options?.preserveLiteral !== undefined
      ? { preserveLiteral: options.preserveLiteral }
      : {}),
  });
  onStep?.(STEP.handed);
  onStep?.(STEP.confirmed, sentIdsOf([id]));
  return id;
}

/**
 * How long sending this card's draft may take, at most, 0 for none or a source that doesn't send: each bubble's own
 * limit (its send path's waits) and, between bubbles, the gap at the freshen probe's cap.
 */
export const sendLimitMs = (
  draft: StoredDraft | undefined,
  sources = enabledSources()
) => {
  const path = draft && sources.find((x) => x.name === draft.channel)?.send;
  if (!(draft && path)) {
    return 0;
  }
  const parts = bubbleDraftsOf(draft);
  return (
    parts.reduce((ms, part) => ms + path.limitMs(outgoingOf(part)), 0) +
    (draft.replacesMessage !== undefined ? FRESHEN_MS : 0) +
    (parts.length - 1) * Math.max(BUBBLE_GAP_MS, FRESHEN_MS)
  );
};

/** What a send path refuses of a draft, by each message it sends (`bubbleDraftsOf`, the files with the first); none when it takes them all. */
export async function readPathRefusal(
  path: SendPath,
  d: StoredDraft
): Promise<string | Refused | undefined> {
  if (
    typeof d.replacesMessage === "string" &&
    d.replacesMessage !== "" &&
    path.takes(d.chat ?? "").edit === false
  ) {
    return "this chat allows no editing";
  }
  for (const part of bubbleDraftsOf(d)) {
    const refusal = await path.refusal(outgoingOf(part));
    if (refusal !== undefined && refusal !== "") {
      return refusal;
    }
  }
  return undefined;
}

/** A source whose messages a draft goes into: chat or mail, with its reader. */
export type Sending = Descriptor & {
  kind: "chat" | "mail";
  read: (since: Date, before?: Date) => SourceEvent[];
};
export const isSending = (s: Descriptor): s is Sending =>
  (s.kind === "chat" || s.kind === "mail") && Boolean(s.read);

export interface ChatSource {
  name: string;
  read: (since: Date, before?: Date) => SourceEvent[];
}

/** A send path's raw read of `s` (no deletions applied: it sends exactly what he approved), never past a replayed copy's clock. */
export const readRaw = (s: ChatSource, since: Date, before?: Date) => {
  const end = readEndOf();
  const limit =
    before && end
      ? new Date(Math.min(before.getTime(), end.getTime()))
      : (before ?? end);
  return s.read(since, limit);
};
