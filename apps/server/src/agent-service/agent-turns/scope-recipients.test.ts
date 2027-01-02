import { afterEach, expect, spyOn, test } from "bun:test";

import { runSelectionOf } from "../../agent-service-reads/agent-selection-read";
import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { lastTurns } from "../../agent-service-reads/turn-event-reads";
import { DAY, HOUR } from "../../core/clock";
import * as logs from "../../core/log";
import { setSettings, settings } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import * as matterScope from "../../memory/matters/matter-scope";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { register } from "../assignments/assignment-writes";
import { sessionAgentFor } from "../assignments/session-agent";
import { forwardOwnerAskToAgent } from "../main-session/main-session-handed-work";
import { openEntry } from "../main-session/thread-entries";
import { startOnHisWords } from "../moves/agent-changes";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { queue, recordHandedWork } from "../store/agent-event-writes";
import { runWrite } from "../store/agent-service-writes";
import { seedOwnerTurn, setup } from "../test-support/test-agent-service";
import { runAgentTurn } from "./run-agent-turn";

// His agent choices per scope (`agentService.scopes`): a matter's work reaches only the instances its scope allows. A
// turn on an instance it leaves out is refused before the prompt, in words, never moved elsewhere; an allowed one carries
// the list to its runtime for the tasks it delegates. Made-up matter and project.

const MATTER = "matter_00000000c0a1";
const before = settings().agentService;
afterEach(() => setSettings({ agentService: before ?? null }));

/** A made-up open matter of project `made-up-shop`. */
const aShopMatter = () => {
  const at = new Date().toISOString();
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Restock the made-up shop",
    kind: "opened",
    matterId: MATTER,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|made-up-shop-1" },
    projects: ["made-up-shop"],
  });
};

test("a turn on an instance its matter's scope leaves out is refused in words before the prompt; an allowed one carries the recipients", async () => {
  const { agentService } = setup();
  aShopMatter();
  setSettings({
    agentService: {
      ...before,
      scopes: { "project:made-up-shop": { allowed: ["made-up-claude"] } },
    },
  });
  const id = register(agentService, {
    brief: "Test brief",
    matter: MATTER,
    runtime: "fake",
  });
  const a = agentOf(agentService.db, id);
  const s = assignmentOf(
    agentService.db,
    agentService.db
      .query<{ id: string }, [string]>(
        "select id from assignment where agent_id = ?"
      )
      .get(id)?.id ?? ""
  );
  if (!(a && s)) {
    throw new Error("Test: no agent");
  }
  let isDispatched = false;
  const ran = await runAgentTurn(agentService, {
    agent: a,
    assignmentId: s.id,
    cause: "deadline",
    context: { canClaim: () => true, mode: "wake", selectedEvents: [] },
    dispatch: () => {
      isDispatched = true;
      return Promise.reject(new Error("never reached"));
    },
  });
  expect(isDispatched).toBe(false);
  expect(ran).toMatchObject({ kind: "settled" });
  expect(lastTurns(agentService.db, s.id)[0]?.outcome).toBe("failed");
  expect(assignmentOf(agentService.db, s.id)?.why_not_started).toContain(
    "fake may not see work in project:made-up-shop"
  );
  // Closed with its reason, so the matter goes back to an allowed worker; never retried on this one.
  expect(assignmentOf(agentService.db, s.id)?.closed_at).toBeTruthy();

  // Allowed: the turn's runtime is handed the list, which the send guard's hook holds its delegated tasks to.
  setSettings({
    agentService: {
      ...before,
      scopes: {
        "project:made-up-shop": { allowed: ["fake", "made-up-claude"] },
      },
    },
  });
  expect(
    sessionAgentFor(agentService.db, a, {
      assignmentId: s.id,
      session: null,
    }).recipients
  ).toEqual(["fake", "made-up-claude"]);
});

