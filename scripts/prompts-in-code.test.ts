import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Instructions to a model or an agent live in `prompts/`, read through `promptText` or `briefText`, never as prose in
// code (his yes of 6 Dec 2026). A long string literal that talks to its reader ("you", "your") is one.
const LITERAL = /`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"/g;
const YOU = /\b(you|your)\b/i;
const WORDS = / /g;
const LONG = 300;

/**
 * The files that still hold such prose, and how many: each count may only fall. Tool descriptions (door-mcp, the
 * connector's mcp*, events, card-request, needs, answer-blocks) are being cut down (item 7 of the debt review of 6 Dec
 * 2026); the briefs and steers (caretaker-brief, first-turns, life-work, main-session-prompt, role-agents,
 * spending-stop, t3-thread) each move to prompts/ naming {{owner}}, on his OK of its wording; oauth's page and the
 * owner rule itself stay.
 */
const STILL_IN_CODE: Record<string, number> = {
  "apps/server/src/desk/caretaker-brief.ts": 3,
  "apps/server/src/desk/door-mcp.ts": 8,
  "apps/server/src/desk/first-turns.ts": 1,
  "apps/server/src/desk/life-work.ts": 1,
  "apps/server/src/desk/main-session-prompt.ts": 1,
  "apps/server/src/desk/role-agents.ts": 1,
  "apps/server/src/desk/spending-stop.ts": 1,
  "apps/server/src/desk/t3-thread.ts": 1,
  "apps/server/src/host/events.ts": 1,
  "apps/server/src/host/http/mcp-answer-check.ts": 1,
  "apps/server/src/host/http/mcp-main-session.ts": 1,
  "apps/server/src/host/http/mcp.ts": 7,
  "apps/server/src/host/http/oauth.ts": 1,
  "apps/server/src/memory/card-request.ts": 6,
  "apps/server/src/memory/needs.ts": 1,
  "apps/server/src/models/prompt-parts.ts": 1,
  "apps/server/src/records/answer-blocks.ts": 4,
};

const proseIn = (source: string) =>
  [...source.matchAll(LITERAL)].filter(
    ([t]) =>
      t.length >= LONG && YOU.test(t) && (t.match(WORDS)?.length ?? 0) > 40
  ).length;

test("no new instructions to a model or an agent are written in code: they live in prompts/", () => {
  const found = Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts"])
      .filter((f) => !f.endsWith(".test.ts"))
      .map((f) => [f, proseIn(readFileSync(join(LIFE_CODE_DIR, f), "utf8"))])
      .filter(([, n]) => n > 0)
  );
  for (const [file, n] of Object.entries(found)) {
    expect([file, n]).toEqual([file, Math.min(n, STILL_IN_CODE[file] ?? 0)]);
  }
});
