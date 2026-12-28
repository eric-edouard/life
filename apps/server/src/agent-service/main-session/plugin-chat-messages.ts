import { z } from "zod";

import { T3Message, T3Run, t3RowsOf } from "../runtimes/t3/t3-wire";
import type { T3Projection } from "../runtimes/t3/t3-wire";
import type { ChatRecord } from "./plugin-chat-record";
import { chatFailureOf } from "./plugin-chat-turn";

// The UTF-16 length keeps the phone's text separate even if its words contain context delimiters.
export const chatText = (prefix: string, text: string) =>
  `[Life context ${prefix.length}]\n${prefix}${text}`;
const ownerText = (text: string) => {
  const marker = /^\[Life context (\d+)\]\n/u.exec(text);
  return marker ? text.slice(marker[0].length + Number(marker[1])) : text;
};
const Message = T3Message.extend({ createdAt: z.string() });
export function messagesOf(
  record: Pick<ChatRecord, "ids" | "failure" | "finished">,
  projection: T3Projection,
  running?: string
) {
  const runs = t3RowsOf(T3Run, projection.runs);
  const rows = t3RowsOf(Message, projection.messages);
  const messages = [];
  for (const run of runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
    if (!record.ids.includes(run.userMessageId)) continue;
    const owner = rows.find((m) => m.id === run.userMessageId);
    if (!owner) continue;
    messages.push({
      id: owner.id,
      by: "owner",
      text: ownerText(owner.text),
      at: owner.createdAt,
      ended: "done",
    });
    if (running === owner.id) continue;
    const replies = rows.filter(
      (m) => m.runId === run.id && m.role === "assistant"
    );
    const last = replies.at(-1);
    const failure =
      record.failure?.id === owner.id ? record.failure.why : undefined;
    const isFinished =
      run.status === "completed" ||
      record.finished?.includes(owner.id) === true;
    const ended =
      failure !== undefined || run.status === "failed"
        ? "failed"
        : isFinished && last
          ? "done"
          : "stopped";
    messages.push({
      id: last?.id ?? run.id,
      by: "model",
      text: replies.map((m) => m.text).join("\n\n"),
      at: last?.createdAt ?? run.completedAt ?? owner.createdAt,
      ended,
      ...(ended === "failed" ? { why: failure ?? chatFailureOf("") } : {}),
    });
  }
  return messages;
}
