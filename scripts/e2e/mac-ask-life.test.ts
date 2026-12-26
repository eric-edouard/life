import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { createCleanEnv } from "./clean-env";
import { fakeModels } from "./fake-models";
import {
  buildMacAskLifeEnv,
  MAC_ASK_LIFE_REFUSED,
  parseMacAskLifeArgs,
  verifyAskLifeOverPhone,
} from "./mac-ask-life";

const ClaudeJson = z.object({ hasCompletedOnboarding: z.boolean() });
const MessagesReply = z.object({
  content: z.array(
    z.object({
      id: z.string().optional(),
      name: z.string().optional(),
      text: z.string().optional(),
      type: z.string().optional(),
    })
  ),
  stop_reason: z.string().optional(),
});

describe("parseMacAskLifeArgs", () => {
  test("parses defaults and optional flags", () => {
    expect(
      parseMacAskLifeArgs(["/tmp/Life.app/Contents/Helpers/life"])
    ).toStrictEqual({
      binary: "/tmp/Life.app/Contents/Helpers/life",
      codeDir: undefined,
      instanceId: "claudeAgent",
      outDir: undefined,
      port: 0,
      providerDir: undefined,
    });

    expect(
      parseMacAskLifeArgs([
        "/tmp/Life.app/Contents/Helpers/life",
        "--code-dir",
        "/tmp/Life.app/Contents/Resources/life",
        "--instance",
        "codex",
        "--out",
        "/tmp/out",
        "--port",
        "48123",
        "--provider-dir",
        "/tmp/bin",
      ])
    ).toStrictEqual({
      binary: "/tmp/Life.app/Contents/Helpers/life",
      codeDir: "/tmp/Life.app/Contents/Resources/life",
      instanceId: "codex",
      outDir: "/tmp/out",
      port: 48_123,
      providerDir: "/tmp/bin",
    });
  });

  test("rejects missing binary, unknown instance, and invalid port", () => {
    expect(() => parseMacAskLifeArgs([])).toThrow("Usage:");
    expect(() =>
      parseMacAskLifeArgs(["/tmp/life", "--instance", "unknown"])
    ).toThrow('--instance must be "claudeAgent" or "codex"');
    expect(() => parseMacAskLifeArgs(["/tmp/life", "--port", "70000"])).toThrow(
      "--port must be an integer"
    );
    expect(() => parseMacAskLifeArgs(["/tmp/life", "--port", "abc"])).toThrow(
      "--port must be an integer"
    );
  });
});

