import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS, readInForce } from "../../memory/matters/instructions";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { firstTurnOf } from "./first-turns";

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

// Regression case: first-turn-primary-channel-instruction
test("first-turn-primary-channel-instruction: his words on the primary channel reach the first turn's agent as standing instructions", () => {
  const matterId = "matter_00000000f003";
  const at = "2026-12-10T09:00:00.000Z";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Confirm the delivery",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at, channel: "whatsapp", ref: "msg:whatsapp|primary-test" },
    projects: [],
  });
  appendMatterEvent({
    at: "2026-12-10T09:01:00.000Z",
    by: "code",
    kind: "revised",
    matterId,
    refs: [{ at, channel: "mail", ref: "msg:mail|revision-test" }],
  });
  appendOwnerInstruction({
    said: "Prepare messages in this channel",
    scope: "my WhatsApp chats",
    text: "Prepare messages in this channel",
  });
  expect(firstTurnOf({ opened_by: "agent_service" })).toContain(
    "standing instructions"
  );
  expect(readInForce("agent")).toContain(
    "Scope: my WhatsApp chats. Prepare messages in this channel"
  );
});
