import { expect, test as it } from "bun:test";
import { readGateCode } from "@life/server/src/test-data/architecture-gate";

// A refusal is a `Refused` (`core/refused.ts`) carrying its kind: no code reads a prefix back from words but
// `refusalOfWords`, and the swept send, decision and matter paths throw only through its constructors.

const PREFIX =
  "not sent|may have gone|may have happened|may not be deleted|not deleted|Not deleted|not done|Not done|Not asked|Invalid arguments";
/** A prefix read from words: `startsWith("not sent")`, `/^(not sent|may have gone): /`. */
const PREFIX_PARSE = new RegExp(
  `(?:startsWith|endsWith|includes)\\(\\s*["'\`](?:${PREFIX})|/\\^?\\(?(?:${PREFIX})[|):]`,
  "g"
);
/** A refusal thrown by hand: `new Error("not sent: …")`. */
const HAND_THROW = new RegExp(`new Error\\(\\s*["'\`](?:${PREFIX}):`, "g");
/** A refusal rewrapped or decorated by hand: `Object.assign(new Error(…))`, `new Error(e.message.replace(…))`. */
const REWRAP =
  /Object\.assign\(\s*new Error\(|new Error\(\s*[\w.]+\.message\.replace\(/g;

/** The swept paths: refusals only through `core/refused.ts`'s constructors. */
const SWEPT = [
  "apps/server/src/core/replay.ts",
  "apps/server/src/host/matters/correct-matter.ts",
  "apps/server/src/memory/owner-requests/",
  "apps/server/src/memory/matters/",
  "apps/server/src/sources/shared/contract.ts",
  "apps/server/src/sources/mail/gmail-send.ts",
  "apps/server/src/sources/imessage/imessage-automation-proof.ts",
  "apps/server/src/sources/imessage/imessage-chats.ts",
  "apps/server/src/sources/matrix/matrix-redact.ts",
  "apps/server/src/sources/matrix/matrix-send.ts",
  "apps/server/src/sources/imessage/imessage-app-automation.ts",
  "apps/server/src/sources/imessage/imessage-app.ts",
];
const isSwept = (file: string) => SWEPT.some((p) => file.startsWith(p));

/** Prefix reads left at W1-ENGINE, owned by their batches (B-HOST, B-CARDS, B-BASE): a count may only go down. */
const PREFIX_PARSE_BASELINE: Record<string, number> = {
  "apps/server/src/core/log-line.ts": 2,
  "apps/server/src/host/acts/change-directory-entry.ts": 1,
  "apps/server/src/host/http/status-reads.ts": 1,
  "apps/server/src/host/messaging/network-sign-in.ts": 1,
};
/** Refusals thrown by hand outside the swept paths at W1-ENGINE: a count may only go down. */
const HAND_THROW_BASELINE: Record<string, number> = {
  "apps/server/src/agent-service/assignments/assignment-writes.ts": 1,
  "apps/server/src/agent-service/caretaker/complaint-intake.ts": 2,
  "apps/server/src/agent-service/owner-requests/owner-request-asks.ts": 12,
  "apps/server/src/agent-service/owner-requests/owner-request-home.ts": 2,
  "apps/server/src/agent-service/owner-requests/spending-stop.ts": 2,
  "apps/server/src/agent-service/main-session/life-work-live.ts": 2,
  "apps/server/src/agent-service/main-session/main-questions.ts": 1,
  "apps/server/src/agent-service/main-session/main-session-turn-state.ts": 4,
  "apps/server/src/agent-service/t3/life-work.ts": 1,
  "apps/server/src/agent-service/t3/t3-thread.ts": 7,
  "apps/server/src/host/acts/change-directory-entry.ts": 1,
  "apps/server/src/host/acts/change-todo-item.ts": 4,
  "apps/server/src/host/agents/agent-post-repos.ts": 3,
  "apps/server/src/host/agents/change-registered-agent.ts": 3,
  "apps/server/src/host/owner-requests/answer-result.ts": 1,
  "apps/server/src/host/owner-requests/answer-undo.ts": 2,
  "apps/server/src/host/owner-requests/complaints.ts": 5,
  "apps/server/src/host/owner-requests/owner-request-event-calendar.ts": 1,
  "apps/server/src/host/owner-requests/draft-files.ts": 3,
  "apps/server/src/host/commands/instructions-command.ts": 1,
  "apps/server/src/host/commands/settings-command.ts": 2,
  "apps/server/src/host/messaging/bridges.ts": 4,
  "apps/server/src/host/messaging/chat-acts.ts": 1,
  "apps/server/src/host/messaging/chat-marks.ts": 11,
  "apps/server/src/host/messaging/chat-page.ts": 3,
  "apps/server/src/host/messaging/network-sign-in.ts": 9,
  "apps/server/src/host/messaging/quick-suggestions.ts": 1,
  "apps/server/src/host/messaging/translate-text.ts": 1,
  "apps/server/src/host/settings/settings-gate.ts": 17,
  "apps/server/src/host/setup/mac-steps.ts": 3,
  "apps/server/src/memory/asks/draft.ts": 5,
  "apps/server/src/memory/corrections/delete-from-memory.ts": 4,
  "apps/server/src/memory/corrections/deletion-targets.ts": 18,
  "apps/server/src/wire/settings/setting-definitions.ts": 3,
};

interface Source {
  file: string;
  source: string;
}

const countsOf = (pattern: RegExp, files: Source[]) =>
  Object.fromEntries(
    files.flatMap(({ file, source }) => {
      const n = source.match(pattern)?.length ?? 0;
      return n > 0 ? [[file, n]] : [];
    })
  );

const overOf = (
  counts: Record<string, number>,
  baseline: Record<string, number>
) =>
  Object.fromEntries(
    Object.entries(counts).filter(([file, n]) => n > (baseline[file] ?? 0))
  );

/** Every breach: a prefix read or a hand throw above its baseline, and in a swept file any hand throw or rewrap. */
const breachesOf = (files: Source[]) => {
  const free = files.filter(
    ({ file }) => file !== "apps/server/src/core/refused.ts"
  );
  const swept = free.filter(({ file }) => isSwept(file));
  return {
    handThrows: overOf(
      countsOf(
        HAND_THROW,
        free.filter(({ file }) => !isSwept(file))
      ),
      HAND_THROW_BASELINE
    ),
    prefixParses: overOf(countsOf(PREFIX_PARSE, free), PREFIX_PARSE_BASELINE),
    swept: countsOf(HAND_THROW, swept),
    sweptRewraps: countsOf(REWRAP, swept),
  };
};

const CLEAN = { handThrows: {}, prefixParses: {}, swept: {}, sweptRewraps: {} };

it("refusal-carriers: no prefix read or hand-thrown refusal grows back", () => {
  expect(breachesOf(readGateCode(["apps/server/src"]))).toEqual(CLEAN);
});

it("refusal-prefix-parse-refused: rejects a prefix read, a hand throw, a rewrap and a count above baseline", () => {
  const swept = "apps/server/src/sources/matrix/matrix-send.ts";
  const other = "apps/server/src/host/messaging/chat-marks.ts";
  expect(
    breachesOf([
      {
        file: "apps/server/src/x.ts",
        source: 'e.message.startsWith("not sent:")',
      },
      {
        file: "apps/server/src/y.ts",
        source: "const O = /^(not sent|may have gone): /;",
      },
      { file: swept, source: "throw new Error(`not sent: x`);" },
      {
        file: "apps/server/src/memory/owner-requests/z.ts",
        source:
          'throw Object.assign(new Error(w), { canRetry });\nthrow new Error(e.message.replace(NOT_DELETED, ""));',
      },
      { file: other, source: 'throw new Error("Not done: x");'.repeat(12) },
    ])
  ).toEqual({
    handThrows: { [other]: 12 },
    prefixParses: { "apps/server/src/x.ts": 1, "apps/server/src/y.ts": 1 },
    swept: { [swept]: 1 },
    sweptRewraps: { "apps/server/src/memory/owner-requests/z.ts": 2 },
  });
  expect(
    breachesOf([
      {
        file: swept,
        source: 'throw notSent(why);\nrefusalOfWords(text) === "not_sent";',
      },
    ])
  ).toEqual(CLEAN);
});
