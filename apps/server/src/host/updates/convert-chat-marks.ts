import { copyFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { readJson, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { ChatMarksFile, DEFAULT_CHAT_FILTERS } from "../../records/chat-mark";

// One-time: v0.9 and v0.10 kept "Archive automatically" in `chat-marks.json` as `archiveKinds`, which the strict record
// refuses, so no chat mark could be read. His choice becomes a chat filter in words, beside the default one. Life's start
// runs it (`startup-admission.ts`).

const BUSINESS_FILTER = {
  id: "cf_business",
  on: true,
  words: "One-to-one chats with a company or an organization",
};

/** The marks at `path` as the current record; undefined with nothing to convert, or when they can't be read anyway. */
function convertedMarksOf(path: string): ChatMarksFile | undefined {
  let stored: Record<string, unknown> | undefined;
  try {
    stored = readJson<Record<string, unknown>>(path);
  } catch {
    return undefined;
  }
  if (!stored || !("archiveKinds" in stored)) {
    return undefined;
  }
  const { archiveKinds, ...rest } = stored;
  const wasOn =
    Array.isArray(archiveKinds) && archiveKinds.includes("business");
  return ChatMarksFile.safeParse({
    ...rest,
    ...(wasOn && rest.filters === undefined
      ? { filters: [...DEFAULT_CHAT_FILTERS, BUSINESS_FILTER] }
      : {}),
  }).data;
}

export const chatMarksOf = (stateDir: string) =>
  join(stateDir, "chat-marks.json");

export const needsChatMarksConversion = (path: string) =>
  convertedMarksOf(path) !== undefined;

/** Converts the marks at `path` in their writers' turn, beside a copy; a second run finds nothing. */
export async function convertChatMarks(path: string): Promise<void> {
  const inTurn = oneAtATimeAcross(join(dirname(path), "chat-marks.lock"));
  await inTurn(() => {
    const marks = convertedMarksOf(path);
    if (marks) {
      copyFileSync(
        path,
        join(
          dirname(path),
          `${basename(path)}.before-conversion-${crypto.randomUUID()}`
        )
      );
      writeJson(path, marks);
    }
    return Promise.resolve();
  });
}
