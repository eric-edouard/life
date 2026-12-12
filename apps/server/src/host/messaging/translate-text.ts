import { z } from "zod";
import type { ChatStyleRead } from "../../memory/communication-styles/communication-style-read";
import { Bcp47 } from "../../records/people-file";
import type { ChatMessage } from "../../wire/chat-message";
import type { SuggestionDeps } from "./quick-suggestions";
import { askInChat, suggestionDepsNow } from "./quick-suggestions";

// `adapt_message_to_chat_language` (spec §6.3, "Better wording"): his words in a chat's language, as he writes there, on his provider, on
// his one tap. Translation is otherwise on his phone; nothing is stored.

export const TRANSLATE_PROMPT = "messaging-translate.v1";
/** How many of the chat's messages the model reads beside his words. */
const RECENT = 10;

export const TranslateRequest = z.object({
  chat: z.string().startsWith("chat:"),
  into: Bcp47,
  text: z.string().trim().min(1).max(4000),
});
export type TranslateRequest = z.infer<typeof TranslateRequest>;

/** What the translate prompt is given: his text, the target, the chat's style (required: §7.3) and its last messages, oldest first. Pure. */
export const translateInputOf = (
  a: TranslateRequest,
  style: ChatStyleRead,
  messages: readonly ChatMessage[]
) => ({
  into: a.into,
  recent: messages
    .slice(0, RECENT)
    .toReversed()
    .map((m) => ({
      text: m.text,
      who: m.fromMe ? "me" : (m.senderName ?? m.sender),
    })),
  style: { lines: style.lines },
  text: a.text,
});

/** What translating reads and calls, injectable for tests: the chat and its style as suggestions read them, and the model. */
export type TranslateDeps = Pick<SuggestionDeps, "chat" | "style"> & {
  ask: (
    input: ReturnType<typeof translateInputOf>,
    read: { at: readonly string[]; chat: string }
  ) => Promise<unknown>;
};

export const translateDepsNow: TranslateDeps = {
  ask: (input, read) =>
    askInChat("messaging-translate", TRANSLATE_PROMPT, input, read),
  chat: suggestionDepsNow.chat,
  style: suggestionDepsNow.style,
};

/** His `text` in `into`, written as he writes in `chat`; refused while the chat's style is being made. */
export async function translateText(
  a: TranslateRequest,
  deps: TranslateDeps = translateDepsNow
) {
  const found = await deps.chat(a.chat);
  if (!found) {
    throw new Error(`Not done: ${a.chat} is no chat Life reads.`);
  }
  const style = await deps.style(a.chat);
  if (!style) {
    throw new Error(
      "Not ready: this chat's style is being made; try again in a minute."
    );
  }
  const reply = z.object({ text: z.string().trim().min(1) }).parse(
    await deps.ask(translateInputOf(a, style, found.chat.messages), {
      at: found.chat.messages.slice(0, RECENT).map((m) => m.at),
      chat: a.chat,
    })
  );
  return { text: reply.text };
}
