import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { INSTRUCTIONS } from "../../memory/ledger/instructions";
import { recordInstruction } from "../../memory/ledger/record-instruction";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { firstTurnOf } from "./first-turns";

afterEach(() => {
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

// Regression case: first-turn-primary-channel-instruction
test("first-turn-primary-channel-instruction: revised sources keep the primary channel's mode", () => {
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
  recordInstruction({
    effect: "prepare",
    said: "Prepare messages in this channel",
    scope: "channel:whatsapp",
    text: "Prepare messages in this channel",
  });
  expect(
    firstTurnOf(
      { role: null },
      {
        id: "assignment-test-primary",
        matter_id: matterId,
        opened_by: "desk",
      }
    )
  ).toContain("Test's mode here is prepare");
});