test("his Start on a matter registers a worker on its scope's choice (and refuses when scope leaves out the default runtime)", () => {
  const { agentService } = setup();
  aShopMatter();
  // A worker on another instance stands: not one his scope takes.
  register(agentService, { brief: "Other", runtime: "fake" });
  const start = { action: "start" as const, matter: MATTER };
  setSettings({
    agentService: {
      ...before,
      defaultSelection: { instanceId: "fake" },
      scopes: {
        "project:made-up-shop": { allowed: ["made-up-claude"] },
      },
    },
  });
  expect(startOnHisWords(agentService, start, "Restock it")).toEqual({
    error:
      "no agent takes this matter: start a registered agent first on one of made-up-claude, which its scope allows",
  });
  setSettings({
    agentService: {
      ...before,
      scopes: {
        "project:made-up-shop": {
          selection: {
            instanceId: "made-up-claude",
            model: "made-up-model",
            options: [{ id: "effort", value: "medium" }],
          },
        },
      },
    },
  });
  const started = startOnHisWords(agentService, start, "Restock it");
  if (!("id" in started)) {
    throw new Error(started.error);
  }
  const worker = agentOf(agentService.db, started.id);
  expect(worker).toMatchObject({
    model: null,
    role: null,
    runtime: "made-up-claude",
  });
  // Its model and effort are the scope's at each turn, so a later change of his choice reaches it.
  if (!worker) {
    throw new Error("Test: no worker");
  }
  expect(runSelectionOf(worker, ["project:made-up-shop"])).toEqual({
    instanceId: "made-up-claude",
    model: "made-up-model",
    options: [{ id: "effort", value: "medium" }],
  });
  // An agent's own model stands over its scope's.
  expect(
    runSelectionOf({ ...worker, model: "its-own-model" }, [
      "project:made-up-shop",
    ]).model
  ).toBe("its-own-model");
  expect(
    agentService.db
      .query<{ said: string }, [string, string]>(
        "select said from assignment where agent_id = ? and matter_id = ?"
      )
      .get(started.id, MATTER)?.said
  ).toBe("Restock it");
});

test("his ask handed to an agent its matter's scope leaves out is refused in words, nothing opened", async () => {
  const { agentService } = setup();
  aShopMatter();
  setSettings({
    agentService: {
      ...before,
      scopes: { "project:made-up-shop": { allowed: ["made-up-claude"] } },
    },
  });
  const id = register(agentService, { brief: "Other", runtime: "fake" });
  const r = await forwardOwnerAskToAgent(
    agentService,
    id,
    "Restock it",
    seedOwnerTurn(agentService, "Restock it"),
    undefined,
    "other",
    undefined,
    MATTER
  );
  expect("error" in r && typeof r.error === "string" && r.error).toContain(
    "fake may not see work in project:made-up-shop"
  );
  expect(
    agentService.db
      .query<{ id: string }, [string]>(
        "select id from assignment where matter_id = ?"
      )
      .all(MATTER)
  ).toEqual([]);
});

/** A worker on `fake` holding the made-up shop matter, whose scope allows only `made-up-claude`. */
const aRefusedWorker = () => {
  const { agentService } = setup();
  aShopMatter();
  setSettings({
    agentService: {
      ...before,
      scopes: { "project:made-up-shop": { allowed: ["made-up-claude"] } },
    },
  });
  const id = register(agentService, {
    brief: "Test brief",
    matter: MATTER,
    runtime: "fake",
  });
  const a = agentOf(agentService.db, id);
  const s = agentService.db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ?"
    )
    .get(id);
  if (!(a && s)) {
    throw new Error("Test: no agent");
  }
  const turn = (move?: string) =>
    runAgentTurn(agentService, {
      agent: a,
      assignmentId: s.id,
      cause: "deadline",
      context: { canClaim: () => true, mode: "wake", selectedEvents: [] },
      dispatch: () => Promise.reject(new Error("never reached")),
      ...(move !== undefined && move !== "" ? { move } : {}),
    });
  return { agentService, assignment: s.id, turn };
};

test("a move's first turn its scope refuses fails without closing the assignment, so the move rolls back", async () => {
  const { agentService, assignment, turn } = aRefusedWorker();
  expect(await turn("move-made-up")).toMatchObject({ kind: "settled" });
  expect(lastTurns(agentService.db, assignment)[0]?.outcome).toBe("failed");
  expect(assignmentOf(agentService.db, assignment)?.closed_at).toBeNull();
});

