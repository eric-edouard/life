import { isAbsolute } from "node:path";

import { readEndOf } from "../../core/clock";
import { isThere } from "../../core/files";
import { digest, sha256Of } from "../../core/hash";
import { notSent, refusalWordsOf } from "../../core/refused";
import { thrownErrorOf } from "../../core/thrown-error";
import type { SourceEvent } from "../../records/source";
import { laterPartFailed } from "../../sources/shared/chat-takes";
import type {
  Descriptor,
  Outgoing,
  SendPath,
} from "../../sources/shared/contract";
import type { StoredDraft } from "../asks/draft";
import { enabledSources } from "../units/sources";
import { sentIdsOf } from "./submitted-request-events";

// How one answered draft reaches its send path (`sendDraft`, draft-send.ts): the draft as the path takes it, its files'
// bytes as he saw them, the bubble loop, the steps a send reports, and how long it may take.

/** A `not sent:` that his next tap would meet again (the file, the chat or the channel is not there): the outcome stores `canRetry: false`. */
export const never = (why: string) => notSent(why, { canRetry: false });

/** Whether a stamped file still holds the bytes he saw, hashed as it is read. */
export const isAsStamped = async (
  file: NonNullable<StoredDraft["files"]>[number]
) =>
  isAbsolute(file.path) &&
  isThere(file.path) &&
  (await sha256Of(file.path)) === file.sha256;

// shortcut: a send holds each file whole, bounded by the networks' own limits; stream it once a path takes a stream.
/** The bytes of a stamped file, read now: only the ones he saw (the stamp's digest), else `not sent`. */
export async function readVerifiedFile(
  file: NonNullable<StoredDraft["files"]>[number]
) {
  if (!isAbsolute(file.path)) {
    throw never("the file is gone");
  }
  const bytes = await Bun.file(file.path)
    .bytes()
    .catch(() => {
      throw never("the file is gone");
    });
  if (digest("sha256", Buffer.from(bytes), 64) !== file.sha256) {
    throw never("the file changed since the card was asked");
  }
  return bytes;
}

/** The draft as a send path takes it, its files with `bytes` (each file's, in order) once it goes. */
export const outgoingOf = (
  d: StoredDraft,
  bytes: Uint8Array[] = []
): Outgoing => ({
  ...(d.cc ? { cc: d.cc } : {}),
  chat: d.chat ?? d.to,
  ...(d.files
    ? {
        files: d.files.map((f, i) => ({
          bytes: bytes[i] ?? new Uint8Array(),
          mime: f.mime,
          name: f.name,
          size: f.size,
        })),
      }
    : {}),
  ...(d.from ? { from: d.from, to: d.to } : {}),
  ...(d.mentions ? { mentions: d.mentions } : {}),
  ...(d.onMessage ? { onMessage: d.onMessage } : {}),
  ...(d.reaction ? { reaction: d.reaction } : {}),
  ...(d.subject ? { subject: d.subject } : {}),
  ...(d.text ? { text: d.text } : {}),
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
        ...(isChat(sources.find((x) => x.name === draft.channel))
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

/** Whether a send goes into a chat (checked for writing since), not a mail: the one test the steps and the check share. */
export const isChat = (s?: Descriptor): s is Descriptor & { kind: "chat" } =>
  s?.kind === "chat";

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
const waitMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The wait before a bubble after the first: the later of `BUBBLE_GAP_MS` and `channel`'s freshen, capped at `FRESHEN_MS`. */
const gapBefore = (channel: string, freshen?: Freshen) =>
  Promise.all([
    waitMs(BUBBLE_GAP_MS),
    Promise.race([
      freshen?.(channel).catch(() => undefined),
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
 * Sends `draft`'s bubbles in order through `path`, each once (its own id `bubbleTxnOf`; the files' `bytes` with the
 * first), the one loop: before each after the first, the later of `BUBBLE_GAP_MS` and the archive's freshen (capped at
 * `FRESHEN_MS`), the path still open, then `check` with the ids sent so far (throws `not sent:` when someone wrote).
 * `onStep` hears `handed` (with the ids taken, where the path knows them then) and each bubble's `confirmed` (its ids,
 * and its `part` of `of`). A failure after `k`
 * bubbles stops the rest: the error is `laterPartFailed`'s, with `stopped` and the check's `wrote`. Returns every id
 * sent, in order.
 */
export async function sendBubbles(
  draft: StoredDraft,
  txn: string,
  {
    bytes,
    check,
    freshen,
    onStep,
    path,
  }: {
    bytes: Uint8Array[];
    check: (sent: readonly string[]) => Promise<void>;
    freshen?: Freshen;
    onStep?: OnStep;
    path: SendPath;
  }
) {
  if (draft.replacesMessage) {
    return [await sendEdit(draft, draft.replacesMessage, path, onStep)];
  }
  const parts = bubbleDraftsOf(draft);
  const of = parts.length;
  const ids: string[] = [];
  for (const [i, part] of parts.entries()) {
    try {
      if (i > 0) {
        await gapBefore(draft.channel ?? "", freshen);
        const block = await path.block();
        if (block) {
          throw notSent(block);
        }
        await check(ids);
      }
      const got = await path.send(
        outgoingOf(part, i === 0 ? bytes : []),
        bubbleTxnOf(txn, i, of),
        (handed) =>
          onStep?.(STEP.handed, handed?.length ? sentIdsOf(handed) : undefined)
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
  onStep?: OnStep
) {
  if (!path.edit) {
    throw never("this chat allows no editing");
  }
  await path.edit(draft.chat ?? "", id, draft.text ?? "");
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
    (parts.length - 1) * Math.max(BUBBLE_GAP_MS, FRESHEN_MS)
  );
};

/** What a send path refuses of a draft, by each message it sends (`bubbleDraftsOf`, the files with the first); none when it takes them all. */
export async function readPathRefusal(
  path: SendPath,
  d: StoredDraft
): Promise<string | undefined> {
  if (d.replacesMessage && !path.takes(d.chat ?? "").edit) {
    return "this chat allows no editing";
  }
  for (const part of bubbleDraftsOf(d)) {
    const refusal = await path.refusal(outgoingOf(part));
    if (refusal) {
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
export const readRaw = (s: ChatSource, since: Date) =>
  s.read(since, readEndOf());
