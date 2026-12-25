import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock } from "../../core/clock";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { projectMatterLog } from "../../test-data/test-matters";
import { register } from "../assignments/assignment-writes";
import { agentToolRpcOf } from "../test-support/test-agent-service";
import { setupOversight } from "../test-support/test-oversight";

// #2749: a re-point moves its agent off a matter; the watch its worker set there is cleared once the move commits.

const { agentService, folder, applied } = setupOversight();
afterAll(() => rmSync(MATTER_LOG, { force: true }));

const watchOf = (id: string) =>
  projectMatterLog().matters.find((m) => m.id === id)?.watch;

test("agent-service-re-point-clears-left-watch: a re-point clears the previous matter's watch", async () => {
  const left = "matter_00000000e749";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Get the roofer's quote",
    kind: "opened",
    matterId: left,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:whatsapp|open-e749" },
    projects: [],
  });
  const agent = register(agentService, {
    brief: "Test brief: the roofer's quote",
    folder,
    matter: left,
    runtime: "claude",
  });
  appendMatterEvent({
    at: now,
    by: "code",
    kind: "watch",
    matterId: left,
    watch: {
      ends: false,
      expects: "The roofer's quote",
      triggers: [{ chat: "chat-roofer", from_me: false }],
    },
  });
  expect(watchOf(left)).toBeDefined();

  const r = await applied({
    action: "re_point",
    agent,
    matter: "matter_00000000e74a",
    steps: ["obs_00000000e74a"],
  });
  expect(r?.error).toBeNull();
  expect(watchOf(left)).toBeUndefined();
});

test("finish-assignment-clears-matter-watches: finishing a matter assignment clears default and named watches", async () => {
  const matterId = "matter_00000000e74b";
  const now = clock().toISOString();
  appendMatterEvent({
    at: now,
    by: "owner",
    goal: "Pay the hosting invoice",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: now, ref: "msg:gmail|open-e74b" },
    projects: [],
  });
  const agent = register(agentService, {
    brief: "Test brief: hosting invoice",
    folder,
    matter: matterId,
    runtime: "claude",
  });
  appendMatterEvent({
    at: now,
    by: "code",
    kind: "watch",
    matterId,
    watch: {
      ends: false,
      expects: "Payment receipt",
      triggers: [{ channels: ["gmail"], from_me: false }],
    },
  });
  appendMatterEvent({
    at: now,
    by: "code",
    kind: "watch",
    matterId,
    waitId: "receipt-check",
    watch: {
      ends: false,
      expects: "Receipt follow-up",
      triggers: [{ channels: ["imessage"], from_me: false }],
    },
  });
  const before = projectMatterLog().matters.find((m) => m.id === matterId);
  expect(before?.watch).toBeDefined();
  expect(before?.waits?.["receipt-check"]).toBeDefined();

  await agentToolRpcOf(agentService, "mcp", agent, {
    method: "tools/call",
    params: { arguments: { outcome: "Paid." }, name: "finish_assignment" },
  });

  const after = projectMatterLog().matters.find((m) => m.id === matterId);
  expect(after?.watch).toBeUndefined();
  expect(after?.waits?.["receipt-check"]).toBeUndefined();
});

test("finish-assignment-keeps-watch-while-sibling-open: finishing one assignment keeps watches while another open assignment works the same canonical matter", async () => {
  const canonical = "matter_00000000e74c";
  const merged = "matter_00000000e74d";
  const now = clock().toISOString();
  for (const id of [canonical, merged]) {
    appendMatterEvent({
      at: now,
      by: "owner",
      goal: "Handle shared booking",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: now, ref: `msg:gmail|open-${id}` },
      projects: [],
    });
  }
  appendMatterEvent({
    at: now,
    by: "code",
    into: canonical,
    kind: "merged_into",
    matterId: merged,
  });
  const agentA = register(agentService, {
    brief: "Test brief: booking A",
    folder,
    matter: canonical,
    runtime: "claude",
  });
  const agentB = register(agentService, {
    brief: "Test brief: booking B",
    folder,
    matter: merged,
    runtime: "claude",
  });
  appendMatterEvent({
    at: now,
    by: "code",
    kind: "watch",
    matterId: canonical,
    watch: {
      ends: false,
      expects: "Confirmation email",
      triggers: [{ channels: ["gmail"], from_me: false }],
    },
  });

  await agentToolRpcOf(agentService, "mcp", agentA, {
    method: "tools/call",
    params: {
      arguments: { outcome: "Part A done." },
      name: "finish_assignment",
    },
  });
  expect(watchOf(canonical)).toBeDefined();

  await agentToolRpcOf(agentService, "mcp", agentB, {
    method: "tools/call",
    params: {
      arguments: { outcome: "Part B done." },
      name: "finish_assignment",
    },
  });
  expect(watchOf(canonical)).toBeUndefined();
});
