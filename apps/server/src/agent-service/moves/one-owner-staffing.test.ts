import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  activeProjectOwnerOf,
  agentChangeOf,
  agentOf,
  assignmentOf,
  MAX_ACTIVE,
  openAssignmentsOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  columnsOf,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { standingAgents } from "../../agent-service-reads/assignment-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { openWritable } from "../../core/sqlite";
import { ask } from "../../host/acts/asks";
import { readProjectAreas } from "../../memory/identity/read-truth";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { claimAgentTurn } from "../agent-turns/run-agent-turn";
import { openAssignment, register } from "../assignments/assignment-writes";
import * as replyAssignment from "../assignments/reply-assignment";
import { readWorkerBrief, roleAssignmentOf } from "../assignments/role-agents";
import { pollAnswers } from "../owner-requests/answer-poll";
import { readOwnerRequestHome } from "../owner-requests/owner-request-home";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  claimStandingWorkerForMatter,
  stopAgent,
} from "../store/agent-session-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { migrateAgentServiceStore } from "../store/store-step";
import {
  advance,
  seeding,
  setup,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import { routeMatterWakes } from "../wakes/arrival-route";
import { applyAgentChanges, startOnHisWords } from "./agent-changes";

// Lane A (plan/2027-01-02-ask-life-one-owner.md): one owner per piece of work, project owners,
// overlapping unrelated turns, serialized project turns, and v34->v35 migration. Made-up people and projects only.

const dirs: string[] = [];
const prevSettings = settings();

const must = <T>(value: T | null | undefined, label: string): T => {
  if (value === null || value === undefined) {
    throw new Error(`expected ${label}`);
  }
  return value;
};

afterEach(() => {
  setSettings({
    agentService: prevSettings.agentService ?? null,
    messaging: prevSettings.messaging,
  });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const makeEnv = () => {
  const env = setup();
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "fake" },
    },
    messaging: { agentReplies: false },
  });
  return env;
};

const openMatter = (
  id: string,
  title: string,
  over: {
    matterKey?: string;
    origin?: "ask" | "inferred";
    people?: string[];
    primary?: { at: string; by?: string; ref: string };
    projects?: string[];
  } = {}
) => {
  const at = clock().toISOString();
  appendMatterEvent(
    {
      at,
      by: "owner",
      goal: title,
      kind: "opened",
      matterId: id,
      origin: over.origin ?? "ask",
      people: over.people ?? [],
      primary: over.primary ?? { at, ref: `msg:whatsapp|${id}` },
      projects: over.projects ?? [],
      title,
      ...(over.matterKey !== undefined ? { matterKey: over.matterKey } : {}),
    },
    { file: MATTER_LOG }
  );
};

const M_U1 = "matter_000000000001";
const M_U2 = "matter_000000000002";
const M_B1 = "matter_000000000003";
const M_B2 = "matter_000000000004";
const M_CARD = "matter_000000000005";
const M_DIRECT = "matter_000000000006";
const M_REPLY = "matter_000000000007";
const M_STRANGER = "matter_000000000008";
const M_HELD = "matter_000000000009";
const M_PROJ = "matter_00000000000a";
const M_OTHER = "matter_00000000000b";
const M_FREE = "matter_00000000000c";

