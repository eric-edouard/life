import { z } from "zod";

import { clock } from "../../core/clock";
import { checkHostTakeover } from "../../core/host-lease";
import { log } from "../../core/log";
import {
  notDeletedShown,
  notDone,
  Refused,
  refusalKindOf,
} from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import { readMessagingSignals } from "../../core/settings";
import { thrownErrorOf } from "../../core/thrown-error";
import { enabledSources } from "../../memory/units/sources";
import type { SendPath } from "../../sources/shared/chat-contract";
import { windowProblemOf } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import { recordOwnerChange } from "../health/owner-changes";
import { changeLocalChatState, chatOf, readIdOf } from "./chat-marks";

// His chat acts (docs/glossary.md "chat act"): content-free acts of his in a chat, on his tap, from his phone or Mac app
// (`act_in_chat`): remove his chat reaction, unsend his own message for everyone, send a read receipt, show his typing.
// No words leave. The one caller of a send path's `unreact`, `markRead` and `typing`, and of `unsend` beside his Undo
// (`scripts/gates/imports.test.ts`).

export const ChatAct = z
  .object({
    act: z.enum(["unreact", "unsend", "read", "typing"]),
    chat: z.string().startsWith("chat:"),
    /** An unsend's yes from the phone's confirmation sheet, which names the chat's window. */
    confirmed: z.literal(true).optional(),
    /** The reaction an unreact removes. */
    key: z.string().min(1).max(40).optional(),
    /** The message an unreact, unsend or read acts on (a `msg:` ref). */
    message: z.string().startsWith("msg:").optional(),
    /** Typing on (renewed every 10 s while he types) or off. */
    typing: z.boolean().optional(),
  })
  .strict();
export type ChatAct = z.infer<typeof ChatAct>;

/** What a chat act did: done; not done, nothing going out (`skipped`); maybe done (`unsure`); or refused, with why. */
export type ChatActAnswer =
  | { done: true }
  | { done: false; skipped: string }
  | { done: false; unsure: string }
  | { refused: string };

export const CHAT_ACT_REFUSAL =
  "Not done: a chat act comes only from his phone or Mac app.";

/** A send path's thrown refusal as his answer: `not done:`/`not deleted:` refused, `may have happened:` unsure. */
function answerOf(e: Error): ChatActAnswer {
  const why = e instanceof Refused ? e.words : undefined;
  if (why === undefined || why === "") {
    throw e;
  }
  const kind = refusalKindOf(e);
  if (kind === "not_done" || kind === "not_deleted") {
    return {
      refused: (kind === "not_done" ? notDone : notDeletedShown)(why).message,
    };
  }
  if (kind === "may_have_happened" || kind === "may_not_be_deleted") {
    return { done: false, unsure: why };
  }
  throw e;
}

/** Each chat's typing as he last set it: a renewal (the same again) is logged, never put in his action log. */
const typingNow = new Map<string, boolean>();

/** What one act needs: the chat's source, its key there and its send path. */
interface At {
  chat: string;
  path: SendPath;
  s: Descriptor;
}

/** The act's message, as its source reads it: refused with words when it names none. */
function messageIdOf(a: ChatAct, source: string) {
  if (a.message === undefined || a.message === "") {
    throw notDone(`\`${a.act}\` needs \`message\`.`);
  }
  return readIdOf(a.message, source);
}

/** Unsend: his own message, only once its chat's `unsendLine` says it may now, and only on his confirmation. */
async function unsend(
  a: ChatAct,
  { chat, path, s }: At
): Promise<ChatActAnswer> {
  if (!a.confirmed) {
    return { refused: "Not deleted: confirm it first." };
  }
  const id = messageIdOf(a, s.name);
  const found = s.messaging
    ?.page(chat, { around: id }, 1)
    .find((m) => m.id === id);
  if (found?.fromMe !== true) {
    return {
      refused: `Not deleted: ${found ? "that message isn't yours" : "that message isn't in this chat"}.`,
    };
  }
  const now = clock();
  const unsendLine = path.unsendLine?.(chat, found.at, now);
  if (!path.unsend || unsendLine === undefined || unsendLine === "") {
    const why =
      windowProblemOf(path.takes(chat), "unsend", found.at, now) ??
      "this chat allows no delete now";
    return { refused: `Not deleted: ${why}.` };
  }
  await path.unsend(chat, id);
  return { done: true };
}

