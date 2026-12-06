import { afterEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { clock, DAY, HOUR, MIN } from "../core/clock";
import { ASK_SPOKEN } from "../host/events";
import { shouldInterrupt } from "../memory/attention-delivery";
import { applyControl } from "../memory/attention-state";
import {
  appendAttentionMatter,
  findAttentionMatter,
} from "../memory/attention-store";
import { decisionsNow } from "../memory/decisions";
import { readIsOwnerHolding } from "../memory/matter-folds";
import { ATTENTION_MATTERS } from "../memory/memory-files";
import type { AttentionMatter } from "../records/attention";
import { askDecision, register } from "./agent-actions";
import { wakeDue } from "./desk-clock";
import { CHANGE_ASKED, tellAgent } from "./main-session-handed-work";
import {
  advance,
  asgOf,
  atDoor,
  cardFields,
  finishAtDoor,
  markHanded,
  matterView,
  on,
  setup,
  started,
  withMatters,
} from "./test-desk";

// Who moves next on a matter (plan step 6): his "I'm handling it" or his own send holds it; only his hand-back frees it.
// While he holds it, its agent wakes on his own words alone. A worker never proposes or finishes past his unread words.

const MATTER = "matter_00000000b601";
const matter = (over: Partial<AttentionMatter> = {}): AttentionMatter => ({
  areas: [],
  at: clock().toISOString(),
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "The deposit is returned",
  id: MATTER,
  impact: "medium",
  materialChange: "none",
  matterKey: MATTER,
  nextCheck: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "0123456789abcdef",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [{ at: clock().toISOString(), sourceRef: "msg:gmail|b601" }],
  state: "open",
  steps: [],
  title: "Deposit",
  unknowns: [],
  ...over,
});
const OPTS = { at: "2026-11-18T10:00:00.000Z", policyHash: "0123456789abcdef" };

afterEach(() => {
  rmSync(ATTENTION_MATTERS, { force: true });
  setSystemTime();
});

test("take holds a matter for him, once; hand_back alone frees it; a held matter interrupts no one", () => {
  const m = matter();
  const held = applyControl(m, { kind: "take" }, OPTS);
  expect(held.ownerHoldsSince).toBe(OPTS.at);
  expect(applyControl(held, { kind: "take" }, OPTS)).toBe(held);
  expect(shouldInterrupt(m, new Date(OPTS.at))).toBe(true);
  expect(shouldInterrupt(held, new Date(OPTS.at))).toBe(false);
  const back = applyControl(held, { kind: "hand_back" }, OPTS);
  expect(back.ownerHoldsSince).toBeUndefined();
  expect(applyControl(back, { kind: "hand_back" }, OPTS)).toBe(back);
  // Closing it ends his hold with it; a closed matter is never taken.
  const closed = applyControl(held, { kind: "handled" }, OPTS);
  expect(closed.ownerHoldsSince).toBeUndefined();
  expect(applyControl(closed, { kind: "take" }, OPTS)).toBe(closed);
});

test("on a matter he holds, its agent wakes on his words alone, handed only them; the rest waits for his hand-back", async () => {
  const { desk, eventRow, queue, turns, waiting } = setup();
  const id = await waiting(HOUR);
  desk.db.run("update assignment set matter_id = ? where id = ?", [
    MATTER,
    asgOf(desk, id),
  ]);
  appendAttentionMatter(matter({ ownerHoldsSince: clock().toISOString() }));
  queue(id, "whatsapp:m1");
  advance(2 * HOUR);
  await wakeDue(desk);
  // Neither the message nor the deadline wakes it.
  expect(turns(id)).toHaveLength(1);
  queue(id, "ask_1", ASK_SPOKEN);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(eventRow(id, "ask_1")?.handed).toBe(1);
  expect(eventRow(id, "whatsapp:m1")?.handed).toBe(0);
  expect(findAttentionMatter(MATTER)?.ownerHoldsSince).toBeDefined();
});

test("a matter folded into one he holds keeps his hold for the assignment still naming it", () => {
  appendAttentionMatter(matter({ ownerHoldsSince: clock().toISOString() }));
  appendAttentionMatter(
    matter({
      foldedInto: MATTER,
      id: "matter_00000000b603",
      matterKey: "matter_00000000b603",
    })
  );
  const isHolding = readIsOwnerHolding();
  expect(isHolding("matter_00000000b603")).toBe(true);
  expect(isHolding(MATTER)).toBe(true);
  expect(isHolding("matter_00000000b604")).toBe(false);
  expect(isHolding(null)).toBe(false);
});

test("a worker never asks or finishes while his words wait unread; withdraw stays open, his session on the Mac is never refused", async () => {
  const { desk, queue } = setup();
  const id = register(desk, {
    brief: "Test brief: get the deposit back",
    folder: tmpdir(),
    runtime: "fake",
  });
  await wakeDue(desk);
  const card = {
    ...cardFields("yes"),
    context: "A made-up card.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Go ahead?",
    title: "a test card",
  };
  const { id: asked } = await askDecision(desk, on(desk, id), card);
  queue(id, "ask_2", ASK_SPOKEN);
  await expect(
    atDoor(desk, id, "request_decision", {}, () =>
      askDecision(desk, on(desk, id), card)
    )
  ).rejects.toThrow("he said more");
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he said more");
  // Withdrawing what it asked stays open: it takes nothing new to him.
  const withdrawal = { ...card, why: "he said more", withdraw: asked };
  await atDoor(desk, id, "request_decision", withdrawal, () =>
    askDecision(desk, on(desk, id), withdrawal as never)
  );
  // Work the main session handed on since the turn began counts, before the intake queues it.
  markHanded(desk, asgOf(desk, id), "ask_2");
  desk.db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (1, ?, 'redraft', ?)",
    [asgOf(desk, id), new Date(clock().getTime() + MIN).toISOString()]
  );
  advance(2 * MIN);
  await expect(finishAtDoor(desk, id)).rejects.toThrow("he said more");
  // No desk turn running: his own session acts freely.
  desk.db.run("update turn set ended_at = ? where agent_id = ?", [
    clock().toISOString(),
    id,
  ]);
  advance(MIN);
  await finishAtDoor(desk, id);
});

test("his ask for a change withdraws the matter's pending card at once: the old draft is never sent, the redraft asks afresh", async () => {
  const { desk } = setup();
  const id = await started(desk, "obs_00000000b602");
  const s = on(desk, id);
  desk.db.run("update assignment set matter_id = ? where id = ?", [
    "mat_b602",
    s.id,
  ]);
  const view = matterView("mat_b602", ["obs_00000000b602"]);
  const { id: card } = await withMatters([view], () =>
    askDecision(desk, on(desk, id), {
      ...cardFields("yes"),
      context: "A made-up card.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Go ahead?",
      title: "a test card",
    })
  );
  await withMatters([view], () =>
    tellAgent(desk, id, "Make it shorter", undefined, s.id, "redraft")
  );
  expect(decisionsNow().find((d) => d.id === card)?.withdrawn?.why).toBe(
    CHANGE_ASKED
  );
});
