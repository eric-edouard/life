import { appendFileSync } from "node:fs";
import { clock } from "../../../core/clock";
import { readLinesReverse } from "../../../core/file-lines";

// A pi session's repair before it resumes (the v4 plan, bundle C, after Nod's `checkpoint.ts`): a turn killed mid-call
// (a crash, an agent service restart, a stop) leaves its last tool calls with no result in the session file. pi's request would
// answer them "No result provided", which reads as if the call ran and gave nothing; each is closed instead with a
// result that says what is known: it was interrupted, and whether it ran is unknown. Only the session's trailing calls:
// a dangling call further back was answered by the talk after it. An answer that ended aborted or failed is left alone:
// pi drops it from the request but sends its results, so a result for its calls would answer a call that isn't there,
// which a strict provider refuses on every resume (Nod's `checkpoint.ts`). A session file is a tree: only the branch pi
// resumes counts, from its leaf (the last entry) up its parents, as pi's `buildSessionPath`, never the file's order.

/** The result a dangling call is closed with. */
export const INTERRUPTED =
  "Interrupted: this call's outcome is unknown (it may or may not have run). Check before you repeat it.";

interface Entry {
  id?: string;
  message?: {
    content?: { id?: string; name?: string; type: string }[] | string;
    role?: string;
    stopReason?: string;
    toolCallId?: string;
  };
  parentId?: string | null;
  type: string;
}

const parsed = (line: string): Entry | undefined => {
  try {
    return JSON.parse(line) as Entry;
  } catch {
    // a torn last line: pi skips it too
    return undefined;
  }
};

/** The branch pi resumes: from the leaf (the last entry but the header) up its parents; the caller reverses it root first. */
// Only its trailing calls matter: scan backwards in bounded chunks, following parents
// past abandoned branches, and stop at the active assistant instead of reading its history.
function* activeBranchOf(file: string): Generator<Entry> {
  let previous: Entry | undefined;
  const lines = readLinesReverse(file, undefined, { withTail: true });
  for (const line of lines) {
    const entry = parsed(line);
    if (
      entry?.id !== undefined &&
      entry.id !== "" &&
      entry.type !== "session" &&
      (previous === undefined || entry.id === previous.parentId)
    ) {
      yield entry;
      previous = entry;
    }
    if (
      previous !== undefined &&
      ((previous.parentId ?? "") === "" ||
        (previous.type === "message" &&
          previous.message?.role !== "toolResult"))
    ) {
      return;
    }
  }
}

/** Closes session file `file`'s trailing tool calls that have no result, appending one result each; how many it closed. */
export function closeDanglingCalls(file: string, now = clock()) {
  const entries = [...activeBranchOf(file)].reverse();
  const at = entries.findLastIndex(
    (e) => e.type === "message" && e.message?.role === "assistant"
  );
  const answer = entries[at]?.message;
  if (answer?.stopReason === "aborted" || answer?.stopReason === "error") {
    return 0;
  }
  const asked = answer?.content;
  const after = entries.slice(at + 1).filter((e) => e.type === "message");
  // Anything but tool results after the last answer: its calls were answered, the talk went on.
  if (
    !Array.isArray(asked) ||
    after.some((e) => e.message?.role !== "toolResult")
  ) {
    return 0;
  }
  const answered = new Set(after.map((e) => e.message?.toolCallId));
  const dangling = asked.filter(
    (c) => c.type === "toolCall" && c.id && !answered.has(c.id)
  );
  let parentId = entries.at(-1)?.id ?? null;
  const lines = dangling.map((c) => {
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const line = {
      id,
      message: {
        content: [{ text: INTERRUPTED, type: "text" }],
        isError: true,
        role: "toolResult",
        timestamp: now.getTime(),
        toolCallId: c.id,
        toolName: c.name ?? "",
      },
      parentId,
      timestamp: now.toISOString(),
      type: "message",
    };
    parentId = id;
    return `${JSON.stringify(line)}\n`;
  });
  if (lines.length > 0) {
    appendFileSync(file, `\n${lines.join("")}`);
  }
  return lines.length;
}
