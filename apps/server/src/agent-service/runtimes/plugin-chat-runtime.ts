import { z } from "zod";

import { T3CallFailed } from "./t3/t3-client";
import { prepareChatProvider } from "./t3/t3-plugin-chat";
import { T3_RUNTIMES } from "./t3/t3-runtime";
import { T3Message, T3Run, t3RowsOf } from "./t3/t3-wire";

// The side chat's thread on the embedded T3: its provider, its words and its end.

const Message = T3Message.extend({ createdAt: z.string() });

/** The chat's runs and messages as T3 holds them. */
export async function readChatThread(threadId: string) {
  const client = await T3_RUNTIMES.chatClient();
  const { runs, messages } = await client.projection(threadId);
  return {
    messages: t3RowsOf(Message, messages),
    runs: t3RowsOf(T3Run, runs),
  };
}
export type ChatThread = Awaited<ReturnType<typeof readChatThread>>;

/** Readies the chat's provider; `inputOf` checks and reads its settings once T3 is up, which can take a while. */
export async function prepareChat(
  inputOf: () => Parameters<typeof prepareChatProvider>[1]
) {
  const client = await T3_RUNTIMES.chatClient();
  await prepareChatProvider(client, inputOf());
}

/** Starts T3 if it isn't running: it finishes a delete it accepted before a restart only while it runs. */
export async function startChatRuntime() {
  await T3_RUNTIMES.chatClient();
}

const isThreadNotFound = (error: unknown) =>
  error instanceof T3CallFailed &&
  error.kind === "refused" &&
  /ThreadNotFound|\bthread\b[^\n]*\bnot found\b/iu.test(error.message);

/** Stops, unloads and deletes the chat's thread; one T3 no longer has is deleted. */
export async function deleteChatThread(threadId: string) {
  const client = await T3_RUNTIMES.chatClient();
  try {
    await client.dispatch({
      type: "thread.stop",
      reason: "Delete chat",
      threadId,
      stopDelegatedTasks: true,
    });
    await client.unloadThread?.(threadId);
    await client.dispatch({ type: "thread.delete", threadId });
  } catch (error) {
    if (!isThreadNotFound(error)) throw error;
  }
}
