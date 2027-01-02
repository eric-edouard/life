import { expect, test } from "bun:test";
import { rmSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { realTime, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  requestHostUpdate,
  takeHostUpdateCheck,
} from "../../host/updates/host-update-status";
import { register } from "../assignments/assignment-writes";
import { turnsIn } from "../main-session/main-session-turn-state";
import {
  callAgentToolOf,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";

test("only a current main-session quote can ask for one native check, never a decision", async () => {
  const t = setup();
  const { agentService } = t;
  const id = register(agentService, {
    brief: "Main",
    role: "main",
    runtime: "fake",
  });
  const s = on(agentService, id);
  const turnId = Number(
    seeding(agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values (?, ?, 'main_ask', ?)",
      [id, s.id, new Date().toISOString()]
    ).lastInsertRowid
  );
  const said = "Update Life on my computer";
  const active = {
    acts: [],
    entry: 1,
    followUps: new Map(),
    isTap: false,
    isStopped: false,
    say: () => undefined,
    words: [{ ask: "test", isSpoken: true, screen: "null", text: said }],
  };
  turnsIn(agentService.db).set(turnId, active);
  const dir = join(LIFE_STATE_DIR, "host-update");
  const status = join(dir, "status.json");
  const now = realTime();
  const current = {
    at: now,
    platform: "windows",
    current: "1.2.3",
    phase: "current",
  };
  const call = (args: unknown) =>
    callAgentToolOf(t, id, "request_host_update", args);
  try {
    writeJson(status, current);
    expect(await call({ said: "words from another turn" })).toContain(
      "Not done:"
    );
    expect(await call({ said, action: "update" })).toContain('"isError":true');
    active.isStopped = true;
    expect(await call({ said })).toContain("Not done:");
    active.isStopped = false;
    expect(takeHostUpdateCheck()).toBe(false);
    expect(await call({ said })).toContain("check_queued");
    await call({ said });
    expect(readdirSync(dir).sort()).toEqual(["check.json", "status.json"]);
    expect(takeHostUpdateCheck()).toBe(true);
    expect(takeHostUpdateCheck()).toBe(false);
    // Off names its switch; unread blames none. Neither leaves a check behind.
    expect(requestHostUpdate(dir, now, "disabled").error).toContain(
      "turn update checks on"
    );
    const unread = requestHostUpdate(dir, now, "unknown").error;
    expect(unread).toContain("couldn't read");
    expect(unread).not.toContain("turn update checks on");
    expect(takeHostUpdateCheck()).toBe(false);
    expect(requestHostUpdate(dir, now + MIN, "enabled")).toHaveProperty(
      "error"
    );
    for (const phase of [
      "downloading",
      "waiting",
      "installing",
      "checking",
      "manual",
    ]) {
      writeJson(status, { ...current, phase });
      expect(requestHostUpdate(dir, now, "enabled")).toHaveProperty("error");
    }
    expect(takeHostUpdateCheck()).toBe(false);
    const offered = { offerId: crypto.randomUUID(), target: "1.2.4" };
    for (const [phase, confirmOn, offer] of [
      ["current", "phone or computer", {}],
      ["available", "phone or computer", offered],
      ["desktop", "computer", {}],
      ["rolledBack", "phone or computer", {}],
      ["rolledBack", "computer", { platform: "mac" }],
    ] as const) {
      writeJson(status, { ...current, ...offer, phase });
      expect(requestHostUpdate(dir, now, "enabled")).toMatchObject({
        confirmOn,
      });
    }
    expect(takeHostUpdateCheck()).toBe(true);
    for (const value of [now - MIN, now + 1, { at: now, action: "update" }]) {
      writeJson(join(dir, "check.json"), value);
      expect(takeHostUpdateCheck(dir, now)).toBe(false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
