import { afterEach, expect, test as it, setSystemTime } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { ASK_TOLD } from "../../events/events";
import { SUBMITS_OWNER_REQUEST } from "../../host/http/tools/shared-write";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import { shouldInterrupt } from "../../memory/matters/matter-delivery";
import { readIsOwnerHolding } from "../../memory/matters/matter-folds";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { register } from "../assignments/assignment-writes";
import { forwardOwnerAskToAgent } from "../main-session/main-session-handed-work";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import {
  advance,
  ahead,
  asgOf,
  finishAssignmentViaTool,
  markHanded,
  matterView,
  on,
  ownerRequestFields,
  seeding,
  seedOwnerTurn,
  setup,
  started,
  withAgentTools,
  withMatters,
} from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

// Who moves next on a matter (plan step 6): his "I'm handling it" or his own send holds it; only his hand-back frees it.
// While he holds it, its agent wakes on his own words alone. A worker never proposes or finishes past his unread words.

const MATTER = "matter_00000000b601";
const matter = (over: Partial<MatterSeed> = {}): MatterSeed => ({
  at: clock().toISOString(),
  delivery: "offer",
  evidence: "strong",
  goal: "The deposit is returned",
  id: MATTER,
  impact: "medium",
  matterKey: MATTER,
  primary: { at: clock().toISOString(), ref: "msg:gmail|b601" },
  title: "Deposit",
  ...over,
});

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
  setSystemTime();
});

it("take holds a matter for him, once; hand_back alone frees it; a held matter interrupts no one", () => {
  const [m] = seedMatterEvents([matter()]);
  if (!m) {
    throw new Error("expected seeded matter");
  }
  const control = (kind: "handled" | "hand_back" | "take") =>
    recordMatterControl(MATTER, { kind });
  const held = control("take");
  expect(held?.isWritten).toBe(true);
  if (!held) {
    throw new Error("expected take");
  }
  expect(held.now.heldSince).toBeDefined();
  expect(control("take")?.isWritten).toBe(false);
  const now = new Date();
  expect(shouldInterrupt({ ...m, delivered: undefined }, now)).toBe(true);
  expect(
    shouldInterrupt(
      { ...(readMatterById(MATTER) ?? m), delivered: undefined },
      now
    )
  ).toBe(false);
  const back = control("hand_back");
  expect(back?.now.heldSince).toBeUndefined();
  expect(control("hand_back")?.isWritten).toBe(false);
  // Closing it ends his hold with it; a closed matter is never taken.
  control("take");
  const closed = control("handled");
  expect(closed?.now.heldSince).toBeUndefined();
  expect(control("take")?.isWritten).toBe(false);
});

it("on a matter he holds, its agent wakes on his words alone, handed only them; the rest waits for his hand-back", async () => {
  const { agentService, eventRow, queue, turns, waiting } = setup();
  const id = await waiting(HOUR);
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    [MATTER, asgOf(agentService, id)]
  );
  seedMatterEvents([matter({ heldSince: clock().toISOString() })]);
  queue(id, "whatsapp:m1");
  advance(2 * HOUR);
  await wakeDue(agentService);
  // Neither the message nor the deadline wakes it.
  expect(turns(id)).toHaveLength(1);
  queue(id, "ask_1", ASK_TOLD);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(eventRow(id, "ask_1")?.handed).toBe(1);
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(0);
  expect(readMatterById(MATTER)?.heldSince).toBeDefined();
});

it("a matter folded into one he holds keeps his hold for the assignment still naming it", () => {
  seedMatterEvents([
    matter({ heldSince: clock().toISOString() }),
    matter({
      id: "matter_00000000b603",
      matterKey: "matter_00000000b603",
      mergedInto: MATTER,
    }),
  ]);
  const isHolding = readIsOwnerHolding();
  expect(isHolding("matter_00000000b603")).toBe(true);
  expect(isHolding(MATTER)).toBe(true);
  expect(isHolding("matter_00000000b604")).toBe(false);
  expect(isHolding(null)).toBe(false);
});

const testRequest = (): Parameters<typeof submitAgentRequest>[2] => ({
  deadline: ahead(DAY),
  ...ownerRequestFields("yes"),
  context: "A made-up card.",
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  question: "Go ahead?",
  title: "a test card",
});

it("a worker never asks or finishes while his words wait unread; withdraw stays open, and calls outside an active turn are not refused", async () => {
  const { agentService, queue } = setup();
  const id = register(agentService, {
    brief: "Test brief: get the deposit back",
    folder: tmpdir(),
    runtime: "fake",
  });
  await wakeDue(agentService);
  const card = testRequest();
  const assignment = on(agentService, id);
  const { id: asked } = await submitAgentRequest(
    agentService,
    assignment,
    card
  );
  queue(id, "ask_2", ASK_TOLD);
  await expect(
    withAgentTools(agentService, id, SUBMITS_OWNER_REQUEST, {}, () =>
      submitAgentRequest(agentService, assignment, card)
    )
  ).rejects.toThrow("he said more");
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he said more"
  );
  // Withdrawing what it asked stays open: it takes nothing new to him.
  const withdrawal = { ...card, why: "he said more", withdraw: asked };
  await withAgentTools(
    agentService,
    id,
    SUBMITS_OWNER_REQUEST,
    withdrawal,
    () => submitAgentRequest(agentService, assignment, withdrawal as never)
  );
  // Work the main session handed on since the turn began counts, before the intake queues it.
  markHanded(agentService, asgOf(agentService, id), "ask_2");
  seeding(agentService.db).run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_2', 1, ?, 'redraft', ?)",
    [asgOf(agentService, id), new Date(clock().getTime() + MIN).toISOString()]
  );
  advance(2 * MIN);
  await expect(finishAssignmentViaTool(agentService, id)).rejects.toThrow(
    "he said more"
  );
  // Without an open turn, refusalOf skips active-turn checks.
  seeding(agentService.db).run(
    "update turn set ended_at = ? where agent_id = ?",
    [clock().toISOString(), id]
  );
  advance(MIN);
  await finishAssignmentViaTool(agentService, id);
});

it("forwarding words to an agent hands them over without blindly withdrawing pending cards on the matter", async () => {
  const { agentService } = setup();
  const id = await started(agentService, "obs_00000000b602");
  const s = on(agentService, id);
  seeding(agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    ["mat_b602", s.id]
  );
  const view = matterView("mat_b602", ["obs_00000000b602"]);
  const { id: card } = await withMatters([view], () =>
    submitAgentRequest(agentService, on(agentService, id), testRequest())
  );
  const receipt = await withMatters([view], () =>
    forwardOwnerAskToAgent(
      agentService,
      id,
      "Make it shorter",
      seedOwnerTurn(agentService, "Make it shorter"),
      s.id,
      "redraft"
    )
  );
  expect(receipt).toMatchObject({ state: "handed" });
  expect(agentQuestionsNow().find((d) => d.id === card)?.state).toBe("open");
});
