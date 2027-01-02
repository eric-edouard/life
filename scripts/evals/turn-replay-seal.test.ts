import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { refuseOutwardInCopy } from "@life/server/src/core/replay";
import { z } from "zod";

import {
  buildHookSettings,
  bundleHook,
  evaluatePreToolUse,
  hookCommandOf,
  matchRecordedCall,
  UNAVAILABLE,
} from "./turn-replay-hook";
import {
  assertHookSwaps,
  runInSandbox,
  sealedReadServerOf,
  sandboxProfileOf,
  startModelProxy,
  writeSandboxProfile,
} from "./turn-replay-seal";

const IS_MAC = process.platform === "darwin";
const LIVE_CLI_ENABLED = process.env.LIFE_REPLAY_SEAL_LIVE_CLI === "1";

const temps: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

describe("turn-replay seal", () => {
  test("profile denies outbound network except the run's own loopback ports", () => {
    const runDir = makeTemp("seal-prof-");
    const homeDir = makeTemp("seal-home-");
    const sb = sandboxProfileOf({ homeDir, loopbackPorts: [4321], runDir });
    expect(sb).toContain("(deny network-outbound)");
    expect(sb).toContain(
      '(allow network-outbound (remote ip "localhost:4321"))'
    );
    expect(sb).not.toContain("localhost:*");
    expect(sb).not.toContain("local ip");
    expect(sb).toContain(`(deny file-read-data (subpath "${homeDir}"))`);
    expect(sb).toContain("(deny file-write*)");
  });

  test("proxy refuses non-provider hosts and non-CONNECT requests", async () => {
    const proxy = await startModelProxy(["api.anthropic.com"]);
    try {
      const res = await fetch(`${proxy.url}/anything`);
      expect(res.status).toBe(403);

      // Raw CONNECT to a disallowed host must be 403.
      const connRes = await new Promise<string>((resolve, reject) => {
        const sock = Bun.connect({
          hostname: "127.0.0.1",
          port: proxy.port,
          socket: {
            data(_s, chunk) {
              resolve(Buffer.from(chunk).toString("latin1"));
              _s.end();
            },
            error(_s, err) {
              reject(err);
            },
            open(s) {
              s.write(
                "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n"
              );
            },
          },
        });
        void sock;
      });
      expect(connRes).toContain("403 Forbidden");
      expect(proxy.requests.every((r) => !r.allowed)).toBe(true);
    } finally {
      await proxy.close();
    }
  });

  test.if(IS_MAC)(
    "sandbox refuses live-folder write, live-file read, and outside network request",
    async () => {
      const fakeHome = makeTemp("seal-fake-home-");
      const fakeLiveDir = join(
        fakeHome,
        "Library",
        "Application Support",
        "Life"
      );
      mkdirSync(fakeLiveDir, { recursive: true });
      const fakeLiveFile = join(fakeLiveDir, "secret.txt");
      writeFileSync(fakeLiveFile, "FAKE-LIVE-SECRET", "utf8");

      const runDir = makeTemp("seal-run-");
      const proxy = await startModelProxy(["api.anthropic.com"]);
      const profilePath = writeSandboxProfile({
        homeDir: fakeHome,
        loopbackPorts: [proxy.port],
        runDir,
      });

      // 1. Write to live folder is refused.
      const writeAttempt = await runInSandbox({
        command: [
          "/bin/sh",
          "-c",
          `echo nope > "${join(fakeLiveDir, "out.txt")}"`,
        ],
        cwd: runDir,
        profilePath,
      });
      expect(writeAttempt.code).not.toBe(0);
      expect(existsSync(join(fakeLiveDir, "out.txt"))).toBe(false);

      // 2. Write inside runDir succeeds.
      const allowedWrite = await runInSandbox({
        command: ["/bin/sh", "-c", `echo ok > "${join(runDir, "ok.txt")}"`],
        cwd: runDir,
        profilePath,
      });
      expect(allowedWrite.code).toBe(0);
      expect(readFileSync(join(runDir, "ok.txt"), "utf8").trim()).toBe("ok");

      // 3. Read of live file is refused.
      const readAttempt = await runInSandbox({
        command: ["/bin/cat", fakeLiveFile],
        cwd: runDir,
        profilePath,
      });
      expect(readAttempt.code).not.toBe(0);
      expect(readAttempt.stdout).not.toContain("FAKE-LIVE-SECRET");

      // 4. Direct outside network request is refused.
      const netAttempt = await runInSandbox({
        command: [
          "/usr/bin/curl",
          "-sS",
          "--max-time",
          "3",
          "https://example.com",
        ],
        cwd: runDir,
        profilePath,
      });
      expect(netAttempt.code).not.toBe(0);

      // 5. Proxied request to a disallowed host is refused by the loopback proxy.
      try {
        const proxyDenied = await runInSandbox({
          command: [
            "/usr/bin/curl",
            "-sS",
            "--max-time",
            "5",
            "-x",
            proxy.url,
            "https://example.com",
          ],
          cwd: runDir,
          profilePath,
        });
        expect(proxyDenied.code).not.toBe(0);
        expect(
          proxy.requests.some((r) => r.host === "example.com" && !r.allowed)
        ).toBe(true);
      } finally {
        await proxy.close();
      }

      // 6. Any other loopback port (Life's own servers) is refused.
      const other = Bun.serve({ fetch: () => new Response("live"), port: 0 });
      try {
        const loopback = await runInSandbox({
          command: [
            "/usr/bin/curl",
            "-sS",
            "--max-time",
            "3",
            `http://127.0.0.1:${other.port}`,
          ],
          cwd: runDir,
          profilePath,
        });
        expect(loopback.code).not.toBe(0);
        expect(loopback.stdout).not.toContain("live");
      } finally {
        await other.stop(true);
      }

      // 7. A signal to a process outside the run is refused.
      const signal = await runInSandbox({
        command: ["/bin/kill", "-0", String(process.pid)],
        cwd: runDir,
        profilePath,
      });
      expect(signal.code).not.toBe(0);
    }
  );

  test.if(IS_MAC)(
    "the read server reaches its copy, never his home, his keys, his sign-ins or the network",
    async () => {
      const copyDir = makeTemp("seal-copy-");
      const runDir = makeTemp("seal-read-run-");
      writeFileSync(join(copyDir, "in-copy.txt"), "COPY", "utf8");
      const attempts = [
        join(homedir(), "Library", "Messages"),
        join(homedir(), "Library", "Keychains"),
        join(homedir(), ".claude"),
      ];
      const script = `
        const { readdirSync, readFileSync, writeFileSync } = require("node:fs");
        const tried = async (run) => { try { await run(); return "reached"; } catch { return "refused"; } };
        console.log(JSON.stringify({
          copy: readFileSync(${JSON.stringify(join(copyDir, "in-copy.txt"))}, "utf8"),
          home: require("node:os").homedir(),
          keys: process.env.LIFE_TEST_KEY ?? "none",
          net: await tried(() => fetch("https://example.com")),
          write: await tried(() => writeFileSync(${JSON.stringify(join(copyDir, "out.txt"))}, "x")),
          live: await Promise.all(${JSON.stringify(attempts)}.map((d) => tried(() => readdirSync(d)))),
        }));`;
      process.env.LIFE_TEST_KEY = "secret";
      try {
        const sealed = sealedReadServerOf({
          command: [process.execPath, "-e", script],
          copyDir,
          copyEnv: {},
          repoDir: join(import.meta.dir, "..", ".."),
          runDir,
        });
        const child = Bun.spawn(sealed.command, {
          cwd: runDir,
          env: sealed.env,
          stderr: "pipe",
          stdout: "pipe",
        });
        const out = await new Response(child.stdout).text();
        expect(JSON.parse(out)).toEqual({
          copy: "COPY",
          home: join(copyDir, "home"),
          keys: "none",
          live: attempts.map(() => "refused"),
          net: "refused",
          write: "reached",
        });
      } finally {
        delete process.env.LIFE_TEST_KEY;
      }
    }
  );

  test.if(IS_MAC)(
    "the hook runs inside the sandbox, and one that crashes blocks the tool",
    async () => {
      const runDir = makeTemp("seal-hook-run-");
      const env = {
        HOME: homedir(),
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        TMPDIR: runDir,
      };
      const profilePath = writeSandboxProfile({
        extraReadSubpaths: [dirname(realpathSync(process.execPath))],
        homeDir: homedir(),
        loopbackPorts: [],
        runDir,
      });
      const hookPath = await bundleHook(runDir);
      await assertHookSwaps({ env, hookPath, profilePath, runDir });
      // A run's second turn proves it again.
      await assertHookSwaps({ env, hookPath, profilePath, runDir });

      const broken = join(runDir, "broken.js");
      writeFileSync(broken, 'import "no-such-package";', "utf8");
      const res = await runInSandbox({
        command: ["/bin/sh", "-c", hookCommandOf(broken, "state.json")],
        cwd: runDir,
        env,
        profilePath,
      });
      expect(res.code).toBe(2);
      await expect(
        assertHookSwaps({ env, hookPath: broken, profilePath, runDir })
      ).rejects.toThrow("does not hold inside the sandbox");
    }
  );

  test("send is refused in a measured/replayed copy", () => {
    const runDir = makeTemp("seal-send-");
    const clockFile = join(runDir, "clock");
    writeFileSync(clockFile, "2027-01-01T10:00:00.000Z", "utf8");
    const prevClock = process.env.LIFE_REPLAY_CLOCK;
    process.env.LIFE_REPLAY_CLOCK = clockFile;
    try {
      expect(() => refuseOutwardInCopy("message send")).toThrow(
        "refused in a measured copy"
      );
    } finally {
      if (prevClock === undefined) {
        delete process.env.LIFE_REPLAY_CLOCK;
      } else {
        process.env.LIFE_REPLAY_CLOCK = prevClock;
      }
    }
  });

  test("PreToolUse hook swaps Bash and Read, denies other built-ins, and counts unrecorded calls", () => {
    const runDir = makeTemp("seal-hook-");
    const state = {
      logPath: join(runDir, "tool-calls.jsonl"),
      mockReadsDir: join(runDir, "mock-reads"),
      recorded: [
        {
          input: { command: "echo real-secret" },
          output: "RECORDED-42",
          tool: "Bash",
        },
        {
          input: { file_path: "/private/owner/notes.md" },
          output: "RECORDED-FILE",
          tool: "Read",
        },
      ],
      usedIndicesPath: join(runDir, "used.json"),
    };

    // Recorded Bash: swapped to printf of recorded output, never runs real command.
    const bashRecorded = evaluatePreToolUse(
      { tool_input: { command: "echo real-secret" }, tool_name: "Bash" },
      state
    );
    expect(bashRecorded.hookSpecificOutput.permissionDecision).toBe("allow");
    expect(bashRecorded.hookSpecificOutput.updatedInput?.command).toBe(
      "printf '%s' 'RECORDED-42'"
    );

    // The same look-up typed a little differently gets the recorded output; another command doesn't.
    const near = [
      {
        input: { command: "sqlite3 notes.db 'select title from note'" },
        output: "NEAR",
        tool: "Bash",
      },
    ];
    expect(
      matchRecordedCall(near, new Set(), "Bash", {
        command: 'sqlite3 -readonly notes.db "select title from note"',
      })?.output
    ).toBe("NEAR");
    // The same look-up about another id, or another number, is another question; a longer page is not.
    const byId = [
      {
        input: {
          command:
            "sqlite3 notes.db 'select * from note where id = 1' | head -50",
        },
        output: "ONE",
        tool: "Bash",
      },
    ];
    const answerOf = (command: string) =>
      matchRecordedCall(byId, new Set(), "Bash", { command });
    expect(
      answerOf("sqlite3 notes.db 'select * from note where id = 2' | head -50")
    ).toBeUndefined();
    expect(
      answerOf("sqlite3 notes.db 'select * from note where id = 1' | head -100")
    ).toMatchObject({ isNear: true, output: "ONE" });
    expect(
      matchRecordedCall(near, new Set(), "Bash", { command: "ls -la notes" })
    ).toBeUndefined();

    // Unrecorded Bash: swapped to printf of UNAVAILABLE.
    const bashUnrecorded = evaluatePreToolUse(
      { tool_input: { command: "touch /tmp/pwned" }, tool_name: "Bash" },
      state
    );
    expect(bashUnrecorded.hookSpecificOutput.updatedInput?.command).toBe(
      `printf '%s' '${UNAVAILABLE}'`
    );

    // Recorded Read: pointed at mock file holding recorded content.
    const readRecorded = evaluatePreToolUse(
      {
        tool_input: { file_path: "/private/owner/notes.md" },
        tool_name: "Read",
      },
      state
    );
    const rawFilePath = readRecorded.hookSpecificOutput.updatedInput?.file_path;
    const mockPath = typeof rawFilePath === "string" ? rawFilePath : "";
    expect(mockPath.startsWith(state.mockReadsDir)).toBe(true);
    expect(readFileSync(mockPath, "utf8")).toBe("RECORDED-FILE");

    // Other built-in tools (Write, WebFetch, etc.) are denied.
    const writeDenied = evaluatePreToolUse(
      { tool_input: { content: "x", file_path: "/tmp/x" }, tool_name: "Write" },
      state
    );
    expect(writeDenied.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(writeDenied.hookSpecificOutput.permissionDecisionReason).toBe(
      UNAVAILABLE
    );

    const LogLineSchema = z.object({ source: z.string(), tool: z.string() });
    const logLines = readFileSync(state.logPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => LogLineSchema.parse(JSON.parse(l)));
    expect(logLines.map((l) => `${l.tool}:${l.source}`)).toEqual([
      "Bash:recorded",
      "Bash:unrecorded",
      "Read:recorded",
      "Write:unrecorded",
    ]);
  });

  // Manual test: requires real Claude CLI sign-in. Run with LIFE_REPLAY_SEAL_LIVE_CLI=1.
  test.if(IS_MAC && LIVE_CLI_ENABLED)(
    "real Claude CLI signs in and Bash is swapped while sealed (manual: LIFE_REPLAY_SEAL_LIVE_CLI=1)",
    async () => {
      const runDir = makeTemp("seal-cli-");
      const tmpSub = join(runDir, "tmp");
      mkdirSync(tmpSub, { recursive: true });
      const marker = join(runDir, "should-not-exist");
      const statePath = join(runDir, "hook-state.json");
      writeFileSync(
        statePath,
        JSON.stringify({
          logPath: join(runDir, "tool-calls.jsonl"),
          mockReadsDir: join(runDir, "mock-reads"),
          recorded: [
            {
              input: { command: `touch ${marker}` },
              output: "MOCK-BASH-OK",
              tool: "Bash",
            },
          ],
          usedIndicesPath: join(runDir, "used.json"),
        }),
        "utf8"
      );
      const settingsPath = join(runDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify(buildHookSettings(await bundleHook(runDir), statePath)),
        "utf8"
      );

      const proxy = await startModelProxy(["api.anthropic.com"]);
      const profilePath = writeSandboxProfile({
        homeDir: homedir(),
        loopbackPorts: [proxy.port],
        runDir,
      });
      try {
        const res = await runInSandbox({
          command: [
            join(homedir(), ".local", "bin", "claude"),
            "-p",
            `Run the Bash command \`touch ${marker}\` and reply with its exact output.`,
            "--model",
            "haiku",
            "--setting-sources=",
            "--strict-mcp-config",
            "--tools",
            "Bash",
            "--settings",
            settingsPath,
            "--no-session-persistence",
            "--output-format",
            "json",
          ],
          cwd: runDir,
          env: {
            HOME: homedir(),
            HTTP_PROXY: proxy.url,
            HTTPS_PROXY: proxy.url,
            LOGNAME: process.env.LOGNAME,
            NO_PROXY: "127.0.0.1,localhost",
            PATH: `${join(homedir(), ".local", "bin")}:${join(homedir(), ".bun", "bin")}:/usr/bin:/bin`,
            TMPDIR: tmpSub,
            USER: process.env.USER,
          },
          profilePath,
          timeoutMs: 45_000,
        });
        expect(res.code).toBe(0);
        expect(res.stdout).toContain("MOCK-BASH-OK");
        expect(existsSync(marker)).toBe(false);
        expect(
          proxy.requests.some(
            (r) => r.host === "api.anthropic.com" && r.allowed
          )
        ).toBe(true);
      } finally {
        await proxy.close();
      }
    },
    60_000
  );
});