/** Read: moves read in Life through `message` (his marks' one writer) at once, then sends his receipt when he allows it. */
async function read(
  a: ChatAct,
  { chat, path, s }: At,
  clientId: string,
  sources: Descriptor[]
): Promise<ChatActAnswer> {
  messageIdOf(a, s.name);
  await changeLocalChatState(
    {
      chats: [{ chat: a.chat, readInLifeThrough: a.message }],
      markedUnread: false,
    },
    { clientId },
    (source) => sources.find((x) => x.name === source)?.messaging
  );
  if (!readMessagingSignals(s.name).readReceipts) {
    return { done: false, skipped: `Read receipts are off for ${s.label}` };
  }
  if (!(path.markRead && path.takes(chat).readReceipts)) {
    return {
      done: false,
      skipped: `${s.label} takes no read receipt in this chat`,
    };
  }
  await path.markRead(chat, messageIdOf(a, s.name));
  return { done: true };
}

/** Typing: shown or cleared while he allows it for that network. */
async function typing(
  a: ChatAct,
  { chat, path, s }: At
): Promise<ChatActAnswer> {
  if (a.typing === undefined) {
    return { refused: "Not done: `typing` needs `typing`." };
  }
  if (!readMessagingSignals(s.name).typing) {
    return { done: false, skipped: `Typing is off for ${s.label}` };
  }
  if (!(path.typing && path.takes(chat).typing)) {
    return { done: false, skipped: `${s.label} shows no typing in this chat` };
  }
  await path.typing(chat, a.typing);
  return { done: true };
}

/** What his action log says of a done act; none for a typing renewal. */
function actLineOf(a: ChatAct) {
  if (a.act === "typing") {
    const isRenewal = typingNow.get(a.chat) === a.typing;
    typingNow.set(a.chat, a.typing === true);
    return isRenewal ? undefined : `typing ${a.typing === true ? "on" : "off"}`;
  }
  return {
    read: `read receipt up to ${a.message}`,
    unreact: `removed his ${a.key} from ${a.message}`,
    unsend: `unsent ${a.message} for everyone`,
  }[a.act];
}

/**
 * His chat act (`act_in_chat`), the one writer: from his phone or Mac app alone (`isOwnersApp`), refused to any other
 * caller. Each act is logged (`chat.act`) and, done or maybe done, kept in his action log, typing only when it turns on
 * or off. A send path's `not done:`/`not deleted:` answers `refused`, `may have happened:` answers `unsure`.
 */
export async function actInChatByHisWord(
  a: ChatAct,
  by: { clientId: string; isOwnersApp: boolean },
  sources = enabledSources()
): Promise<ChatActAnswer> {
  if (!by.isOwnersApp) {
    throw new Error(CHAT_ACT_REFUSAL);
  }
  if (checkHostTakeover().stopped) {
    return { refused: "Not done: Another computer took over Life." };
  }
  refuseOutwardInCopy("a chat act");
  let ref: ReturnType<typeof chatOf>;
  try {
    ref = chatOf(a.chat);
  } catch (e) {
    return answerOf(thrownErrorOf(e));
  }
  const { chat: key, source } = ref;
  const s = sources.find((x) => x.name === source);
  if (!(s?.send && s.messaging)) {
    return {
      refused: `Not done: ${s?.label ?? source} is not on in Messaging.`,
    };
  }
  const at = { chat: s.messaging.readChatKeyOf()(key), path: s.send, s };
  let answer: ChatActAnswer;
  try {
    answer = await {
      read: () => read(a, at, by.clientId, sources),
      typing: () => typing(a, at),
      unreact: () => unreact(a, at),
      unsend: () => unsend(a, at),
    }[a.act]();
  } catch (e) {
    answer = answerOf(thrownErrorOf(e));
  }
  const outcome = Object.keys(answer).find((k) => k !== "done") ?? "done";
  log("chat.act", { act: a.act, outcome, source });
  const line =
    outcome === "done" || outcome === "unsure" ? actLineOf(a) : undefined;
  if (line !== undefined && line !== "") {
    recordOwnerChange({
      act: "chat-act",
      allowedBy: "his tap in his phone or Mac app",
      ref: a.chat,
      what: outcome === "unsure" ? `${line} (may not have worked)` : line,
    });
  }
  return answer;
}

/** Unreact: his own reaction `key` on the message, removed. */
async function unreact(
  a: ChatAct,
  { chat, path, s }: At
): Promise<ChatActAnswer> {
  if (a.key === undefined || a.key === "") {
    return { refused: "Not done: `unreact` needs `key`." };
  }
  if (!path.unreact) {
    return { refused: `Not done: ${s.label} can't remove a reaction.` };
  }
  await path.unreact(chat, messageIdOf(a, s.name), a.key);
  return { done: true };
}
