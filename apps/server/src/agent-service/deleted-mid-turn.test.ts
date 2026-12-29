import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import {
  agentOf,
  assignmentOf,
  openTurn,
  queuedEvents,
} from "../agent-service-reads/agent-service-read";
import { ASSIGNMENT_RESUMED } from "../agent-service-reads/wake-policy";
import { clock, DAY, HOUR, MIN } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import { OWNER_REQUEST_WITHDRAWN } from "../events/events";
import { shownKeyOf } from "../memory/corrections/deletions";
import { recordCorrection } from "../memory/corrections/record-corrections";
import { withdrawRequestsForDeletedSources } from "../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../memory/owner-requests/submitted-request-events";
import { STEP_DELETED } from "../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
import { CORRECTIONS, MATTER_LOG } from "../memory/store/memory-paths";
import { seedMatterEvents } from "../test-data/test-matters";
import { tick } from "./agent-service-cycle";
import { register } from "./assignments/assignment-writes";
import {
  advance,
  ahead,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "./test-support/test-agent-service";

// He deletes a fact while an agent works (the owner's report of 29 Dec 2026): the turn under way still holds it, so it
// draws nothing more; its next one, in a fresh session, may draw it again. Through the real tick, on made-up data.

const MATTER = "matter_0000000000d1";
const SECRET = "the blue boat is sold";
const before = settings();

const clean = () => {
  for (const path of [CORRECTIONS, MATTER_LOG, OWNER_REQUESTS]) {
    rmSync(path, { force: true });
  }
};
beforeEach(clean);
afterEach(() => {
  clean();
  setSystemTime();
  setSettings({ agentService: before.agentService });
});

/** He deletes something, and the cards `ids` written from it go. */
const deletes = async (...ids: string[]) => {
  await recordCorrection({
    at: clock().toISOString(),
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["obs_0000000000a1"],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: ids.map((id) => shownKeyOf.draft(id)),
    withSources: false,
  });
  await withdrawRequestsForDeletedSources(ids);
};

/** A worker on an open matter, its first turn under way. */
const working = (requestedWorkSince?: true) => {
  const t = setup();
  const at = clock().toISOString();
  seedMatterEvents([
    {
      at,
      delivery: "offer",
      evidence: "strong",
      goal: "Ana is congratulated",
      id: MATTER,
      impact: "medium",
      matterKey: "congratulate-ana",
      nextStep: { kind: "do", text: "Write to Ana" },
      primary: { at, ref: "msg:whatsapp|boat" },
      projects: [],
      steps: [],
      title: "Congratulate Ana",
    },
  ]);
  if (requestedWorkSince) {
    setSettings({ agentService: { requestedWorkSince: at } });
  }
  const id = register(t.agentService, {
    brief: "Test brief: write to Ana",
    folder: t.dir,
    matter: MATTER,
    runtime: "fake",
  });
  const asg = openTurnOf(t, id);
  return { asg, id, t };
};
const openTurnOf = (t: ReturnType<typeof setup>, id: string) =>
  t.agentService.db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ? order by rowid desc limit 1"
    )
    .get(id)?.id ?? "";
const begin = async (t: ReturnType<typeof setup>) => {
  await tick(t.agentService);
  await flush();
};
const ask = async (t: ReturnType<typeof setup>, id: string) =>
  await callAgentToolOf(t, id, "submit_request_for_owner", {
    ask: "Decide it",
    context: `Ana said ${SECRET}.`,
    deadline: ahead(2 * DAY),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Yes" },
      { id: "wait", label: "Wait" },
    ],
    push: "none",
    question: `Congratulate Ana, as ${SECRET}?`,
    recommended: "yes",
    title: "Congratulate Ana",
  });
const waits = async (t: ReturnType<typeof setup>, id: string) =>
  await callAgentToolOf(t, id, "set_assignment_wake_conditions", {
    events: [],
    reason: `Ana answers, as ${SECRET}`,
    until: ahead(5 * DAY),
  });
const finish = async (t: ReturnType<typeof setup>, id: string) =>
  await callAgentToolOf(t, id, "finish_assignment", { outcome: "Done." });
