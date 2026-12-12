import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostReadsOf } from "./connector-reads";
import { cwdOf, guardEnv, loginEnvLess } from "./host-sessions";
import { agentToolConnectionOf } from "./session-tool-credentials";

// Shared host-session helpers: login env filtering, the send guard's env, a session file's folder, and where the
// connector's reads are served for a session. Each runtime's own: `claude/claude-sessions.test.ts`, `codex/codex-sessions.test.ts`.

const shellWas = process.env.SHELL;
let fakeDir = "";
beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "life-host-sessions-"));
  const shell = join(fakeDir, "shell.sh");
  writeFileSync(
    shell,
    `#!/bin/sh\nANTHROPIC_API_KEY=sk-test APIFY_TOKEN=apify-test LIFE_TEST_LOGIN=kept exec sh -c "$2"\n`
  );
  chmodSync(shell, 0o755);
  process.env.SHELL = shell;
});
afterAll(() => {
  process.env.SHELL = shellWas;
  if (fakeDir) {
    rmSync(fakeDir, { force: true, recursive: true });
  }
});

const a = {
  agentToolConnection: agentToolConnectionOf("agt_0123456789ab"),
  effort: null,
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: null,
  title: "Test",
};

test("loginEnvLess strips engine keys and GATED_KEYS while keeping ordinary shell vars", async () => {
  const env = await loginEnvLess(["ANTHROPIC_API_KEY"]);
  expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(env.APIFY_TOKEN).toBeUndefined();
  expect(env.LIFE_TEST_LOGIN).toBe("kept");
});

test("guardEnv points LIFE_SEND_GUARD at an existing script and includes facts", () => {
  const env = guardEnv();
  expect(existsSync(env.LIFE_SEND_GUARD)).toBe(true);
  expect(env.LIFE_BUN).toBe(process.execPath);
  expect(JSON.parse(env.LIFE_SEND_FACTS)).toHaveProperty("ownAddresses");
});

test("on Claude and Codex the main session and a frozen copy's agents read the connector alongside their registered agent tools, by its key; his other agents and a demo's none", () => {
  const agentToolConnection = { key: "k", url: "http://127.0.0.1:1/mcp/agt_1" };
  const reads = { key: "k", url: "http://127.0.0.1:1/reads/agt_1" };
  const own = { ...a, agentToolConnection };
  expect(hostReadsOf({ ...own, isMainSession: true }, true)).toEqual(reads);
  expect(hostReadsOf(own, true)).toBeUndefined();
  expect(hostReadsOf(own, false)).toBeUndefined();
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    expect(hostReadsOf(own, false)).toEqual(reads);
  } finally {
    delete process.env.LIFE_NOW;
  }
});

test("cwdOf reads a session file's own folder: Claude's top-level cwd, Codex's session_meta, never one quoted in text", () => {
  const quoted = JSON.stringify({
    message: { content: 'see "cwd":"/tmp/elsewhere"' },
    type: "user",
  });
  expect(
    cwdOf([
      JSON.stringify({ type: "summary" }),
      quoted,
      JSON.stringify({ cwd: '/repo/wt "a"', type: "user" }),
    ])
  ).toBe('/repo/wt "a"');
  expect(
    cwdOf([
      JSON.stringify({
        payload: { cwd: "/repo/main", id: "s1" },
        type: "session_meta",
      }),
    ])
  ).toBe("/repo/main");
  expect(cwdOf([quoted])).toBeUndefined();
});
