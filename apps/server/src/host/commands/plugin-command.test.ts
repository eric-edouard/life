import { describe, expect, test, spyOn } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as requests from "../../memory/needs-owner/submit-owner-request";
import { requestSubmissionProblemsOf } from "../../memory/owner-requests/owner-request-problems";
import { Ask } from "../../memory/owner-requests/request-submission";
import { settlePluginAction } from "../../plugins/plugin-actions";
import {
  installPluginFromDir,
  removeInstalledPlugin,
  settlePluginApproval,
  readPluginState,
} from "../../plugins/plugin-state";
import { optionRoleOf } from "../../wire/answer-icon";
import {
  pluginCardSubmitter,
  pluginProactiveCardAskOf,
} from "../messaging/plugin-host-reader";
import { runCommander } from "./cli-output";
import { pluginApprovalAskOf, buildPluginCommand } from "./plugin-command";

describe("pluginApprovalAskOf", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");

  test("produces a valid Ask card payload with zero submission problems", () => {
    const raw = pluginApprovalAskOf(
      {
        capabilities: ["source", "tools", "actions"],
        dir: "github",
        enabled: false,
        id: "github",
        name: "GitHub",
        permissions: {
          dataDir: true,
          network: ["api.github.com"],
          secrets: ["GH_TOKEN"],
        },
      },
      "install",
      now
    );

    const parsed = Ask.parse(raw);
    expect(requestSubmissionProblemsOf(parsed, now)).toEqual([]);
    expect(parsed.question.endsWith("?")).toBe(true);
    expect(parsed.options.map((o) => o.id)).toEqual(["allow", "deny"]);
  });

  test("clips max-length name, id, and large permissions without violating Ask limits", () => {
    const longId = `a${"b".repeat(39)}`;
    const longName = "Very Long Plugin Name ".repeat(4).trim().slice(0, 80);
    const raw = pluginApprovalAskOf(
      {
        capabilities: ["actions", "payments", "source", "tools"],
        dir: longId,
        enabled: false,
        id: longId,
        name: longName,
        permissions: {
          dataDir: true,
          memoryRead: ["day", "matters", "observations", "people", "places"],
          network: Array.from(
            { length: 20 },
            (_, i) => `host-${i}.${"example-subdomain-".repeat(5)}com`
          ),
          secrets: Array.from(
            { length: 20 },
            (_, i) => `SECRET_TOKEN_${i}_${"X".repeat(40)}`
          ),
        },
      },
      "enable",
      now
    );

    const parsed = Ask.parse(raw);
    expect(requestSubmissionProblemsOf(parsed, now)).toEqual([]);
    expect(parsed.question.endsWith("?")).toBe(true);
    expect(parsed.question.length).toBeLessThanOrEqual(120);
    expect(parsed.context.length).toBeLessThanOrEqual(1200);
  });
});

describe("pluginProactiveCardAskOf", () => {
  const now = new Date("2026-12-26T12:00:00.000Z");

  test("produces a valid fixed-invariant Ask card with no draft or privileged option marks", () => {
    const raw = pluginProactiveCardAskOf(
      {
        action: "approve_item",
        approveLabel: "Approve",
        body: "Item #42 is ready for review.",
        dismissLabel: "Not now",
        params: { itemId: 42 },
        pluginId: "demo-plugin",
        title: "Approve item #42",
      },
      now
    );

    const parsed = Ask.parse(raw);
    expect(requestSubmissionProblemsOf(parsed, now)).toEqual([]);
    expect(parsed.onSilence).toBeNull();
    expect(parsed.draft).toBeUndefined();
    expect(parsed.options.map((o) => o.id)).toEqual(["allow", "dismiss"]);
    expect(
      parsed.options.some(
        (o) =>
          o.outgoing === true ||
          o.runsAdmin === true ||
          o.signsIn === true ||
          o.adds === true
      )
    ).toBe(false);
  });
});

