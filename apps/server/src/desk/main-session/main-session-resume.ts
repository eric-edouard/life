import { clock } from "../../core/clock";
import { asksAnswererOf } from "../../core/settings";
import { askFilesOf } from "../../host/ask-files";
import { ASK_KEPT_FOR, WAITING_ASKS } from "../../host/event-poll";
import type { MainSessionScreen } from "../../records/main-session-wire";
import { type Desk, readSpokenAsksCursor } from "../store/desk-store";
import { askMainSession } from "./main-session";
import { CUT_BY_RESTART } from "./spoken-ask-intake";
import { endEntryWith } from "./thread-entries";

// An ask answered from outside that a restart caught finishes once Life is back (his ruling of 4 Dec 2026): what
// waited on it lived in the process (`main-session-outside.ts`). At the desk's start each one still waiting goes back
// through `askMainSession` under its key, with no one hearing yet: the answerer gets it again (`ask.received` gives
// every ask still waiting), and his phone's retry under that key joins it, never asking twice. Spoken asks resume on
// the spoken intake's own tick. One older than `ASK_KEPT_FOR`, or with no key to join, ends with his line.

interface Waiting {
  ask_key: string | null;
  asked_at: string;
  id: number;
  screen: string | null;
  words: string;
}

/** Resumes, at the desk's start, every ask answered from outside that is still waiting; ends the ones it can't. */
export function resumeOutsideAsks(desk: Desk) {
  if (!asksAnswererOf()) {
    return;
  }
  const { db } = desk;
  const spoken = new Set(readSpokenAsksCursor(db).waiting);
  const since = new Date(clock().getTime() - ASK_KEPT_FOR).toISOString();
  for (const e of db
    .query<Waiting, [string]>(WAITING_ASKS)
    .all(new Date(0).toISOString())) {
    if (e.ask_key && spoken.has(e.ask_key)) {
      continue;
    }
    if (!e.ask_key || e.asked_at <= since) {
      endEntryWith(db, e.id, CUT_BY_RESTART, true);
      continue;
    }
    const files = askFilesOf(db, e.id);
    // Its answer is its own: `askMainSession` ends the entry whatever happens, and his retry joins it.
    askMainSession(
      desk,
      {
        key: e.ask_key,
        ...(e.screen
          ? { screen: JSON.parse(e.screen) as MainSessionScreen }
          : {}),
        ...(e.words ? { words: e.words } : {}),
        ...(files.length ? { files } : {}),
      },
      () => undefined
    );
  }
}