const ends = async (t: ReturnType<typeof setup>, id: string) => {
  t.fake.exit(agentOf(t.agentService.db, id)?.session ?? "");
  await flush();
};

for (const isRequestsOnly of [false, true]) {
  test(`a turn that began before the deletion asks nothing more; one wake, a fresh session, and the redraw is taken (requests only: ${isRequestsOnly})`, async () => {
    const { asg, id, t } = working(isRequestsOnly || undefined);
    await begin(t);
    const first = agentOf(t.agentService.db, id)?.session;
    expect(openTurn(t.agentService.db, id)).not.toBeNull();
    advance(MIN);
    await deletes();
    advance(MIN);
    expect(await ask(t, id)).toContain("he deleted something");
    expect(await ask(t, id)).toContain("he deleted something");
    expect(agentQuestionsNow()).toEqual([]);
    const wakes = queuedEvents(t.agentService.db, asg);
    expect(wakes.filter((e) => e.name === ASSIGNMENT_RESUMED)).toHaveLength(1);
    // The turn under way is told nothing of it.
    await begin(t);
    expect(JSON.stringify(t.fake.steered)).not.toContain(STEP_DELETED);
    expect(await finish(t, id)).toContain("more came on this matter");
    await waits(t, id);
    await ends(t, id);
    advance(MIN);
    await begin(t);
    const next = t.fake.said.at(-1);
    expect(next?.ref).not.toBe(first);
    expect(openTurn(t.agentService.db, id)).not.toBeNull();
    // Neither what he deleted nor its own reason that quotes it.
    expect(next?.message).not.toContain(SECRET);
    expect(await ask(t, id)).not.toContain("he deleted something");
    expect(agentQuestionsNow().map((d) => d.state)).toEqual(["open"]);
  });

  test(`a card withdrawn mid-turn is never steered in, never closes its assignment, and wakes a fresh session (requests only: ${isRequestsOnly})`, async () => {
    const { asg, id, t } = working(isRequestsOnly || undefined);
    await begin(t);
    const first = agentOf(t.agentService.db, id)?.session;
    await ask(t, id);
    const [card] = agentQuestionsNow();
    if (!card) {
      throw new Error("expected a card");
    }
    // The cards' poll has a first cursor before he deletes.
    await begin(t);
    advance(MIN);
    await deletes(card.id);
    advance(MIN);
    await begin(t);
    expect(JSON.stringify(t.fake.steered)).not.toContain(STEP_DELETED);
    expect(await finish(t, id)).toContain("more came on this matter");
    // It ends with neither a wait nor a finish, reminded or not: that alone would release the matter.
    await ends(t, id);
    await ends(t, id);
    expect(openTurn(t.agentService.db, id)).toBeNull();
    expect(assignmentOf(t.agentService.db, asg)?.closed_at).toBeNull();
    advance(MIN);
    await begin(t);
    const next = t.fake.said.at(-1);
    expect(next?.ref).not.toBe(first);
    expect(next?.message).toContain(OWNER_REQUEST_WITHDRAWN);
    expect(next?.message).toContain(STEP_DELETED);
    expect(next?.message).not.toContain(SECRET);
  });
}

test("the packet withholds his starting words and the agent's own reason alike, once he deleted anything since", async () => {
  const { asg, id, t } = working();
  seeding(t.agentService.db).run(
    "update assignment set said = ? where id = ?",
    [`Congratulate Ana, ${SECRET}`, asg]
  );
  await begin(t);
  expect(t.fake.said.at(-1)?.message).toContain(SECRET);
  await waits(t, id);
  await ends(t, id);
  advance(HOUR);
  await deletes();
  t.queue(id, "whatsapp:m1");
  advance(HOUR);
  await begin(t);
  const message = t.fake.said.at(-1)?.message ?? "";
  expect(openTurn(t.agentService.db, id)).not.toBeNull();
  expect(message).toContain("## His words starting this work");
  expect(message).toContain("## Waiting\n(withheld");
  expect(message).not.toContain(SECRET);
});
