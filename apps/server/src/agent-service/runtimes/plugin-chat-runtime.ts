import { z } from "zod";

import type { ChatAttachment } from "../contracts/contract";
import { T3CallFailed } from "./t3/t3-client";
import { prepareChatProvider } from "./t3/t3-plugin-chat";
import { T3_RUNTIMES } from "./t3/t3-runtime";
import { T3Message, T3Run, t3RowsOf } from "./t3/t3-wire";

// The side chat's thread on the embedded T3: its provider, its words, its files and its end.

const Message = T3Message.extend({ createdAt: z.string() });
const UploadUrl = z.object({
  attachmentId: z.string().min(1),
  relativeUrl: z.string().min(1),
});
const AssetUrl = z.object({ relativeUrl: z.string().min(1) });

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

/**
 * Reserves a T3 upload URL, reports its `attachmentId` through `onId` BEFORE sending bytes, then uploads them.
 * Caller saves `attachmentId` in `uploads.json` in `onId` so a crash or stop leaves nothing unrecorded.
 */
export async function uploadChatAttachment(input: {
  bytes: Uint8Array;
  mimeType: string;
  name: string;
  onId: (id: string) => void;
  signal?: AbortSignal;
  type: "image" | "file";
}): Promise<ChatAttachment> {
  input.signal?.throwIfAborted();
  const client = await T3_RUNTIMES.chatClient();
  if (!client.upload) throw new Error("Uploads are unavailable.");
  const issued = UploadUrl.parse(
    await client.rpc("attachments.createUploadUrl", {
      mimeType: input.mimeType,
      name: input.name,
      sizeBytes: input.bytes.byteLength,
      type: input.type,
    })
  );
  input.onId(issued.attachmentId);
  input.signal?.throwIfAborted();
  await client.upload(
    issued.relativeUrl,
    input.bytes,
    input.mimeType,
    input.signal
  );
  return {
    id: issued.attachmentId,
    mimeType: input.mimeType,
    name: input.name,
    sizeBytes: input.bytes.byteLength,
    type: input.type,
  };
}

/** Asks T3 to delete a pending upload original, bounded and best-effort. */
export async function deleteChatPendingUpload(attachmentId: string) {
  try {
    const client = await Promise.race([
      T3_RUNTIMES.chatClient(),
      Bun.sleep(3000).then(() => undefined),
    ]);
    if (!client) return;
    await Promise.race([
      client.rpc("attachments.delete", { attachmentId }),
      Bun.sleep(5000),
    ]);
  } catch {
    // Best-effort RPC; caller verifies removal on disk.
  }
}

/** Reads bytes of an attachment held by the current chat through T3's signed asset route. */
export async function readChatAttachment(
  attachment: { id: string; mimeType: string; name: string },
  signal?: AbortSignal
): Promise<Response | undefined> {
  const client = await T3_RUNTIMES.chatClient();
  if (!client.fetchAsset) return undefined;
  const { relativeUrl } = AssetUrl.parse(
    await client.rpc("assets.createUrl", {
      resource: {
        _tag: "attachment",
        attachmentId: attachment.id,
        disposition: "attachment",
        fileName: attachment.name,
        mimeType: attachment.mimeType,
      },
    })
  );
  const res = await client.fetchAsset(relativeUrl, signal);
  return res.ok ? res : undefined;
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
