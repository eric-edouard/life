import { clock } from "../../core/clock";
import { HEADERS, text } from "../../host/connector/connector-http";
import {
  readChatAttachment,
  readChatThread,
} from "../runtimes/plugin-chat-runtime";
import type { IncomingChatFile } from "./plugin-chat-messages";
import { readChat } from "./plugin-chat-record";

export function streamPluginChat<T>(opts: {
  getActiveReply: () => string;
  getRevision: () => number;
  initial: T;
  isDeleting: () => boolean;
  readState: () => Promise<T | null>;
  signal: AbortSignal;
}) {
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      closed = true;
    },
    async start(controller) {
      const enc = new TextEncoder();
      let seen = opts.getRevision();
      let last = JSON.stringify({ chat: opts.initial });
      let reply = "";
      let heartbeat = clock().getTime();
      let refresh = clock().getTime() + 3000;
      try {
        controller.enqueue(enc.encode(`${last}\n`));
        while (!opts.signal.aborted) {
          if (closed) break;
          const force = seen !== opts.getRevision();
          if (force || clock().getTime() >= refresh) {
            seen = opts.getRevision();
            const chat = await opts.readState();
            if (chat === null) break;
            const line = JSON.stringify({ chat });
            if (force || line !== last) {
              controller.enqueue(enc.encode(`${line}\n`));
              last = line;
            }
            refresh = clock().getTime() + 3000;
          }
          const current = opts.getActiveReply();
          if (current !== reply) {
            reply = current;
            if (current && !opts.isDeleting())
              controller.enqueue(enc.encode(`${JSON.stringify({ reply })}\n`));
          }
          if (clock().getTime() - heartbeat >= 15000) {
            heartbeat = clock().getTime();
            controller.enqueue(enc.encode("\n"));
          }
          await Bun.sleep(100);
        }
      } finally {
        if (!closed) controller.close();
      }
    },
  });
  return new Response(body, {
    headers: { ...HEADERS, "content-type": "application/x-ndjson" },
  });
}

export async function readChatFileResponse(
  id: string,
  isDeleting: boolean,
  signal?: AbortSignal
) {
  const record = readChat();
  if (!record || record.deletion || isDeleting || !id)
    return text("not found", 404);
  try {
    const thread = await readChatThread(record.threadId);
    let found: { id: string; mimeType: string; name: string } | undefined;
    for (const m of thread.messages) {
      if (!record.ids.includes(m.id)) continue;
      const match = m.attachments?.find((a) => a.id === id);
      if (match) {
        found = match;
        break;
      }
    }
    if (!found) return text("not found", 404);
    const res = await readChatAttachment(found, signal);
    if (!res) return text("not found", 404);
    return new Response(res.body, {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.name)}`,
        "content-type": found.mimeType,
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return text("not found", 404);
  }
}

export async function parsePluginChatSendBody(
  req: Request
): Promise<{ files: IncomingChatFile[]; raw: unknown }> {
  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return { files: [], raw: await req.json().catch(() => null) };
  }
  const form = await req.formData().catch(() => null);
  if (!form) return { files: [], raw: null };
  const messagePart = form.get("message");
  let raw: unknown = null;
  if (typeof messagePart === "string" || messagePart instanceof Blob) {
    try {
      const textPart =
        typeof messagePart === "string"
          ? messagePart
          : await messagePart.text();
      raw = JSON.parse(textPart);
    } catch {
      raw = null;
    }
  }
  const files: IncomingChatFile[] = [];
  for (const entry of form.getAll("files")) {
    if (!(entry instanceof Blob)) {
      return { files: [], raw: null };
    }
    files.push({
      bytes: new Uint8Array(await entry.arrayBuffer()),
      mimeType: entry.type || "application/octet-stream",
      name: entry instanceof File ? entry.name : "file",
    });
  }
  return { files, raw };
}
