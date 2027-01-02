import { describe, expect, it, onTestFinished } from "bun:test";
import { rmSync } from "node:fs";

import {
  agentOf,
  assignmentOf,
  openTurn,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { listeningAssignments } from "../../agent-service-reads/requested-work";
import { HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { AGENT_CHOICES } from "../../core/paths";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  ASK_TOLD,
  MESSAGE_RECEIVED,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_REVISION_ASKED,
  REPLY_REACTED,
} from "../../events/events";
import { SUBMITS_OWNER_REQUEST } from "../../host/http/tools/shared-write";
import { LEDGER } from "../../memory/store/memory-paths";
import {
  settingDefinitionOf,
  settingsWithOf,
} from "../../wire/settings/setting-definitions";
import {
  openAssignment,
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { askAssignment } from "../main-session/main-questions";
import { forwardOwnerAskToAgent } from "../main-session/main-session-handed-work";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { advanceReassignmentsAndRuntimeSwitches } from "../moves/agent-moves";
import {
  queue,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-event-writes";
import { markAssignmentDueNow } from "../store/assignment-store-writes";
import {
  holding,
  MATTER,
  move,
  phaseOf,
  STEP,
} from "../test-support/held-matter";
import { activate } from "../test-support/requested-controls-fixture";
import {
  ANA,
  advance,
  ahead,
  asgOf,
  finishAssignmentViaTool,
  flush,
  on,
  pastFirstRequest,
  seeding,
  seedOwnerTurn,
  setup,
  toDo,
  withAgentTools,
  withBook,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { steerRunningTurns } from "./steer-running-turns";
import { wakeDue } from "./wake-due";

const enable = (): void => {
  const before = readSettings();
  onTestFinished(() => writeSettings(SETTINGS, before));
  const requestedWorkSince = ahead(0);
  setSettings({ agentService: { ...before.agentService, requestedWorkSince } });
  advance(MIN);
};

type TestService = ReturnType<typeof setup>;
const THIRD = 3;
const BURST = 15;
interface Fixture {
  agent: string;
  assignment: string;
  t: TestService;
}
const queuePreviousWork = (
  t: TestService,
  agent: string,
  assignment: string
): void => {
  t.queue(agent, "old");
  t.queue(agent, "prior-reaction", REPLY_REACTED);
  queue(t.agentService.db, ASK_TOLD, [
    {
      assignment,
      eventId: "previous",
      payload: { at: ahead(0), ask: "earlier" },
    },
  ]);
  askAssignment(t.agentService, assignment, "Earlier question");
};
const restart = async (): Promise<Fixture> => {
  const t = setup();
  const agent = await t.waiting();
  const assignment = asgOf(t.agentService, agent);
  queuePreviousWork(t, agent, assignment);
  const earlier = ahead(0);
  advance(2 * HOUR);
  enable();
  markAssignmentDueNow(t.agentService.db, assignment, "its runtime changed");
  queue(t.agentService.db, OWNER_REQUEST_ANSWERED, [
    { assignment, eventId: "late", payload: { answer: { at: earlier } } },
    { assignment, eventId: "seen", payload: { at: ahead(0), doneSeen: true } },
  ]);
  return { t, agent, assignment };
};

const revise = async ({ t, assignment }: Fixture): Promise<void> => {
  queue(t.agentService.db, OWNER_REQUEST_REVISION_ASKED, [
    {
      assignment,
      eventId: "new",
      payload: {
        id: "request_test",
        revision: { at: ahead(0), words: "change the dates" },
      },
    },
  ]);
  await wakeDue(t.agentService);
  await flush();
};

const waitForReply = async (
  { t, agent }: Fixture,
  hours: number
): Promise<void> => {
  const service = t.agentService;
  await setAssignmentWakeConditions(service, on(service, agent), {
    events: hours === THIRD ? [] : [ANA],
    until: ahead(hours * HOUR),
    reason: "wait for response",
  });
  await t.end(agent);
  await wakeDue(service);
  await flush();
};

const ask = (
  { t, agent }: Fixture,
  to?: string
): ReturnType<typeof forwardOwnerAskToAgent> =>
  forwardOwnerAskToAgent(
    t.agentService,
    agent,
    "Find an available hotel for my trip",
    seedOwnerTurn(t.agentService, "Find an available hotel for my trip"),
    to
  );
const handOff = async (f: Fixture): Promise<string> => {
  saveSpokenAndForwardedOwnerAsksCursor(f.t.agentService.db, {
    line:
      (
        await Bun.file(LEDGER)
          .text()
          .catch(() => "")
      ).split("\n").length - 1,
    waiting: [],
  });
  const first = await ask(f);
  if ("error" in first) {
    throw new Error(first.error);
  }
  await receiveSpokenAndForwardedOwnerAsks(f.t.agentService);
  await wakeDue(f.t.agentService);
  await flush();
  return first.assignment;
};

const startSecond = async (f: Fixture): Promise<string> => {
  const service = f.t.agentService;
  const id = openAssignment(service, f.agent, {
    openedBy: "owner",
    said: "Check a receipt",
    matter: "obs_test_receipt",
  });
  await steerRunningTurns(service);
  await waitForReply(f, 2);
  return id;
};

const handOverMatter = async (): Promise<
  Pick<TestService, "agentService" | "fake"> & {
    agent: string;
    assignment: string;
  }
> => {
  const { agentService, dir, fake, assignment } = await holding();
  const agent = register(agentService, {
    brief: "Test brief: repairs",
    folder: dir,
    runtime: "fake",
  });
  advance(HOUR);
  enable();
  move(agentService, { agent, steps: [STEP] });
  await advanceReassignmentsAndRuntimeSwitches(agentService);
  return { agentService, agent, fake, assignment };
};

const reply = async (t: TestService): Promise<void> => {
  const read = readPeopleOnce();
  advance(BURST * MIN);
  t.write();
  await pollMessages(t.agentService, read);
  advance(THIRD * MIN);
  await wakeDue(t.agentService);
};

describe("pending owner work across activation", () => {
  it("dispatches a committed owner handover across activation", async () => {
    await withBook([toDo(STEP, "Fix the boiler")], MATTER, async () => {
      const { agentService, agent, assignment } = await handOverMatter();
      advance(MIN);
      activate();
      await wakeDue(agentService);
      await flush();
      expect(openTurn(agentService.db, agent)?.assignment_id).toBe(assignment);
    });
  });

  it("dispatches a pending owner Start once across activation", async () => {
    const t = setup();
    enable();
    const id = register(t.agentService, {
      brief: "Check a receipt",
      folder: t.dir,
      runtime: "fake",
    });
    advance(MIN);
    activate();
    await wakeDue(t.agentService);
    await flush();
    await wakeDue(t.agentService);
    expect(t.turns(id)).toHaveLength(1);
    expect(t.fake.said).toHaveLength(1);
  });
});

describe("fresh initiative", () => {
  it("initiative ignores stale clocks and delayed lapses, keeps an actual pending answer and admits a new message once", async () => {
    const t = setup();
    const id = await t.waiting(HOUR);
    const assignment = asgOf(t.agentService, id);
    const { db } = t.agentService;
    t.queue(id, "old");
    advance(2 * HOUR);
    enable();
    const earlier = ahead(0);
    advance(MIN);
    activate();
    queue(db, OWNER_REQUEST_LAPSED, [
      { assignment, eventId: "lapsed", payload: { at: earlier } },
    ]);
    await wakeDue(t.agentService);
    await wakeDue(t.agentService);
    expect(t.fake.said).toHaveLength(1);
    queue(db, OWNER_REQUEST_ANSWERED, [
      { assignment, eventId: "answer", payload: { answer: { at: earlier } } },
    ]);
    await wakeDue(t.agentService);
    expect(t.eventRow(id, "answer")?.handed).toBe(1);
    await flush();
    t.queue(id, "new");
    await steerRunningTurns(t.agentService);
    await steerRunningTurns(t.agentService);
    expect(t.eventRow(id, "new")?.handed).toBe(1);
    expect(t.eventRow(id, "old")?.handed).toBe(0);
    expect(t.eventRow(id, "lapsed")?.handed).toBe(0);
  });

  it("an upcoming deadline survives activation and limits the provider sweep to the fresh period", async () => {
    const t = setup();
    await t.waiting(HOUR);
    advance(MIN);
    enable();
    const start = ahead(0);
    activate();
    advance(HOUR);
    await wakeDue(t.agentService);
    expect(t.fake.said.at(-1)?.message).toContain(
      `since initiative began at ${start}`
    );
  });
});

describe("requested-work-restart", () => {
  it("the setting keeps the original boundary until switched off", () => {
    setup();
    const def = settingDefinitionOf("agentService.requestedWorkSince");
    if (!def) {
      throw new Error("missing setting");
    }
    const base = { agentService: {} };
    const initial = settingsWithOf(base, def, true);
    advance(HOUR);
    expect(settingsWithOf(initial, def, true)).toStrictEqual(initial);
    const active = settingsWithOf(initial, def, false);
    expect(active).toStrictEqual({
      agentService: {
        initiative: {
          requestedSince: ahead(-HOUR),
          since: ahead(0),
        },
      },
    });
    advance(MIN);
    expect(settingsWithOf(active, def, false)).toStrictEqual(active);
    expect(settingsWithOf(active, def, true)).toStrictEqual({
      agentService: { requestedWorkSince: ahead(0) },
    });
  });

  it("holds overdue work, old answers and inferred completions across polls", async () => {
    const { t } = await restart();
    await wakeDue(t.agentService);
    advance(HOUR);
    await wakeDue(t.agentService);
    expect(t.fake.said).toHaveLength(1);
    expect(listeningAssignments(t.agentService.db)).toHaveLength(0);
  });
  it("hands just a new revision to the original worker once, in a fresh session", async () => {
    const f = await restart();
    await revise(f);
    const { said } = f.t.fake;
    expect(said).toHaveLength(2);
    expect(said[1]?.ref).not.toBe(said[0]?.ref);
    expect(said[1]?.message).toContain("request_test");
    expect(said[1]?.message).not.toContain("Test Ana");
    expect(f.t.eventRow(f.agent, "old")?.handed).toBe(0);
  });
  it("resumes only after a new explicit wait, without sweeping old work", async () => {
    const f = await restart();
    await revise(f);
    await waitForReply(f, 1);
    expect(f.t.fake.said).toHaveLength(2);
    expect(listeningAssignments(f.t.agentService.db)).toHaveLength(1);
    advance(HOUR);
    await wakeDue(f.t.agentService);
    expect(f.t.fake.said[2]?.ref).toBe(f.t.fake.said[1]?.ref);
    expect(f.t.fake.said[2]?.message).not.toContain("sweep");
    expect(f.t.eventRow(f.agent, "old")?.consumed_at).toBeNull();
  });
});
describe("requested-work-restart routing", () => {
  it("starts a requested matter move once without reviving its old watch", async () => {
    await withBook([toDo(STEP, "Fix the boiler")], MATTER, async () => {
      const { agentService, agent, fake, assignment } = await handOverMatter();
      await wakeDue(agentService);
      await flush();
      expect(openTurn(agentService.db, agent)?.assignment_id).toBe(assignment);
      expect(listeningAssignments(agentService.db)).toHaveLength(0);
      advance(HOUR);
      await advanceReassignmentsAndRuntimeSwitches(agentService);
      expect(phaseOf(agentService).move?.phase).toBe("done");
      expect(phaseOf(agentService).holder?.id).toBe(agent);
      expect(fake.said).toHaveLength(2);
    });
  });
  it("deduplicates the new handoff without reusing an older assignment", async () => {
    const f = await restart();
    const first = await handOff(f);
    expect(first).not.toBe(f.assignment);
    const result = await ask(f);
    expect(result).toMatchObject({ assignment: first });
    expect(await ask(f, first)).toStrictEqual(result);
    expect(openTurn(f.t.agentService.db, f.agent)?.assignment_id).toBe(first);
    expect(f.t.fake.said[1]?.rules).not.toContain("Test brief");
    expect(
      assignmentOf(f.t.agentService.db, f.assignment)?.closed_at
    ).toBeNull();
  });
  async function concurrentReply(isGone: boolean) {
    const f = await restart();
    const first = await handOff(f);
    const { said, sessions } = f.t.fake;
    const active = said.at(-1)?.ref ?? "";
    const second = await startSecond(f);
    expect(openTurn(f.t.agentService.db, f.agent)?.assignment_id).toBe(second);
    expect(f.t.fake.steered).toHaveLength(0);
    await waitForReply(f, THIRD);
    expect(said).toHaveLength(3);
    expect(new Set(said.map((s) => s.ref)).size).toBe(said.length);
    expect(sessions.has(active)).toBe(true);
    if (isGone) {
      sessions.delete(active);
    }
    await reply(f.t);
    expect(openTurn(f.t.agentService.db, f.agent)?.assignment_id).toBe(first);
    expect(said).toHaveLength(4);
    return { active, said };
  }
  it("isolates concurrent subjects and routes a reply to the active wait only", async () => {
    const { active, said } = await concurrentReply(false);
    expect(said.at(-1)?.ref).toBe(active);
  });
  it("starts fresh for the active wait when its session is gone", async () => {
    const { said } = await concurrentReply(true);
    expect(new Set(said.map((s) => s.ref)).size).toBe(said.length);
  });
});
const waitOffline = async (f: Fixture, state: string): Promise<number[]> => {
  const { agentService } = f.t;
  const source = agentService.sources?.[0];
  if (!source) {
    throw new Error("missing fixture source");
  }
  agentService.sources = [
    {
      ...source,
      missing(): string | undefined {
        return state === "missing" ? "offline" : undefined;
      },
      incoming(): never {
        throw new Error("offline");
      },
    },
  ];
  await waitForReply(f, 1);
  const reads: number[] = [];
  agentService.sources = [
    {
      ...source,
      read(since: Date): ReturnType<typeof source.read> {
        reads.push(since.getTime());
        return source.read(since);
      },
    },
  ];
  return reads;
};

describe("requested-work-restart recovery", () => {
  it.each(["failed", "missing"])(
    "recovers the first reply after a %s read of the open requests",
    async (state) => {
      const f = await restart();
      f.t.write();
      advance(MIN);
      const start = Date.parse(ahead(0));
      await revise(f);
      const reads = await waitOffline(f, state);
      await reply(f.t);
      expect(openTurn(f.t.agentService.db, f.agent)?.assignment_id).toBe(
        f.assignment
      );
      expect(reads).toStrictEqual([start]);
    }
  );
});
describe("requested-work-restart readiness", () => {
  it("keeps an unpolled reply when a second assignment starts listening", async () => {
    const f = await restart();
    await handOff(f);
    await startSecond(f);
    const { db } = f.t.agentService;
    const before = readCursor(db, MESSAGE_RECEIVED);
    expect(before).not.toBeNull();
    advance(BURST * MIN);
    f.t.write();
    await waitForReply(f, 1);
    expect(readCursor(db, MESSAGE_RECEIVED)).toBe(before);
  });
  // Regression case requested-work-own-pick: the owner's pick of an instance decides; requests-only mode holds only an
  // instance T3 no longer lists. Made-up instances: work agents on one, personal agents on another, both running.
  it("wakes agents on different instances side by side, never held for differing from the default; a revoked instance holds", async () => {
    const f = await restart();
    const { db } = f.t.agentService;
    f.t.agentService.runtimes = {
      claudeAgent: f.t.fake.runtime,
      codex: f.t.fake.runtime,
    };
    seeding(db).run("update agent set runtime = 'claudeAgent' where id = ?", [
      f.agent,
    ]);
    const personal = register(f.t.agentService, {
      brief: "Test brief: personal errands",
      runtime: "codex",
    });
    const personalWork = asgOf(f.t.agentService, personal);
    markAssignmentDueNow(db, personalWork, "his ask");
    setSettings({
      agentService: {
        ...readSettings().agentService,
        defaultSelection: { instanceId: "elsewhere", model: "made-up-model" },
      },
    });
    onTestFinished(() => rmSync(AGENT_CHOICES, { force: true }));
    const choices = (ids: string[]) =>
      writeJson(AGENT_CHOICES, {
        at: ahead(0),
        instances: ids.map((instanceId) => ({
          driver: instanceId,
          instanceId,
          label: instanceId,
          models: [],
        })),
      });
    choices(["claudeAgent", "codex"]);
    const work = agentOf(db, f.agent);
    const errands = agentOf(db, personal);
    if (!(work && errands)) {
      throw new Error("missing agents");
    }
    await revise(f);
    expect(
      db
        .query<{ agent_id: string }, []>(
          "select distinct agent_id from turn order by agent_id"
        )
        .all()
        .map((r) => r.agent_id)
        .toSorted((x, y) => x.localeCompare(y))
    ).toEqual([f.agent, personal].toSorted((x, y) => x.localeCompare(y)));
  });
});

describe("requested-work-restart completion", () => {
  it("lets the worker finish a revision despite older questions and words", async () => {
    const f = await restart();
    await revise(f);
    expect(f.t.eventRow(f.agent, "previous")?.handed).toBe(0);
    await finishAssignmentViaTool(f.t.agentService, f.agent);
    expect(
      assignmentOf(f.t.agentService.db, f.assignment)?.closed_at
    ).not.toBeNull();
  });
  it("lets the worker submit a card while the suspended request stays queued", async () => {
    const f = await restart();
    await revise(f);
    const service = f.t.agentService;
    const id = await withAgentTools(
      service,
      f.agent,
      SUBMITS_OWNER_REQUEST,
      {},
      () => pastFirstRequest(service, on(service, f.agent))
    );
    expect(id).toStartWith("dec_");
    expect(f.t.eventRow(f.agent, "previous")?.consumed_at).toBeNull();
    expect(f.t.eventRow(f.agent, "prior-reaction")?.handed).toBe(0);
  });
  it("still refuses a finish for a new unread question", async () => {
    const f = await restart();
    await revise(f);
    askAssignment(f.t.agentService, f.assignment, "New question");
    await expect(
      finishAssignmentViaTool(f.t.agentService, f.agent)
    ).rejects.toThrow("read_assignment_question");
  });
  it("pins a new worker's task only to its original assignment", async () => {
    const t = setup();
    enable();
    const agent = await t.waiting();
    expect(t.fake.said[0]?.rules).toContain("Test brief");
    const assignment = asgOf(t.agentService, agent);
    const destination = await handOff({ t, agent, assignment });
    expect(destination).not.toBe(assignment);
    expect(openTurn(t.agentService.db, agent)?.assignment_id).toBe(destination);
    expect(t.fake.said[1]?.rules).not.toContain("Test brief");
  });
});
