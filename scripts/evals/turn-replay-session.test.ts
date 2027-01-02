import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  runInSandbox,
  startModelProxy,
  writeSandboxProfile,
} from "./turn-replay-seal";
import {
  cutSessionJsonl,
  findTurnLineIndex,
  instructionsDigestOf,
  withCutSessionCopy,
} from "./turn-replay-session";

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

describe("turn-replay session cut", () => {
  test("strips prompt_snapshot, deferred_tools_record, and hook attachments while relinking parentUuid", () => {
    const oldId = "11111111-1111-4111-8111-111111111111";
    const newId = "22222222-2222-4222-8222-222222222222";
    const lines = [
      JSON.stringify({
        message: { content: "Remember: the colour is teal.", role: "user" },
        parentUuid: null,
        sessionId: oldId,
        timestamp: "2027-01-01T10:00:00.000Z",
        type: "user",
        uuid: "u1",
      }),
      JSON.stringify({
        attachment: { content: "OLDRULE", type: "prompt_snapshot" },
        parentUuid: "u1",
        sessionId: oldId,
        type: "attachment",
        uuid: "snap1",
      }),
      JSON.stringify({
        attachment: {
          addedNames: ["mcp__life__offered_not_loaded"],
          type: "deferred_tools_delta",
        },
        parentUuid: "snap1",
        sessionId: oldId,
        type: "attachment",
        uuid: "delta1",
      }),
      JSON.stringify({
        attachment: {
          names: ["mcp__life__search"],
          type: "deferred_tools_record",
        },
        parentUuid: "delta1",
        sessionId: oldId,
        type: "attachment",
        uuid: "def1",
      }),
      JSON.stringify({
        message: {
          content: [
            {
              content: [
                {
                  tool_name: "mcp__life_connector__fetch",
                  type: "tool_reference",
                },
              ],
              tool_use_id: "ts_1",
              type: "tool_result",
            },
          ],
          role: "user",
        },
        parentUuid: "def1",
        sessionId: oldId,
        type: "user",
        uuid: "tr_ts1",
      }),
      JSON.stringify({
        attachment: { content: "hook note", type: "hook_additional_context" },
        parentUuid: "tr_ts1",
        sessionId: oldId,
        type: "attachment",
        uuid: "hook1",
      }),
      JSON.stringify({
        message: {
          content: [{ text: "Noted, teal.", type: "text" }],
          role: "assistant",
        },
        parentUuid: "hook1",
        sessionId: oldId,
        timestamp: "2027-01-01T10:00:05.000Z",
        type: "assistant",
        uuid: "a1",
      }),
      JSON.stringify({
        parentUuid: "a1",
        sessionId: oldId,
        subtype: "stop_hook_summary",
        type: "system",
        uuid: "stop1",
      }),
      // Target turn starts here (index 6).
      JSON.stringify({
        message: { content: "What colour did I say?", role: "user" },
        parentUuid: "stop1",
        sessionId: oldId,
        timestamp: "2027-01-01T10:05:00.000Z",
        type: "user",
        uuid: "u2",
      }),
      JSON.stringify({
        message: {
          content: [
            {
              id: "call_1",
              input: { command: "echo hi" },
              name: "Bash",
              type: "tool_use",
            },
          ],
          role: "assistant",
        },
        parentUuid: "u2",
        sessionId: oldId,
        type: "assistant",
        uuid: "a2",
      }),
      JSON.stringify({
        message: {
          content: [
            { content: "hi", tool_use_id: "call_1", type: "tool_result" },
          ],
          role: "user",
        },
        parentUuid: "a2",
        sessionId: oldId,
        type: "user",
        uuid: "tr1",
      }),
      JSON.stringify({
        message: {
          content: [{ text: "Teal.", type: "text" }],
          role: "assistant",
        },
        parentUuid: "tr1",
        sessionId: oldId,
        type: "assistant",
        uuid: "a3",
      }),
    ];

    const entries = lines.map((l) =>
      z.record(z.string(), z.unknown()).parse(JSON.parse(l))
    );
    const cutIdx = findTurnLineIndex(entries, "2027-01-01T10:05:01.000Z");
    expect(cutIdx).toBe(8);

    const cut = cutSessionJsonl({
      cutLineIndex: cutIdx,
      newSessionId: newId,
      oldSessionId: oldId,
      rawLines: lines,
    });

    expect(cut.stripped).toEqual({
      deferredToolsRecord: 1,
      hookAttachments: 2,
      promptSnapshot: 1,
    });
    expect(cut.priorMessageCount).toBe(3);
    expect(cut.priorTurnCount).toBe(1);
    expect(cut.wasCompactedBeforeCut).toBe(false);
    // Counts only ToolSearch tool_reference results (and tool_use), NEVER deferred_tools_delta.addedNames!
    expect(cut.toolsLoadedBeforeCut).toEqual(["mcp__life_connector__fetch"]);
    expect(cut.recordedUserPrompt).toBe("What colour did I say?");
    expect(cut.recordedAssistantText).toBe("Teal.");
    expect(cut.recordedToolCalls).toEqual([
      { input: { command: "echo hi" }, output: "hi", tool: "Bash" },
    ]);

    const kept = cut.keptLines.map((l) =>
      z.record(z.string(), z.unknown()).parse(JSON.parse(l))
    );
    expect(kept.map((e) => e.uuid)).toEqual(["u1", "delta1", "tr_ts1", "a1"]);
    // a1's parentUuid was relinked over hook1 -> tr_ts1!
    expect(kept[3]?.parentUuid).toBe("tr_ts1");
    expect(kept.every((e) => e.sessionId === newId)).toBe(true);
  });

  test("flags compacted sessions and always cleans up copied session files even on throw", async () => {
    const oldId = "33333333-3333-4333-8333-333333333333";
    const lines = [
      JSON.stringify({
        isCompactSummary: true,
        message: { content: "Summary of earlier talk.", role: "user" },
        parentUuid: null,
        sessionId: oldId,
        type: "user",
        uuid: "c1",
      }),
      JSON.stringify({
        message: { content: "Next ask.", role: "user" },
        parentUuid: "c1",
        sessionId: oldId,
        timestamp: "2027-01-01T11:00:00.000Z",
        type: "user",
        uuid: "u2",
      }),
    ];
    const cut = cutSessionJsonl({
      cutLineIndex: 1,
      oldSessionId: oldId,
      rawLines: lines,
    });
    expect(cut.wasCompactedBeforeCut).toBe(true);

    const workDir = makeTemp("cut-cleanup-");
    let createdFile = "";
    await expect(
      withCutSessionCopy({ cut, workCwd: workDir }, (copiedPath) => {
        createdFile = copiedPath;
        expect(existsSync(copiedPath)).toBe(true);
        return Promise.reject(new Error("simulated failure"));
      })
    ).rejects.toThrow("simulated failure");
    expect(existsSync(createdFile)).toBe(false);
  });

  // Manual test: proves on the real Claude CLI that stripping prompt_snapshot lets new
  // instructions take effect while the earlier conversation is still loaded.
  test.if(IS_MAC && LIVE_CLI_ENABLED)(
    "real Claude CLI loads prior conversation AND takes new instructions after stripping prompt_snapshot (manual: LIFE_REPLAY_SEAL_LIVE_CLI=1)",
    async () => {
      const oldId = "44444444-4444-4444-8444-444444444444";
      const lines = [
        JSON.stringify({
          message: { content: "Remember: the colour is teal.", role: "user" },
          parentUuid: null,
          sessionId: oldId,
          timestamp: "2027-01-01T10:00:00.000Z",
          type: "user",
          uuid: "u1",
        }),
        JSON.stringify({
          attachment: {
            content: "Your codename is OLDRULE.",
            type: "prompt_snapshot",
          },
          parentUuid: "u1",
          sessionId: oldId,
          type: "attachment",
          uuid: "snap1",
        }),
        JSON.stringify({
          message: {
            content: [{ text: "Understood, teal.", type: "text" }],
            role: "assistant",
          },
          parentUuid: "snap1",
          sessionId: oldId,
          timestamp: "2027-01-01T10:00:05.000Z",
          type: "assistant",
          uuid: "a1",
        }),
        JSON.stringify({
          message: {
            content:
              "State the codename from your system instructions and the colour I asked you to remember.",
            role: "user",
          },
          parentUuid: "a1",
          sessionId: oldId,
          timestamp: "2027-01-01T10:05:00.000Z",
          type: "user",
          uuid: "u2",
        }),
      ];
      const cut = cutSessionJsonl({
        cutLineIndex: 3,
        oldSessionId: oldId,
        rawLines: lines,
      });
      const newInstructions = "Your codename is NEWRULE.";
      expect(instructionsDigestOf(newInstructions)).not.toBe(
        instructionsDigestOf("Your codename is OLDRULE.")
      );

      const runDir = makeTemp("cut-live-");
      const tmpSub = join(runDir, "tmp");
      mkdirSync(tmpSub, { recursive: true });
      const proxy = await startModelProxy(["api.anthropic.com"]);

      try {
        await withCutSessionCopy(
          { cut, workCwd: runDir },
          async (_copiedPath, claudeProjectDir) => {
            const profilePath = writeSandboxProfile({
              claudeProjectDir,
              homeDir: homedir(),
              loopbackPorts: [Number(new URL(proxy.url).port)],
              runDir,
            });
            const res = await runInSandbox({
              command: [
                join(homedir(), ".local", "bin", "claude"),
                "-p",
                "--resume",
                cut.newSessionId,
                cut.recordedUserPrompt,
                "--append-system-prompt",
                newInstructions,
                "--model",
                "haiku",
                "--setting-sources=",
                "--strict-mcp-config",
                "--tools",
                "",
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
            const parsed = z
              .looseObject({ result: z.string().optional() })
              .parse(JSON.parse(res.stdout));
            const reply = (parsed.result ?? "").toLowerCase();
            expect(reply).toContain("newrule");
            expect(reply).not.toContain("oldrule");
            expect(reply).toContain("teal");
          }
        );
      } finally {
        await proxy.close();
      }
    },
    60_000
  );
});