describe("one-owner staffing: every input class and lifecycle rule", () => {
  test("two unrelated matters get separate workers whose turns overlap", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    openMatter(M_U1, "Fix leaking pipe");
    openMatter(M_U2, "Renew passport");

    const c1 = must(
      claimStandingWorkerForMatter(db, M_U1, {
        name: "Fix leaking pipe",
        openedBy: "owner",
        projects: [],
        scope: [],
        workerBrief: readWorkerBrief,
      }),
      "c1"
    );
    const c2 = must(
      claimStandingWorkerForMatter(db, M_U2, {
        name: "Renew passport",
        openedBy: "owner",
        projects: [],
        scope: [],
        workerBrief: readWorkerBrief,
      }),
      "c2"
    );

    expect(c1.agentId).not.toBe(c2.agentId);
    expect(agentOf(db, c1.agentId)?.name).toBe("Fix leaking pipe");
    expect(agentOf(db, c2.agentId)?.name).toBe("Renew passport");

    const t1 = claimAgentTurn(db, {
      agent: must(agentOf(db, c1.agentId), "agent1"),
      assignmentId: c1.assignmentId,
      cause: "event",
    });
    const t2 = claimAgentTurn(db, {
      agent: must(agentOf(db, c2.agentId), "agent2"),
      assignmentId: c2.assignmentId,
      cause: "event",
    });
    expect(t1).not.toBeNull();
    expect(t2).not.toBeNull();
    expect(openTurn(db, c1.agentId)?.id).toBe(must(t1, "t1"));
    expect(openTurn(db, c2.agentId)?.id).toBe(must(t2, "t2"));
  });

  test("two matters of one owned project route to the project owner and never overlap; owner survives last matter closing", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const ownerId = register(agentService, {
      brief: "Own the bakery project",
      name: "Bakery Owner",
      project: "bakery",
      runtime: "fake",
    });
    // Close the owner's initial own assignment: owner must survive idle.
    const ownId = must(openAssignmentsOf(db, ownerId)[0], "own").id;
    closeOpenAssignment(db, ownId, { outcome: "ready" });
    expect(agentOf(db, ownerId)?.status).toBe("active");
    expect(activeProjectOwnerOf(db, "bakery")).toBe(ownerId);

    const c1 = must(
      claimStandingWorkerForMatter(db, M_B1, {
        name: "Order flour",
        openedBy: "owner",
        projects: ["bakery"],
        scope: ["project:bakery"],
        workerBrief: readWorkerBrief,
      }),
      "c1"
    );
    const c2 = must(
      claimStandingWorkerForMatter(db, M_B2, {
        name: "Fix oven timer",
        openedBy: "owner",
        projects: ["bakery"],
        scope: ["project:bakery"],
        workerBrief: readWorkerBrief,
      }),
      "c2"
    );

    expect(c1.agentId).toBe(ownerId);
    expect(c2.agentId).toBe(ownerId);

    // One turn at a time on the project owner: second claim cannot overlap the first.
    const ownerRow = must(agentOf(db, ownerId), "ownerRow");
    const t1 = claimAgentTurn(db, {
      agent: ownerRow,
      assignmentId: c1.assignmentId,
      cause: "event",
    });
    const t2 = claimAgentTurn(db, {
      agent: ownerRow,
      assignmentId: c2.assignmentId,
      cause: "event",
    });
    expect(t1).not.toBeNull();
    expect(t2).toBeNull();

    // Closing both matters leaves the project owner active.
    closeOpenAssignment(db, c1.assignmentId, { outcome: "done" });
    closeOpenAssignment(db, c2.assignmentId, { outcome: "done" });
    expect(agentOf(db, ownerId)?.status).toBe("active");

    // Starting an owner for a project that already has an active owner returns that owner.
    const secondStart = startOnHisWords(
      agentService,
      { action: "start", project: "bakery" },
      "Also own bakery"
    );
    expect(secondStart).toEqual({ id: ownerId });
  });

  test("ordinary worker ends when its last assignment closes or its first turn fails before beginning", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;

    const c1 = must(
      claimStandingWorkerForMatter(db, "matter_ord1", {
        name: "Book dentist",
        openedBy: "owner",
        projects: [],
        scope: [],
        workerBrief: readWorkerBrief,
      }),
      "c1"
    );
    closeOpenAssignment(db, c1.assignmentId, { outcome: "done" });
    expect(agentOf(db, c1.agentId)?.status).toBe("ended");

    // Failed first turn closes with whyNotStarted and ends the new worker.
    const c2 = must(
      claimStandingWorkerForMatter(db, "matter_ord2", {
        name: "Call plumber",
        openedBy: "owner",
        projects: [],
        scope: [],
        workerBrief: readWorkerBrief,
      }),
      "c2"
    );
    closeOpenAssignment(db, c2.assignmentId, {
      outcome: null,
      whyNotStarted: "runtime unavailable",
    });
    expect(agentOf(db, c2.agentId)?.status).toBe("ended");
  });

  test("last worker active is reused; stopped or ended last worker, stopped owner, two owned projects, and scope refusal behave as specified", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;

    // Active last worker reused on a new assignment for the same matter.
    const w1 = register(agentService, {
      brief: "Keep working",
      runtime: "fake",
    });
    const asg1 = openAssignment(agentService, w1, {
      matter: "matter_lw",
      openedBy: "owner",
    });
    closeOpenAssignment(db, asg1, { outcome: "done" });
    // w1 still has its own assignment open, so w1 is still active.
    expect(agentOf(db, w1)?.status).toBe("active");
    const reused = must(
      claimStandingWorkerForMatter(db, "matter_lw", {
        openedBy: "owner",
        projects: [],
        scope: [],
        workerBrief: readWorkerBrief,
      }),
      "reused"
    );
    expect(reused.agentId).toBe(w1);

    // Stopped last worker -> spawns a new worker.
    closeOpenAssignment(db, reused.assignmentId, { outcome: "done" });
    stopAgent(db, w1, clock().toISOString());
    const afterStop = claimStandingWorkerForMatter(db, "matter_lw", {
      openedBy: "owner",
      projects: [],
      scope: [],
      workerBrief: readWorkerBrief,
    });
    expect(afterStop?.agentId).not.toBe(w1);

    // Stopped project owner -> spawns a new worker.
    const stoppedOwner = register(agentService, {
      brief: "Own garden",
      project: "garden",
      runtime: "fake",
    });
    stopAgent(db, stoppedOwner, clock().toISOString());
    const gardenClaim = claimStandingWorkerForMatter(db, "matter_g1", {
      openedBy: "owner",
      projects: ["garden"],
      scope: ["project:garden"],
      workerBrief: readWorkerBrief,
    });
    expect(gardenClaim?.agentId).not.toBe(stoppedOwner);

    // Two actively owned projects -> spawns a new worker.
    const ownerA = register(agentService, {
      brief: "Own alpha",
      project: "alpha",
      runtime: "fake",
    });
    const ownerB = register(agentService, {
      brief: "Own beta",
      project: "beta",
      runtime: "fake",
    });
    const bothClaim = claimStandingWorkerForMatter(db, "matter_ab", {
      openedBy: "owner",
      projects: ["alpha", "beta"],
      scope: [],
      workerBrief: readWorkerBrief,
    });
    expect(bothClaim?.agentId).not.toBe(ownerA);
    expect(bothClaim?.agentId).not.toBe(ownerB);

    // Scope refusal -> returns undefined and registers no empty agent.
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "fake" },
        scopes: { "project:restricted": { allowed: ["other-runtime"] } },
      },
    });
    const beforeCount = standingAgents(db).length;
    const refused = claimStandingWorkerForMatter(db, "matter_res", {
      openedBy: "owner",
      projects: ["restricted"],
      scope: ["project:restricted"],
      workerBrief: readWorkerBrief,
    });
    expect(refused).toBeUndefined();
    expect(standingAgents(db).length).toBe(beforeCount);
  });

  test("cap reached (MAX_ACTIVE = 200): picks the scope-allowed worker with the fewest open assignments", () => {
    expect(MAX_ACTIVE).toBe(200);
    const standing = [
      {
        id: "agt_busy",
        name: "Busy",
        openAssignments: 4,
        role: null,
        runtime: "fake",
      },
      {
        id: "agt_light",
        name: "Light",
        openAssignments: 1,
        role: null,
        runtime: "fake",
      },
      {
        id: "agt_other",
        name: "Other",
        openAssignments: 0,
        role: null,
        runtime: "other",
      },
    ] as const;
    expect(
      selectWorkerOf(standing)({
        allowed: ["fake"],
        atCap: true,
        defaultRuntime: "fake",
      })
    ).toEqual({ agent: standing[1], kind: "existing" });
  });

  test("a matter that moves to another project goes to that project's owner, and one with no project stays with its last worker", () => {
    const owner = (id: string, project: string | null) => ({
      id,
      name: id,
      project,
      role: null,
      runtime: "fake",
    });
    const standing = [
      owner("agt_shop", "shop"),
      owner("agt_app", "app"),
      owner("agt_plain", null),
    ];
    const pick = (lastWorker: string, projects: string[]) => {
      const c = selectWorkerOf(standing)({
        defaultRuntime: "fake",
        lastWorker,
        projects,
      });
      return c.kind === "existing" ? c.agent.id : c.kind;
    };
    expect(pick("agt_shop", ["app"])).toBe("agt_app");
    expect(pick("agt_shop", ["unowned"])).toBe("new");
    expect(pick("agt_shop", ["app", "shop"])).toBe("agt_shop");
    expect(pick("agt_shop", [])).toBe("agt_shop");
    expect(pick("agt_plain", ["app"])).toBe("agt_plain");
  });

  test("a project owner never starts itself, and another agent's start still reaches it", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const start = (said: string, startedBy?: string) =>
      startOnHisWords(
        agentService,
        { action: "start", project: "bakery" },
        said,
        { askId: "entry_0000000000c1", startedBy }
      );
    const first = start("Look after the bakery");
    const owner = "id" in first ? first.id : first.error;
    const before = openAssignmentsOf(db, owner);
    expect(start("Order the flour", owner)).toEqual({
      error: "you already own this project",
    });
    expect(openAssignmentsOf(db, owner)).toEqual(before);
    expect(start("Order the flour", "agt_0000000000ff")).toEqual({ id: owner });
  });

  test("a project's owner starts on the runtime his choice for that project names, never one it leaves out", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "other" },
        scopes: {
          "project:bakery": {
            allowed: ["fake"],
            selection: { instanceId: "fake" },
          },
          "project:orchard": { allowed: ["fake"] },
        },
      },
    });
    const started = startOnHisWords(
      agentService,
      { action: "start", project: "bakery" },
      "Look after the bakery"
    );
    const owner = "id" in started ? started.id : started.error;
    expect(agentOf(db, owner)?.runtime).toBe("fake");
    const claim = claimStandingWorkerForMatter(db, M_B1, {
      openedBy: "owner",
      projects: ["bakery"],
      scope: ["project:bakery"],
      workerBrief: readWorkerBrief,
    });
    expect(claim?.agentId).toBe(owner);

    const before = standingAgents(db).length;
    expect(
      startOnHisWords(
        agentService,
        { action: "start", project: "orchard" },
        "Look after the orchard"
      )
    ).toHaveProperty("error");
    expect(standingAgents(db)).toHaveLength(before);
  });

  test("his ask for a project's owner runs on its area's choice, even while the default can't run", async () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const project = join(OWNER_DATA_DIR, "truth", "projects", "kiosk.md");
    mkdirSync(dirname(project), { recursive: true });
    writeFileSync(
      project,
      "---\nid: kiosk\nname: Kiosk\nschemaVersion: 1\narea: market\nstatus: waiting\n---\n\nA made-up kiosk.\n"
    );
    try {
      expect(readProjectAreas().get("kiosk")).toBe("market");
      setSettings({
        agentService: {
          defaultSelection: { instanceId: "not-installed" },
          scopes: { "area:market": { selection: { instanceId: "fake" } } },
        },
      });
      const { id } = ask(
        {
          at: clock().toISOString(),
          quote: "Look after the kiosk",
          ref: "test:kiosk-owner",
        },
        {
          agent: AGENT_SERVICE_ID,
          agentChange: { action: "start", project: "kiosk" },
          confidence: "high",
        },
        "connector",
        "test"
      );
      await applyAgentChanges(agentService);
      expect(agentChangeOf(db, id)?.error).toBeNull();
      const owner = must(activeProjectOwnerOf(db, "kiosk"), "owner");
      expect(agentOf(db, owner)?.runtime).toBe("fake");
    } finally {
      rmSync(project, { force: true });
    }
  });

  test("one sentence starts an owner for each project it names, and new words reach an owner whose first assignment closed", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const words = "Keep one agent on the bakery and one on the orchard";
    const start = (project: string, said: string, askId: string) => {
      const r = startOnHisWords(
        agentService,
        { action: "start", project },
        said,
        {
          askId,
        }
      );
      return "id" in r ? r.id : r.error;
    };
    const bakery = start("bakery", words, "entry_0000000000a1");
    const orchard = start("orchard", words, "entry_0000000000a2");
    expect(orchard).not.toBe(bakery);
    expect(activeProjectOwnerOf(db, "orchard")).toBe(orchard);

    closeOpenAssignment(db, must(openAssignmentsOf(db, bakery)[0], "own").id, {
      outcome: "ready",
    });
    expect(openAssignmentsOf(db, bakery)).toHaveLength(0);
    expect(start("bakery", "Also order the flour", "entry_0000000000a3")).toBe(
      bakery
    );
    expect(openAssignmentsOf(db, bakery)).toHaveLength(1);
  });

  test("a project owner whose first turn never begins ends and frees the project; one that has worked stays", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const start = (askId: string) => {
      const r = startOnHisWords(
        agentService,
        { action: "start", project: "bakery" },
        "Look after the bakery",
        { askId }
      );
      return "id" in r ? r.id : r.error;
    };
    const failFirstTurn = (agent: string) =>
      closeOpenAssignment(db, must(openAssignmentsOf(db, agent)[0], "own").id, {
        outcome: null,
        whyNotStarted: "runtime unavailable",
      });
    const broken = start("entry_0000000000b1");
    failFirstTurn(broken);
    expect(agentOf(db, broken)?.status).toBe("ended");
    expect(activeProjectOwnerOf(db, "bakery")).toBeUndefined();

    const working = start("entry_0000000000b2");
    expect(working).not.toBe(broken);
    const own = must(openAssignmentsOf(db, working)[0], "own");
    const turn = must(
      claimAgentTurn(db, {
        agent: must(agentOf(db, working), "agent"),
        assignmentId: own.id,
        cause: "event",
      }),
      "turn"
    );
    seeding(db).run("update turn set begun_at = started_at where id = ?", [
      turn,
    ]);
    failFirstTurn(working);
    expect(activeProjectOwnerOf(db, "bakery")).toBe(working);
  });

  test("a start whose chosen worker can't run is refused and opens nothing", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const ownerId = register(agentService, {
      brief: "Own bakery",
      project: "bakery",
      runtime: "fake",
    });
    const before = openAssignmentsOf(db, ownerId).length;
    expect(
      startOnHisWords(
        agentService,
        { action: "start", matter: M_B1 },
        "Order flour",
        {
          cannotRun: { agent: ownerId, why: "signed out" },
          matterStaffing: { projects: ["bakery"], scope: [] },
          taker: ownerId,
        }
      )
    ).toEqual({ error: "signed out" });
    expect(openAssignmentsOf(db, ownerId)).toHaveLength(before);
  });

  test("words told to an ended agent start a new worker, never the oldest active worker", () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const oldest = register(agentService, {
      brief: "Oldest worker",
      runtime: "fake",
    });
    const placed = roleAssignmentOf(
      agentService,
      "worker",
      undefined,
      undefined
    );
    const assignmentId = "assignment" in placed ? placed.assignment : "";
    expect(assignmentId).not.toBe("");
    expect(assignmentOf(db, assignmentId)?.agent_id).not.toBe(oldest);
  });

  test("card answer claims a new worker for an unheld matter, and an already-heard answer leaves no empty agent", async () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    openMatter(M_CARD, "Confirm delivery");
    const submitted = await submitOwnerRequest(AGENT_SERVICE_ID, {
      context: "The courier asked to confirm delivery.",
      deadline: new Date(clock().getTime() + 3_600_000).toISOString(),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Confirm?",
      subject: M_CARD,
      title: "Confirm delivery",
    });
    await pollAnswers(agentService);
    advance(1000);
    await answerSubmittedRequest(submitted.id, ["yes"]);
    advance(1000);

    await pollAnswers(agentService);
    const workers = standingAgents(db);
    expect(workers).toHaveLength(1);
    const claimedWorker = must(workers[0], "claimedWorker");
    expect(claimedWorker.name).toBe("Confirm delivery");
    const claimedAsg = must(
      openAssignmentsOf(db, claimedWorker.id)[0],
      "claimedAsg"
    );
    expect(claimedAsg.matter_id).toBe(M_CARD);

    // If the worker closes and the same answer is polled again, no empty new worker is spawned.
    closeOpenAssignment(db, claimedAsg.id, { outcome: "done" });
    expect(standingAgents(db)).toHaveLength(0);
    await pollAnswers(agentService);
    expect(standingAgents(db)).toHaveLength(0);
  });

  test("standing ask (direct), reply matter (Draft my replies), and stranger's message (read-only) preserve today's authorization and power", async () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const at = clock().toISOString();
    const people = {
      isKnownToHim: (id: string) => id === "person:alex" || id === "alex",
      isKnownWriter: (by: string) => by === "whatsapp:+15550101",
    };

    // 1. Standing ask (`direct`) under requests-only spawns a new worker.
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "fake" },
        requestedWorkSince: "2026-01-01T00:00:00.000Z",
      },
      messaging: { agentReplies: true },
    });
    appendOwnerInstruction({
      effect: "direct",
      said: "Answer Alex directly",
      scope: "person:alex",
      text: "Answer Alex directly",
    });
    openMatter(M_DIRECT, "Alex invoice", {
      origin: "inferred",
      people: ["person:alex"],
    });
    const directRes = routeMatterWakes(
      agentService,
      [
        {
          at,
          eventId: `${M_DIRECT}:news:m1`,
          matter: M_DIRECT,
          source: {
            at,
            channel: "whatsapp",
            sender: "person:alex",
            sourceRef: "msg:whatsapp|direct-1",
          },
          why: "news",
        },
      ],
      { isOwnerHolding: () => false, matterNow: (id) => id, people }
    );
    expect(directRes.queued).toHaveLength(1);
    expect(standingAgents(db).some((a) => a.name === "Alex invoice")).toBe(
      true
    );

    // 2. Reply matter with Draft my replies on spawns a new worker; stranger's message stays read-only.
    openMatter(M_REPLY, "Reply to unknown sender", {
      matterKey: "reply:whatsapp|stranger-chat",
      origin: "inferred",
      people: [],
      primary: {
        at,
        by: "whatsapp:+15559999",
        ref: "msg:whatsapp|stranger-1",
      },
    });
    const askedReply = spyOn(
      replyAssignment,
      "isAskedReplyOf"
    ).mockImplementation((m) => m.id === M_REPLY);
    try {
      const replyRes = routeMatterWakes(
        agentService,
        [
          {
            at,
            eventId: `${M_REPLY}:news:s1`,
            matter: M_REPLY,
            source: {
              at,
              channel: "whatsapp",
              sourceRef: "msg:whatsapp|stranger-1",
            },
            why: "news",
          },
        ],
        { isOwnerHolding: () => false, matterNow: (id) => id, people }
      );
      expect(replyRes.queued).toHaveLength(1);
    } finally {
      askedReply.mockRestore();
    }
    const replyWorker = must(
      standingAgents(db).find((a) => a.name === "Reply to unknown sender"),
      "replyWorker"
    );
    const replyAsg = must(openAssignmentsOf(db, replyWorker.id)[0], "replyAsg");
    expect(await readAssignmentPower(db, replyAsg)).toBe("reads");

    // 3. Unauthorized stranger non-reply matter spawns no worker at all.
    const countBefore = standingAgents(db).length;
    openMatter(M_STRANGER, "Random cold email", {
      origin: "inferred",
      people: [],
    });
    const unauth = routeMatterWakes(
      agentService,
      [
        {
          at,
          eventId: `${M_STRANGER}:news:u1`,
          matter: M_STRANGER,
          source: { at, channel: "mail", sourceRef: "mail|cold-1" },
          why: "news",
        },
      ],
      { isOwnerHolding: () => false, matterNow: (id) => id, people }
    );
    expect(unauth.queued).toHaveLength(0);
    expect(standingAgents(db).length).toBe(countBefore);
  });

  test("owner-request-home allows held, last-worked, project-owned, or unheld matters and refuses another agent's matter", async () => {
    const { agentService } = makeEnv();
    const { db } = agentService;
    const ownerId = register(agentService, {
      brief: "Own bakery",
      project: "bakery",
      runtime: "fake",
    });
    const otherId = register(agentService, {
      brief: "Other worker",
      runtime: "fake",
    });
    const ownerAsg = openAssignment(agentService, ownerId, {
      matter: M_HELD,
      openedBy: "owner",
    });
    const otherAsg = openAssignment(agentService, otherId, {
      matter: M_OTHER,
      openedBy: "owner",
    });
    expect(otherAsg).toBeTruthy();

    await withBook(
      [
        toDo("obs_000000000001", "Bake bread"),
        toDo("obs_000000000002", "Buy yeast"),
        toDo("obs_000000000003", "Pay rent"),
        toDo("obs_000000000004", "Water plants"),
      ],
      [
        { id: M_HELD, projects: ["bakery"], steps: ["obs_000000000001"] },
        { id: M_PROJ, projects: ["bakery"], steps: ["obs_000000000002"] },
        { id: M_OTHER, projects: [], steps: ["obs_000000000003"] },
        { id: M_FREE, projects: [], steps: ["obs_000000000004"] },
      ],
      async () => {
        const s = must(assignmentOf(db, ownerAsg), "ownerAsg");
        // Project-owned unheld matter is allowed even from a sibling matter assignment.
        const projRes = await readOwnerRequestHome(db, s, M_PROJ);
        expect(projRes.matter).toBe(M_PROJ);
        // One nobody holds: from the agent's own assignment, never from another matter's.
        const own = must(
          openAssignmentsOf(db, ownerId).find((a) => a.matter_id === null),
          "own"
        );
        const free = await readOwnerRequestHome(db, own, M_FREE);
        expect(free.matter).toBe(M_FREE);
        await expect(readOwnerRequestHome(db, s, M_FREE)).rejects.toThrow(
          "not on a matter you hold"
        );
        // Matter held by another agent stays refused.
        await expect(readOwnerRequestHome(db, s, M_OTHER)).rejects.toThrow(
          "not on a matter you hold"
        );
      }
    );
  });

  test("an old v34 store without agent.project migrates cleanly to current STORE_VERSION", () => {
    const dir = mkdtempSync(join(tmpdir(), "life-v34-project-"));
    dirs.push(dir);
    const path = join(dir, "agent-service.sqlite");
    const fresh = openAgentServiceStore(path);
    fresh.close();

    // Downgrade to v34 shape: drop index and column, seed an existing active agent, stamp v34.
    const raw = openWritable(path, 5000, { strict: true });
    raw.run("drop index if exists one_agent_per_project");
    raw.run("alter table agent drop column project");
    raw.run(
      "insert into agent (id, brief, runtime, folder, status, created_at) values ('agt_old000000001', 'Old brief', 'fake', '/tmp', 'active', '2026-12-30T00:00:00.000Z')"
    );
    raw.run(`pragma user_version = ${STORE_VERSION - 1}`);
    raw.close();

    const migrated = migrateAgentServiceStore(path, dir);
    expect(migrated).toEqual({
      fromVersion: STORE_VERSION - 1,
      migrated: true,
      version: STORE_VERSION,
    });

    const reopened = openAgentServiceStore(path);
    try {
      expect(storeVersionOf(reopened)).toBe(STORE_VERSION);
      expect(columnsOf(reopened).get("agent")?.split(",")).toContain("project");
      expect(agentOf(reopened, "agt_old000000001")?.project).toBeNull();
    } finally {
      reopened.close();
    }
  });
});