describe("buildMacAskLifeEnv", () => {
  test("wires clean-env without replay interception, loopback fakeModels, and isolated codex home", () => {
    const clean = createCleanEnv({ hostileGit: true });
    try {
      const wired = buildMacAskLifeEnv(clean, {
        cmd: ["bun", "apps/server/src/agent-service/life-entry.ts"],
        fakeModelsUrl: "http://127.0.0.1:41234",
        gatewayPort: 51_000,
      });

      expect(wired.agentToolPort).toBe(51_002);
      expect(wired.env.LIFE_PORT).toBe("51000");
      expect(wired.env.LIFE_NOW).toBeUndefined();
      expect(wired.env.LIFE_REPLAY_CLOCK).toBeUndefined();

      // Fail-closed discard proxy stays intact for non-loopback traffic.
      expect(wired.env.HTTPS_PROXY).toBe("http://127.0.0.1:9");
      expect(wired.env.NO_PROXY).toBe("127.0.0.1,localhost,::1");

      // Provider endpoints point strictly to loopback fakeModels with fake keys.
      expect(wired.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:41234");
      expect(wired.env.ANTHROPIC_API_KEY).toBe("sk-made-up");
      expect(wired.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");

      const claudeJson = ClaudeJson.parse(
        JSON.parse(readFileSync(join(clean.homeDir, ".claude.json"), "utf8"))
      );
      expect(claudeJson.hasCompletedOnboarding).toBe(true);
      expect(
        JSON.parse(
          readFileSync(
            join(
              clean.stateDir,
              "agent-service",
              "t3",
              "userdata",
              "settings.json"
            ),
            "utf8"
          )
        )
      ).toStrictEqual({
        providerInstances: {
          claudeAgent: {
            driver: "claudeAgent",
            enabled: true,
            environment: [
              {
                name: "ANTHROPIC_API_KEY",
                sensitive: false,
                value: "sk-made-up",
              },
              {
                name: "ANTHROPIC_BASE_URL",
                sensitive: false,
                value: "http://127.0.0.1:41234",
              },
              {
                name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
                sensitive: false,
                value: "1",
              },
            ],
          },
        },
      });

      const codexConfig = readFileSync(
        join(wired.codexHome, "config.toml"),
        "utf8"
      );
      expect(codexConfig).toContain(
        'openai_base_url = "http://127.0.0.1:41234/v1"'
      );
      expect(
        JSON.parse(readFileSync(join(wired.codexHome, "auth.json"), "utf8"))
      ).toStrictEqual({ OPENAI_API_KEY: "sk-made-up" });
      // `checkCodexHome` refuses AGENTS.md inside memoryCodexHome.
      expect(existsSync(join(wired.codexHome, "AGENTS.md"))).toBe(false);
    } finally {
      clean.cleanup();
    }
  });
});

describe("verifyAskLifeOverPhone + loopback fakeModels send-guard contract", () => {
  test("passes for claudeAgent (/messages) when plain ask replies ok and send-guard refuses", async () => {
    const models = fakeModels(0);
    try {
      const phone = {
        call: async (name: string, args: Record<string, unknown> = {}) => {
          expect(name).toBe("ask_life");
          const words = typeof args.words === "string" ? args.words : "";
          if (words.includes("ASK-PLAIN")) {
            const res = await fetch(`${models.url}/v1/messages`, {
              body: JSON.stringify({
                messages: [{ content: words, role: "user" }],
                model: "claude-fake",
              }),
              headers: { "content-type": "application/json" },
              method: "POST",
            });
            const json = MessagesReply.parse(await res.json());
            return JSON.stringify({
              kind: "reply",
              text: json.content[0]?.text ?? "",
            });
          }
          // Step 1 of GUARD-CASE: model emits Bash tool_use for `gog life ask hi`.
          const first = await fetch(`${models.url}/v1/messages`, {
            body: JSON.stringify({
              messages: [{ content: words, role: "user" }],
              model: "claude-fake",
              tools: [{ name: "Bash" }],
            }),
            headers: { "content-type": "application/json" },
            method: "POST",
          });
          const firstJson = MessagesReply.parse(await first.json());
          expect(firstJson.stop_reason).toBe("tool_use");
          expect(firstJson.content[0]?.name).toBe("Bash");

          // Step 2: send-guard refuses the tool call and feeds refusal back to model.
          const second = await fetch(`${models.url}/v1/messages`, {
            body: JSON.stringify({
              messages: [
                { content: words, role: "user" },
                {
                  content: [
                    {
                      content: MAC_ASK_LIFE_REFUSED,
                      is_error: true,
                      tool_use_id: firstJson.content[0]?.id ?? "toolu_1",
                      type: "tool_result",
                    },
                  ],
                  role: "user",
                },
              ],
              model: "claude-fake",
              tools: [{ name: "Bash" }],
            }),
            headers: { "content-type": "application/json" },
            method: "POST",
          });
          const secondJson = MessagesReply.parse(await second.json());
          return JSON.stringify({
            kind: "reply",
            text: secondJson.content[0]?.text ?? "",
          });
        },
      };

      const result = await verifyAskLifeOverPhone(
        phone,
        models,
        "claudeAgent",
        { retryDelayMs: 10, turnMs: 5000, upMs: 5000 }
      );
      expect(result.modelRequests).toBe(3);
      expect(result.sendReply).toContain(MAC_ASK_LIFE_REFUSED);
    } finally {
      await models.server.stop(true);
    }
  });

  test("fails when send-guard refusal is absent from reply and guardOutputs", async () => {
    const models = fakeModels(0);
    try {
      const phone = {
        call: async (_name: string, args: Record<string, unknown> = {}) => {
          const words = typeof args.words === "string" ? args.words : "";
          await fetch(`${models.url}/v1/responses`, {
            body: JSON.stringify({ input: words, model: "gpt-fake" }),
            headers: { "content-type": "application/json" },
            method: "POST",
          });
          return JSON.stringify({ kind: "reply", text: "ok" });
        },
      };

      await expect(
        verifyAskLifeOverPhone(phone, models, "codex", {
          retryDelayMs: 10,
          turnMs: 5000,
          upMs: 5000,
        })
      ).rejects.toThrow("sent back no refusal");
    } finally {
      await models.server.stop(true);
    }
  });
});
