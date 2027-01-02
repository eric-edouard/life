// A conversation's runs as the feed and readers read them. Runs are made by intelligence.ts; those
// of prompt version 11 and before also hold a summary (chapters, title, TLDR), read by
// `latestSummary`.

import type { Db } from "@voice/db";

import { readValidRun } from "../store/index";
import { renderSpeakers, tokenNames } from "./speaker-tokens";
import { LAST_SUMMARY_VERSION, Result } from "./voices-call";

// The latest valid run that holds a summary (prompt version 11 or before), which new runs
// don't replace: the feed's title and TLDR, and the text its tokens render in.
export const latestSummary = (db: Db, conversationId: string) =>
  latestValid(db, conversationId, LAST_SUMMARY_VERSION);

export function latestValid(
  db: Db,
  conversationId: string,
  maxVersion?: number
) {
  const run = readValidRun(db, conversationId, maxVersion);
  const result = Result.safeParse(run?.result).data;
  return run && result ? { ...run, result } : null;
}

// How the conversation's latest summary reads now: each speaker token with its voice's current
// name (the feed renders its chapters and TLDR with it).
export function rendererFor(db: Db, conversationId: string) {
  const tokens = latestSummary(db, conversationId)?.result.speakerTokens;
  const names =
    tokens !== undefined && tokens.length > 0
      ? tokenNames(db, conversationId, tokens)
      : {};
  return (text: string) => renderSpeakers(text, names);
}
