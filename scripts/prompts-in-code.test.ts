import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Instructions to a model or an agent live in `prompts/`, read through `promptText` or `briefText`, never as prose in
// code (his yes of 6 Dec 2026). A long string literal that talks to its reader ("you", "your") is one.
const LITERAL = /`(?:[^`\\]|\\.)*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
const YOU = /\b(you|your)\b/i;
const WORDS = / /g;
const LONG = 300;

/**
 * The files that still hold such prose and exactly how many, so none grows back: a file that loses some lowers its
 * count here. Tool descriptions (the door's door-mcp and *-tools, the connector's mcp* and tools/, events,
 * card-request, needs, answer-blocks) stay short (each tool's whole answer is its `ask/` page); oauth's page is a page, not an instruction, and the owner rule
 * itself is the one rule `promptText` puts first.
 */
const STILL_IN_CODE: Record<string, number> = {
  "apps/server/src/desk/door/main-session-tools.ts": 2,
  "apps/server/src/desk/door/outside-work-tools.ts": 2,
  "apps/server/src/desk/door/work-tools.ts": 3,
  "apps/server/src/desk/main-session/main-session-prompt.ts": 2,
  "apps/server/src/events/events.ts": 2,
  "apps/server/src/host/http/mcp.ts": 1,
  "apps/server/src/host/http/oauth.ts": 1,
  "apps/server/src/host/http/tools/agent-tools.ts": 3,
  "apps/server/src/host/http/tools/decision-tools.ts": 4,
  "apps/server/src/host/http/tools/event-tools.ts": 2,
  "apps/server/src/host/http/tools/life-status-tools.ts": 1,
  "apps/server/src/host/http/tools/matter-tools.ts": 1,
  "apps/server/src/host/http/tools/memory-read-tools.ts": 1,
  "apps/server/src/memory/decisions/decision-request.ts": 6,
  "apps/server/src/memory/needs.ts": 4,
  "apps/server/src/models/prompt-parts.ts": 1,
  "apps/server/src/records/answer-blocks.ts": 3,
};

const proseIn = (source: string) =>
  [...source.matchAll(LITERAL)].filter(
    ([t]) =>
      t.length >= LONG && YOU.test(t) && (t.match(WORDS)?.length ?? 0) > 40
  ).length;

test("no new instructions to a model or an agent are written in code: they live in prompts/", () => {
  for (const file of repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".ts"])) {
    if (file.endsWith(".test.ts")) {
      continue;
    }
    const n = proseIn(readFileSync(join(LIFE_CODE_DIR, file), "utf8"));
    expect([file, n]).toEqual([file, STILL_IN_CODE[file] ?? 0]);
  }
});
