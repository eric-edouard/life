import { z } from "zod";

import { askFilesOf } from "../../agent-service-reads/ask-files";
import { threadEntriesShownOf } from "../../agent-service-reads/thread-reads";
import { isGoneOf } from "../../host/life-thread/life-thread";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { AskFile, MainSessionAnswer } from "../../wire/main-session-wire";
import {
  CUT_BY_RESTART,
  errorAnswerOf,
  NO_ANSWER,
  presentThreadFailure,
} from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import type { Ask } from "./main-session-prompt";
import { usageContextOf } from "./main-turn-end";
import { askEntryOf } from "./thread-entries";

const StringList = z.array(z.string());

/** An ask's files as one comparable key: their ids in his order. */
const filesKeyOf = (files: AskFile[] | undefined) =>
  (files ?? []).map((f) => f.id).join(" ");

/**
 * An ask stored under key `key` before this process knew it (a retry after a restart): its answer as stored, or why
 * not (other words or files); a stored ask that never ended runs again on its entry. Never rewrites what was answered.
 */
export function storedAnswerOf(
  db: AgentService["db"],
  key: string,
  ask: Pick<Ask, "files" | "words" | "press">
): MainSessionAnswer | { entry: number; kind?: never } | undefined {
  const e = askEntryOf(db, key);
  if (!e) {
    return undefined;
  }
  if (e.deleted_at !== null || isGoneOf(deletionsNow().refs, e)) {
    return { kind: "error", what: "This ask was deleted." };
  }
  if (
    e.kind === "wake_dismissed" &&
    e.words === "" &&
    e.error !== null &&
    e.error !== ""
  ) {
    return errorAnswerOf(e.id, e.error, "wake_dismissed");
  }
  if (
    (ask.press === undefined && e.words !== (ask.words ?? "")) ||
    filesKeyOf(askFilesOf(db, e.id)) !== filesKeyOf(ask.files)
  ) {
    return { kind: "error", what: "Not done: this key asked other words." };
  }
  const errorAnswer = (raw: string) => {
    const presented = presentThreadFailure(raw, usageContextOf());
    const text = presented?.text ?? raw;
    const code =
      presented?.isBlocked === true
        ? "blocked"
        : presented?.canContinue === true
          ? "interrupted"
          : null;
    return errorAnswerOf(e.id, text, code, presented?.action);
  };
  if (e.answered_at === null || e.answered_at === "") {
    // A non-null `turn_id` means a turn was claimed and never proven unstarted: never auto-replay a possibly dispatched ask.
    if (e.turn_id !== null) {
      return errorAnswer(e.error ?? CUT_BY_RESTART);
    }
    return { entry: e.id };
  }
  if (e.answer === null) {
    return errorAnswer(e.error ?? NO_ANSWER);
  }
  const replyEntry = threadEntriesShownOf(db, [e.id])[0]?.entry.replyEntry;
  return {
    acts: [],
    entry: e.id,
    kind: "reply",
    refs: StringList.parse(JSON.parse(e.refs)),
    ...(typeof replyEntry === "number" ? { replyEntry } : {}),
    text: e.answer,
  };
}