test("a matter unreadable now proves no scope: its turn is rolled back, refused, and the assignment stays open and due", async () => {
  const { agentService, assignment, turn } = aRefusedWorker();
  const unreadable = spyOn(matterScope, "readScopeOfMatter").mockReturnValue([
    matterScope.UNREADABLE_SCOPE,
  ]);
  try {
    expect(await turn()).toMatchObject({ kind: "refused" });
  } finally {
    unreadable.mockRestore();
  }
  expect(lastTurns(agentService.db, assignment)).toEqual([]);
  expect(assignmentOf(agentService.db, assignment)?.closed_at).toBeNull();
});

test("each retry of a turn its unreadable matter refuses leaves a log line", async () => {
  const { turn } = aRefusedWorker();
  const unreadable = spyOn(matterScope, "readScopeOfMatter").mockReturnValue([
    matterScope.UNREADABLE_SCOPE,
  ]);
  const logged = spyOn(logs, "log");
  try {
    await turn();
    await turn();
    expect(
      logged.mock.calls.filter(
        ([, payload]) =>
          typeof payload === "object" &&
          "what" in payload &&
          payload.what === "scope.refused"
      )
    ).toHaveLength(2);
  } finally {
    unreadable.mockRestore();
    logged.mockRestore();
  }
});

test("his Start on a matter whose scopes allow no program in common says so, never an empty list", () => {
  const { agentService } = setup();
  const at = new Date().toISOString();
  const matter = "matter_00000000c0a2";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Ship the made-up shop's farm order",
    kind: "opened",
    matterId: matter,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|made-up-farm-1" },
    projects: ["made-up-shop", "made-up-farm"],
  });
  setSettings({
    agentService: {
      ...before,
      scopes: {
        "project:made-up-farm": { allowed: ["made-up-codex"] },
        "project:made-up-shop": { allowed: ["made-up-claude"] },
      },
    },
  });
  expect(
    startOnHisWords(agentService, { action: "start", matter }, "Ship it")
  ).toEqual({
    error:
      "no agent takes this matter: start a registered agent first, though its scope allows no agent program",
  });
});

test("lost-result-after-refusal: his ask handed to work its scope now refuses gets the refusal in his conversation", async () => {
  const { agentService, assignment, turn } = aRefusedWorker();
  const { db } = agentService;
  // His ask was handed to the worker and given to a begun turn before his limit left its instance out.
  const at = new Date().toISOString();
  runWrite(
    db,
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) select agent_id, id, 'event', ?1, ?1, ?1, 'ok' from assignment where id = ?2",
    [at, assignment]
  );
  const entry = openEntry(db, { words: "Restock it" });
  recordHandedWork(db, {
    ask: "ask-made-up-1",
    assignment,
    at: new Date().toISOString(),
    entry,
    kind: "other",
  });
  queue(db, ASK_TOLD, [{ assignment, eventId: "ask-made-up-1", payload: {} }]);
  runWrite(db, "update event set consumed_at = ? where event_id = ?", [
    new Date().toISOString(),
    "ask-made-up-1",
  ]);
  // A card of the worker's whose push still waits: his in the open requests, so it outlives its assignment like a delivered one.
  const row = assignmentOf(db, assignment);
  if (!row) {
    throw new Error("Test: no assignment");
  }
  const { id: card } = await submitAgentRequest(agentService, row, {
    ask: "Restock now?",
    context: "Made-up card.",
    deadline: new Date(Date.now() + 2 * DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Yes" },
      { id: "wait", label: "Wait" },
    ],
    question: "Restock now?",
    push: "none",
    recommended: "yes",
    title: "Made-up ask",
  });
  recordDelivered(card, {
    rules: ["bad moment"],
    until: new Date(Date.now() + HOUR).toISOString(),
    verdict: "hold",
  });
  expect(agentQuestionsNow().find((d) => d.id === card)?.state).toBe("open");
  expect(await turn()).toMatchObject({ kind: "settled" });
  expect(agentQuestionsNow().find((d) => d.id === card)?.state).toBe("open");
  expect(assignmentOf(db, assignment)?.closed_at).toBeTruthy();
  expect(
    db
      .query<{ answer: string }, [number]>(
        "select answer from thread_entry where follows = ?"
      )
      .get(entry)?.answer
  ).toContain("Not done: fake may not see work in project:made-up-shop");
});
