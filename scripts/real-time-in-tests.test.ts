import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Every flaky test of Dec 2026 waited on real time or the real machine: a fixed sleep, a timer, a real watcher or socket,
// a duration read off the wall clock. Each passed idle and failed at load 40+. The owner's yes of 9 Dec 2026: banned.
// Across newlines at a dot and type arguments (`Bun.serve<Data>(`); a string holding a script may still count.
const REAL_TIME =
  /\bBun\s*\.\s*sleep\(|\bset(?:Timeout|Interval)\(|(?<![\w$]|\.\s*)(?:fs\s*\.\s*)?watch\(|\bperformance\s*\.\s*now\(|\bDate\s*\.\s*now\(|\bBun\s*\.\s*serve\s*(?:<[^>]*>)?\(/g;
// Comments, blanked with their newlines kept so a hit keeps its line; `://` in a URL is no comment.
const COMMENT = /\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm;
const HOW_TO =
  "inject a clock or a trigger instead (desk-tick.test.ts passes `() => clock.at`; bun:test's setSystemTime moves clock())";

// Each older test file's exact count of real-time calls (9 Dec 2026), lowered as it shrinks; at 0 it leaves. A new file has 0.
const CAPS: Record<string, number> = {
  "apps/server/src/core/embedder.test.ts": 1,
  "apps/server/src/core/file-trigger.test.ts": 28,
  "apps/server/src/core/lock.test.ts": 1,
  "apps/server/src/core/pinned.test.ts": 2,
  "apps/server/src/core/proc.test.ts": 4,
  "apps/server/src/core/service.test.ts": 1,
  "apps/server/src/core/sqlite.test.ts": 1,
  "apps/server/src/desk/agent-turns/agent-turns.test.ts": 12,
  "apps/server/src/desk/agent-turns/main-session-turns.test.ts": 7,
  "apps/server/src/desk/agent-turns/stage2b-reliability.test.ts": 12,
  "apps/server/src/desk/assignments.test.ts": 3,
  "apps/server/src/desk/caretaker/complaints.test.ts": 4,
  "apps/server/src/desk/desk-tick.test.ts": 5,
  "apps/server/src/desk/door/agent-decision-asks.test.ts": 2,
  "apps/server/src/desk/door/desk-door.test.ts": 2,
  "apps/server/src/desk/main-session/ask-files.test.ts": 2,
  "apps/server/src/desk/main-session/main-session-blocks.test.ts": 2,
  "apps/server/src/desk/main-session/main-session-fresh.test.ts": 4,
  "apps/server/src/desk/main-session/main-session-outside.test.ts": 14,
  "apps/server/src/desk/main-session/main-session-phone-changes.test.ts": 2,
  "apps/server/src/desk/main-session/main-session-steer.test.ts": 17,
  "apps/server/src/desk/main-session/main-session-switch.test.ts": 1,
  "apps/server/src/desk/main-session/main-session.test.ts": 11,
  "apps/server/src/desk/main-session/spoken-asks.test.ts": 3,
  "apps/server/src/desk/matter-conversation.test.ts": 1,
  "apps/server/src/desk/moves/agent-moves.test.ts": 2,
  "apps/server/src/desk/runtimes/codex/codex-app-runtime.test.ts": 5,
  "apps/server/src/desk/runtimes/codex/codex-live.test.ts": 2,
  "apps/server/src/desk/runtimes/codex/codex-turn-watch.test.ts": 10,
  "apps/server/src/desk/runtimes/host-sessions.test.ts": 5,
  "apps/server/src/desk/runtimes/pi/claude-hooks.test.ts": 2,
  "apps/server/src/desk/runtimes/pi/pi-connection.test.ts": 3,
  "apps/server/src/desk/runtimes/pi/pi-extension.test.ts": 1,
  "apps/server/src/desk/runtimes/pi/pi-runtime-spawn.test.ts": 1,
  "apps/server/src/desk/runtimes/pi/pi-terminal.test.ts": 1,
  "apps/server/src/desk/runtimes/provider-pause.test.ts": 1,
  "apps/server/src/desk/t3/t3-thread.test.ts": 3,
  "apps/server/src/desk/turn-context.test.ts": 5,
  "apps/server/src/desk/wakes/wait-contract.test.ts": 8,
  "apps/server/src/desk/wakes/worker-steer.test.ts": 8,
  "apps/server/src/host/answer-result-doing.test.ts": 4,
  "apps/server/src/host/answer-result.test.ts": 5,
  "apps/server/src/host/answer-undo.test.ts": 1,
  "apps/server/src/host/archive.test.ts": 13,
  "apps/server/src/host/ask-kinds-wire.test.ts": 1,
  "apps/server/src/host/backup.test.ts": 1,
  "apps/server/src/host/change-todo-item.test.ts": 2,
  "apps/server/src/host/chat-sync.test.ts": 13,
  "apps/server/src/host/connect-google.test.ts": 2,
  "apps/server/src/host/correct-matter.test.ts": 1,
  "apps/server/src/host/decision-ends.test.ts": 5,
  "apps/server/src/host/decision-push.test.ts": 9,
  "apps/server/src/host/done-seen.test.ts": 17,
  "apps/server/src/host/event-poll.test.ts": 33,
  "apps/server/src/host/http/chat-files-routes.test.ts": 3,
  "apps/server/src/host/http/mac-link.test.ts": 2,
  "apps/server/src/host/http/mcp-held-poll.test.ts": 5,
  "apps/server/src/host/http/mcp-main-session.test.ts": 1,
  "apps/server/src/host/http/mcp-progress.test.ts": 1,
  "apps/server/src/host/http/mcp.test.ts": 2,
  "apps/server/src/host/http/oauth.test.ts": 4,
  "apps/server/src/host/http/server.test.ts": 4,
  "apps/server/src/host/http/voice-forward.test.ts": 4,
  "apps/server/src/host/life-thread-wire.test.ts": 4,
  "apps/server/src/host/life-thread.test.ts": 12,
  "apps/server/src/host/mac-access.test.ts": 4,
  "apps/server/src/host/network-sign-in.test.ts": 1,
  "apps/server/src/host/status/snapshot.test.ts": 4,
  "apps/server/src/host/voice.test.ts": 1,
  "apps/server/src/host/watch.test.ts": 2,
  "apps/server/src/host/windows/children.test.ts": 1,
  "apps/server/src/host/windows/setup-server.test.ts": 1,
  "apps/server/src/host/windows/supervise.test.ts": 2,
  "apps/server/src/memory/conversation-summaries.test.ts": 3,
  "apps/server/src/memory/decisions/agent-questions.test.ts": 1,
  "apps/server/src/memory/decisions/answer-decision.test.ts": 3,
  "apps/server/src/memory/decisions/fix-decisions.test.ts": 1,
  "apps/server/src/memory/draft-send.test.ts": 1,
  "apps/server/src/memory/historical-collection-search.test.ts": 7,
  "apps/server/src/memory/index-writer.test.ts": 1,
  "apps/server/src/memory/matters/matter-eval.test.ts": 1,
  "apps/server/src/memory/matters/matter-events.test.ts": 4,
  "apps/server/src/memory/matters/matter-index.test.ts": 2,
  "apps/server/src/memory/memory-lock.test.ts": 1,
  "apps/server/src/memory/message-files.test.ts": 2,
  "apps/server/src/memory/passage-rebuild.test.ts": 1,
  "apps/server/src/memory/run.test.ts": 2,
  "apps/server/src/memory/schedule.test.ts": 1,
  "apps/server/src/memory/units.test.ts": 1,
  "apps/server/src/memory/words.test.ts": 4,
  "apps/server/src/models/describer.test.ts": 3,
  "apps/server/src/sources/bridged-chats.test.ts": 1,
  "apps/server/src/sources/bridged-details.test.ts": 1,
  "apps/server/src/sources/bridged.test.ts": 22,
  "apps/server/src/sources/imessage.test.ts": 1,
  "apps/server/src/sources/matrix-login.test.ts": 1,
  "apps/server/src/sources/matrix-send.test.ts": 2,
  "apps/server/src/sources/memory-reads-unchanged.test.ts": 4,
  "apps/server/src/sources/messages-app.test.ts": 2,
  "apps/server/src/sources/messaging-query-plans.test.ts": 2,
  "apps/server/src/sources/remembered-sign-in.test.ts": 1,
  "apps/server/src/sources/voice-server/voice-speakers.test.ts": 1,
  "apps/voice/apps/server/src/apns.test.ts": 6,
  "apps/voice/apps/server/src/archive-health.test.ts": 4,
  "apps/voice/apps/server/src/cutter.test.ts": 11,
  "apps/voice/apps/server/src/diagnostics.test.ts": 2,
  "apps/voice/apps/server/src/export.test.ts": 1,
  "apps/voice/apps/server/src/feed.test.ts": 9,
  "apps/voice/apps/server/src/intelligence.test.ts": 2,
  "apps/voice/apps/server/src/job-results.test.ts": 5,
  "apps/voice/apps/server/src/job-worker-stop.test.ts": 1,
  "apps/voice/apps/server/src/jobs-speech.test.ts": 2,
  "apps/voice/apps/server/src/jobs.test.ts": 6,
  "apps/voice/apps/server/src/mac-llm.test.ts": 5,
  "apps/voice/apps/server/src/naming-cache.test.ts": 2,
  "apps/voice/apps/server/src/quiet-ranges.test.ts": 21,
  "apps/voice/apps/server/src/rolling.test.ts": 5,
  "apps/voice/apps/server/src/routes/dictation.test.ts": 1,
  "apps/voice/apps/server/src/routes/voice-notes.test.ts": 1,
  "apps/voice/apps/server/src/scribe-dispatch.test.ts": 10,
  "apps/voice/apps/server/src/scribe-slots.test.ts": 3,
  "apps/voice/apps/server/src/speakers/upkeep.test.ts": 3,
  "apps/voice/apps/server/src/status.test.ts": 1,
  "apps/voice/apps/server/src/thin-phone/page-processing.test.ts": 5,
  "apps/voice/apps/server/src/titles.test.ts": 3,
  "apps/voice/apps/server/src/voice-linkage.test.ts": 1,
  "apps/voice/apps/server/src/voice-map-cache.test.ts": 2,
  "scripts/model-replay.test.ts": 3,
  "scripts/question-cases.test.ts": 4,
  "scripts/replay-outside.test.ts": 2,
  "scripts/run-step.test.ts": 2,
  "scripts/swap-wait.test.ts": 1,
};

test("no test waits on real time: CAPS holds each older file's exact count", () => {
  const counts: Record<string, number> = {};
  const over: string[] = [];
  for (const f of repoFiles(
    LIFE_CODE_DIR,
    ["apps", "scripts"],
    [".test.ts", ".test.tsx"]
  )) {
    const code = readFileSync(join(LIFE_CODE_DIR, f), "utf8").replace(
      COMMENT,
      (c) => c.replace(/[^\n]/g, " ")
    );
    const hits = [...code.matchAll(REAL_TIME)].map(
      (m) =>
        `${f}:${code.slice(0, m.index).split("\n").length}: ${m[0].replace(/\s+/g, "")}`
    );
    if (hits.length > 0) {
      counts[f] = hits.length;
    }
    if (hits.length > (CAPS[f] ?? 0)) {
      over.push(...hits);
    }
  }
  expect(over.length === 0 ? "" : `${over.join("\n")}\n${HOW_TO}`).toBe("");
  // A file that waits less lowers its cap here, so the count never creeps back.
  expect(counts).toEqual(CAPS);
});