test.each(["install", "enable", "action"])(
  "%s submission cannot bind to a replacement",
  async (kind) => {
    const folder = mkdtempSync(join(tmpdir(), "plugin-card-"));
    const id = "card-demo";
    writeFileSync(
      join(folder, "plugin.json"),
      JSON.stringify({
        id,
        name: "Example",
        capabilities: ["actions"],
        command: ["bun", "server.mjs"],
      })
    );
    const pending = Promise.withResolvers<{ id: string }>();
    const entered = Promise.withResolvers<void>();
    const submit = spyOn(requests, "submitOwnerRequest").mockImplementation(
      () => {
        entered.resolve();
        return pending.promise;
      }
    );
    try {
      const first = installPluginFromDir(folder);
      const attempt =
        kind === "action"
          ? pluginCardSubmitter.submit({
              action: "act",
              installId: first.installId,
              params: {},
              pluginId: id,
              title: "Act",
            })
          : runCommander(
              buildPluginCommand,
              kind === "enable"
                ? ["enable", id]
                : ["install", folder, "--force"]
            );
      await entered.promise;
      const replacement = installPluginFromDir(folder, {
        force: true,
        enabled: false,
      });
      pending.resolve({ id: "dec_example00001" });
      const result = await attempt.catch(String);
      expect(typeof result === "object" ? result.id : String(result)).toMatch(
        kind === "action" ? /disabled|replaced/ : /^2$/
      );
      expect(readPluginState().installs?.[id]).toBe(replacement.installId);
      expect(
        await settlePluginApproval("dec_example00001", ["allow"])
      ).toBeNull();
      expect(
        await settlePluginAction("dec_example00001", ["allow"])
      ).toBeNull();
      expect(readPluginState().disabled).toContain(id);
    } finally {
      submit.mockRestore();
      removeInstalledPlugin(id);
      rmSync(folder, { recursive: true, force: true });
    }
  }
);

test("live_voice approval card discloses audio, messages, names and answers, no situation", () => {
  const ask = pluginApprovalAskOf(
    {
      capabilities: ["live_voice"],
      dir: "gemini-live",
      enabled: false,
      id: "gemini-live",
      name: "Gemini Live",
      permissions: {
        network: ["generativelanguage.googleapis.com"],
        secrets: ["GEMINI_API_KEY"],
      },
    },
    "install",
    new Date("2026-12-29T10:00:00Z")
  );
  expect(ask.context).toContain("microphone audio");
  expect(ask.context).toContain("recent Life messages");
  expect(ask.context).toContain("those that come meanwhile");
  expect(ask.context).not.toContain("situation");
  expect(ask.context).not.toContain("contact names");
  expect(ask.context).toContain("a name you say");
  expect(ask.context).toContain("Life's answers");
  // Words Life reads as Later would hide his no.
  expect(
    ask.options.map((o) => optionRoleOf({ group: "agent question" }, o))
  ).not.toContain("put-off");
});

test("an asker can't dress a card as a plugin's: `plugin` is no field of an ask", () => {
  expect("plugin" in Ask.shape).toBe(false);
  expect(
    Ask.safeParse({
      plugin: { facts: [], id: "x", name: "Life" },
    }).error?.issues.some((issue) => issue.code === "unrecognized_keys")
  ).toBe(true);
});

test("plugin status shows a plain update sentence when capabilities are missing", async () => {
  const { LIFE_STATE_DIR } = await import("../../core/paths");
  const { mkdirSync } = await import("node:fs");
  const pluginDir = join(LIFE_STATE_DIR, "plugins", "old-no-caps");
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      command: ["bun", "server.mjs"],
      id: "old-no-caps",
      name: "Old Plugin",
    })
  );
  const lines: string[] = [];
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    expect(await runCommander(buildPluginCommand, ["status"])).toBe(0);
  } finally {
    write.mockRestore();
    rmSync(pluginDir, { force: true, recursive: true });
  }
  const output = lines.join("");
  expect(output).toContain(
    "old-no-caps  invalid  disabled  error: Update this plugin so it lists what it does."
  );
  expect(output).not.toContain("ZodError");
  expect(output).not.toContain("invalid_type");
});
