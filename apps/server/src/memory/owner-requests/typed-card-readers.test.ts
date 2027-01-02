import { expect, test as it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Who reads his typed cards (chats-tab spec §5.1, "Who reads typed cards: none by default"): `agentQuestionsNow` leaves
// them out unless a caller passes `includeOwnerComposedMessages: true`, and only the readers of what is true of a chat or a record may.
// A new keeper is a request in review: add it here with why. Every other reader (Ask Life's prompt, read_life_conversation, his
// open requests, the push, agents' polls and matters) stays on the default, so his composer never reaches them.

const SRC = join(import.meta.dir, "../..");

/** The keepers, each with what it reads typed cards for. */
const KEEPERS: Record<string, string> = {
  "host/owner-requests/answer-result-helpers.ts":
    "his answer's proof, and an open typed card's check",
  "host/owner-requests/answer-undo.ts": "his Undo of a sent typed card",
  "host/owner-requests/draft-files.ts": "the sweep keeps a typed card's files",
  "host/owner-requests/scheduled-sends.ts":
    "fires due scheduled sends and pushes failures (his typed cards too)",
  "host/life-thread/life-thread-items.ts":
    "his own message in place of the draft it withdrew, on his own apps' thread alone",
  "host/messaging/chat-changes.ts": "the chat page's draft (his own Not sent)",
  "host/messaging/chat-fold.ts": "the chat list's draft (his own Not sent)",
  "host/status/activity-page.ts":
    "Activity's words for his own send: its recipient's name and \"your message\"",
  "host/watcher/style-refresh.ts":
    "his sent typed card refreshes its chat's style",
  "memory/owner-requests/submitted-requests.ts":
    "the sent drafts no style learns from (his typed words do)",
  "memory/needs-owner/answer-submitted-request.ts": "his answer and its send",
  "memory/needs-owner/answered-himself.ts":
    "his own message withdraws his open card",
  "memory/owner-requests/owner-request-actions.ts":
    "the action log's acts, his typed sends too",
  "memory/needs-owner/submit-owner-request.ts":
    "the contest, the Send withdrawal, a deletion's withdrawals",
  "memory/needs-owner/hand-edit.ts": "his hand edit of a card",
  "memory/delete-from-memory.ts": "a deleted message reaches every card",
  "memory/deletion-targets.ts": "his deletion names any card by its id",
  "test-data/card-version.ts":
    "a test's card version, as his app reads any card",
};

it("typed-card-readers: only designated readers include owner-composed messages", () => {
  const callers = [...new Bun.Glob("**/*.ts").scanSync(SRC)]
    .filter(
      (f) =>
        !f.endsWith(".test.ts") &&
        readFileSync(join(SRC, f), "utf8").includes(
          "includeOwnerComposedMessages: true"
        )
    )
    .sort();
  // Exactly the keepers: a stale entry would pre-approve a new reader there unreviewed.
  expect(callers).toEqual(Object.keys(KEEPERS).sort());
  for (const reader of [
    "agent-service/main-session/main-session-prompt.ts",
    "host/life-thread/life-thread.ts",
    "host/owner-requests/owner-request-push.ts",
  ]) {
    expect(callers).not.toContain(reader);
  }
});
