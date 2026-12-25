import { describe, expect, test } from "bun:test";

import { requestSubmissionProblemsOf } from "../../memory/owner-requests/owner-request-problems";
import { Ask } from "../../memory/owner-requests/request-submission";
import { pluginProactiveCardAskOf } from "../cli";
import { pluginApprovalAskOf } from "./plugin-command";

describe("pluginApprovalAskOf", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");

  test("produces a valid Ask card payload with zero submission problems", () => {
    const raw = pluginApprovalAskOf(
      {
        capabilities: ["source", "tools", "actions"],
        dir: "github",
        enabled: false,
        id: "github",
        mode: "subprocess",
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
        capabilities: ["actions", "payments", "source", "todoList", "tools"],
        dir: longId,
        enabled: false,
        id: longId,
        mode: "subprocess",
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
