import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Who reads his typed cards (chats-tab spec §5.1, "Who reads typed cards: none by default"): `agentQuestionsNow` leaves
// them out unless a caller passes `withTyped: true`, and only the readers of what is true of a chat or a record may.
// A new keeper is a decision in review: add it here with why. Every other reader (Ask Life's prompt, read_thread, his
// inbox, the push, agents' polls and matters) stays on the default, so his composer never reaches them.

const SRC = join(import.meta.dir, "../..");

/** The keepers, each with what it reads typed cards for. */
const KEEPERS: Record<string, string> = {
  "host/agents/action-log.ts": "the action log keeps every card",
  "host/cards/answer-result.ts":
    "his answer's proof, and an open typed card's check",
  "host/cards/answer-undo.ts": "his Undo of a sent typed card",
  "host/cards/draft-files.ts": "the sweep keeps a typed card's files",
  "host/messaging/chat-changes.ts": "the chat page's draft (his own Not sent)",
  "host/messaging/chat-fold.ts": "the chat list's draft (his own Not sent)",
  "host/messaging/quick-suggestions.ts":
    "his typed card sending holds a suggestion; its block makes a fresh one",
  "host/watcher/style-refresh.ts":
    "his sent typed card refreshes its chat's style",
  "memory/decisions/agent-questions.ts":
    "the sent drafts no style learns from (his typed words do)",
  "memory/decisions/answer-agent-question.ts": "his answer and its send",
  "memory/decisions/answered-himself.ts":
    "his own message withdraws his open card",
  "memory/decisions/card-acts.ts": "the action log's acts, his typed sends too",
  "memory/decisions/decision-ask.ts":
    "the contest, the Send withdrawal, a deletion's withdrawals",
  "memory/decisions/hand-edit.ts": "his hand edit of a card",
  "memory/delete-from-memory.ts": "a deleted message reaches every card",
  "memory/deletion-targets.ts": "his deletion names any card by its id",
};

test("typed-card-readers: exactly the keepers read his typed cards (`withTyped: true`); every other reader leaves them out", () => {
  const callers = [...new Bun.Glob("**/*.ts").scanSync(SRC)]
    .filter(
      (f) =>
        !f.endsWith(".test.ts") &&
        readFileSync(join(SRC, f), "utf8").includes("withTyped: true")
    )
    .sort();
  // Exactly the keepers: a stale entry would pre-approve a new reader there unreviewed.
  expect(callers).toEqual(Object.keys(KEEPERS).sort());
  for (const reader of [
    "desk/main-session/main-session-prompt.ts",
    "host/cards/life-thread.ts",
    "host/cards/decision-push.ts",
  ]) {
    expect(callers).not.toContain(reader);
  }
});
