import { digest } from "../core/hash";
import type { Descriptor, Outgoing } from "../sources/contract";
import type { StoredDraft } from "./draft";
import { enabledSources } from "./sources";

// How one answered draft reaches its send path (`sendDraft`, draft-send.ts): the draft as the path takes it, its files'
// bytes as he saw them, the steps a send reports, and how long it may take.

/** A `not sent:` that his next tap would meet again (the file, the chat or the channel is not there): the outcome stores `canRetry: false`. */
export const never = (why: string) =>
  Object.assign(new Error(`not sent: ${why}`), { canRetry: false as const });

/** The bytes of a stamped file, read now: only the ones he saw (the stamp's digest), else `not sent`. */
export async function readVerifiedFile(
  file: NonNullable<StoredDraft["files"]>[number]
) {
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

/** The draft as a send path takes it, its files with `bytes` (each file's, in order). */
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
) =>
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

/** Whether a send goes into a chat (checked for writing since), not a mail: the one test the steps and the check share. */
export const isChat = (s?: Descriptor): s is Descriptor & { kind: "chat" } =>
  s?.kind === "chat";

/** How long sending this card's draft may take, at most (its send path's own waits), 0 for none or a source that doesn't send. */
export const sendLimitMs = (
  draft: StoredDraft | undefined,
  sources = enabledSources()
) =>
  (draft &&
    sources
      .find((x) => x.name === draft.channel)
      ?.send?.limitMs(outgoingOf(draft))) ??
  0;
