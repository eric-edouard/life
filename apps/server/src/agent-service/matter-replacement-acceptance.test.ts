import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  agentOf,
  assignmentOf,
} from "../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../agent-service-reads/assignment-reads";
import { queuedEvents } from "../agent-service-reads/turn-event-reads";
import { clock, HOUR, iso, MIN } from "../core/clock";
import { writeJson } from "../core/files";
import { LIFE_STATE_DIR } from "../core/paths";
import { NO_DELETIONS } from "../memory/corrections/deletions";
import { renderMatterDocument } from "../memory/matters/matter-document";
import {
  readMatterById,
  readUnmergedMatters,
} from "../memory/matters/matter-index-reads";
import { isMatterAuthorizedForUnattendedWork } from "../memory/matters/matter-subject";
import { appendMatterEvent } from "../memory/matters/matter-writer";
import { recordDoneSeenIfOpen } from "../memory/needs-owner/answer-owner-request";
import { answerSubmittedRequest } from "../memory/needs-owner/answer-submitted-request";
import { recordDelivered } from "../memory/owner-requests/record-delivered";
import { agentQuestionsNow } from "../memory/owner-requests/submitted-requests";
import { CORRECTIONS, MATTER_LOG } from "../memory/store/memory-paths";
import { tick } from "./agent-service-cycle";
import {
  clearEndedAssignmentWork,
  endAssignment,
  openAssignment,
  register,
  replaceMatterWorkNotes,
} from "./assignments/assignment-writes";
import { resumedRecordOf } from "./assignments/packet-records";
import { pollAnswers } from "./owner-requests/answer-poll";
import {
  submitAgentRequest,
  withdrawOpenRequests,
  withdrawOrphanedRequests,
} from "./owner-requests/owner-request-asks";
import { agentToolRequestHandler } from "./registered-agent-tools/agent-tool-server";
import {
  agentToolConnectionOf,
  issueTurnCredential,
  revokeTurnCredential,
  verifyTurnCredential,
} from "./runtimes/session-tool-credentials";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore, writing } from "./store/agent-service-writes";
import { enable } from "./test-support/requested-controls-fixture";
import { advance, on, seeding, setup } from "./test-support/test-agent-service";

const AT = "2026-12-12T10:00:00.000Z";
const LATER = "2026-12-12T11:00:00.000Z";
const TURN_ONE = 101;
const TURN_TWO = 102;
const TURN_THREE = 103;
const dirs: string[] = [];

const seedMatterWithBodyAndNote = (log: string, id: string): void => {
  appendMatterEvent(
    {
      at: AT,
      body: "Initial draft body v1",
      by: "code",
      goal: "Sink repaired",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at: AT, ref: "msg:whatsapp|sink-1" },
      projects: [],
      title: "Repair sink",
    },
    { file: log }
  );
  appendMatterEvent(
    {
      at: LATER,
      body: "Revised body v2 with deleted-source fact",
      by: "code",
      kind: "revised",
      matterId: id,
      refs: [{ at: LATER, ref: "msg:whatsapp|deleted-fact" }],
    },
    { file: log }
  );
  appendMatterEvent(
    {
      at: LATER,
      by: "owner",
      kind: "owner_note",
      matterId: id,
      text: "Owner prefers Friday morning slot.",
    },
    { file: log }
  );
};

const HTTP_UNAUTHORIZED = 401;
const DATA_PREFIX_LEN = 5;

interface McpToolCallResult {
  content: { text: string }[];
  isError: boolean;
}

const McpToolCallResultSchema = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean(),
});

const parseMcpResult = (body: string): McpToolCallResult | undefined => {
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  const parsed = z
    .object({ result: McpToolCallResultSchema.optional() })
    .parse(
      JSON.parse(
        typeof data === "string" && data !== ""
          ? data.slice(DATA_PREFIX_LEN)
          : body
      )
    );
  return parsed.result;
};

const callMcpTool = async (params: {
  args: object;
  handle: ReturnType<typeof agentToolRequestHandler>;
  id: string;
  key: string;
  name: string;
}): Promise<{
  result: McpToolCallResult | undefined;
  status: number;
  text: string | undefined;
}> => {
  const res = await params.handle(
    new Request(`http://127.0.0.1/mcp/${params.id}`, {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: params.args, name: params.name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${params.key}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const result = res.ok ? parseMcpResult(await res.text()) : undefined;
  return { result, status: res.status, text: result?.content[0]?.text };
};

const seedTurnGrant = (
  s: ReturnType<typeof setup>,
  info: { agentId: string; assignmentId: string; matterId: string }
): ReturnType<typeof issueTurnCredential> => {
  const row = seeding(s.agentService.db).run(
    "insert into turn (agent_id, assignment_id, matter_id, cause, started_at) values (?, ?, ?, 'first turn', ?)",
    [info.agentId, info.assignmentId, info.matterId, clock().toISOString()]
  );
  return issueTurnCredential(s.agentService.db, {
    power: "full",
    agentId: info.agentId,
    assignmentId: info.assignmentId,
    subjectId: info.matterId,
    turnId: Number(row.lastInsertRowid),
  });
};

const seedSubjectSwitch = (
  s: ReturnType<typeof setup>,
  id: string
): {
  asgB: string;
  grantA: ReturnType<typeof issueTurnCredential>;
  grantB: ReturnType<typeof issueTurnCredential>;
} => {
  const asgA = on(s.agentService, id).id;
  seeding(s.agentService.db).run(
    "update assignment set matter_id = ? where id = ?",
    ["matter_00000000aa01", asgA]
  );
  const grantA = seedTurnGrant(s, {
    agentId: id,
    assignmentId: asgA,
    matterId: "matter_00000000aa01",
  });
  seeding(s.agentService.db).run("update turn set ended_at = ? where id = ?", [
    clock().toISOString(),
    grantA.turnId,
  ]);
  seeding(s.agentService.db).run(
    "update assignment set closed_at = ? where id = ?",
    [clock().toISOString(), asgA]
  );
  revokeTurnCredential(s.agentService.db, grantA.turnId);
  const asgB = openAssignment(s.agentService, id, {
    matter: "matter_00000000bb02",
    openedBy: "owner",
  });
  const grantB = seedTurnGrant(s, {
    agentId: id,
    assignmentId: asgB,
    matterId: "matter_00000000bb02",
  });
  return { asgB, grantA, grantB };
};

const seedUnassignedWatchMatters = (
  eligibleId: string,
  strangerId: string,
  nowIso: string
): void => {
  const open = (
    matterId: string,
    origin: "ask" | "inferred",
    people: string[]
  ): void => {
    appendMatterEvent({
      at: nowIso,
      by: origin === "ask" ? "owner" : "model",
      goal: origin === "ask" ? "Confirm plumber appointment" : "Stranger offer",
      kind: "opened",
      matterId,
      origin,
      people,
      primary: { at: nowIso, ref: `msg:whatsapp|${matterId}` },
      projects: [],
    });
  };
  open(eligibleId, "ask", []);
  open(strangerId, "inferred", ["person:stranger-unlisted"]);
  appendMatterEvent({
    at: nowIso,
    by: "code",
    kind: "watch",
    matterId: eligibleId,
    watch: {
      ends: false,
      expects: "Plumber confirms time",
      triggers: [{ chat: "chat-plumber" }],
    },
  });
  const wakeOf = (
    matter: string,
    replyId: string
  ): {
    at: string;
    eventId: string;
    matter: string;
    source: { at: string; channel: string; sourceRef: string };
    why: "watch";
  } => ({
    at: nowIso,
    eventId: `${matter}:watch:msg:whatsapp|${replyId}`,
    matter,
    source: {
      at: nowIso,
      channel: "whatsapp",
      sourceRef: `msg:whatsapp|${replyId}`,
    },
    why: "watch",
  });
  writeJson(join(LIFE_STATE_DIR, "watch", "matter-waits.json"), {
    cursor: undefined,
    wakes: [
      wakeOf(eligibleId, "plumber-reply"),
      wakeOf(strangerId, "stranger-reply"),
    ],
  });
};

const setupDurableMatterCard = async (
  s: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  asgId: string;
  cardId: string;
  row: NonNullable<ReturnType<typeof assignmentOf>>;
  worker: string;
}> => {
  seedMatterWithBodyAndNote(MATTER_LOG, matterId);
  const worker = await s.waiting();
  const asgId = openAssignment(s.agentService, worker, {
    matter: matterId,
    openedBy: "owner",
  });
  const row = assignmentOf(s.agentService.db, asgId);
  if (!row) {
    throw new Error("expected open assignment row");
  }
  const submitted = await submitAgentRequest(s.agentService, row, {
    ask: "Book the Friday slot",
    context: "Plumber offered Friday morning.",
    deadline: iso(clock().getTime() + HOUR),
    options: [
      { id: "book", label: "Book Friday" },
      { id: "skip", label: "Skip" },
    ],
    question: "Book the Friday morning repair slot?",
    push: "none",
    recommended: "book",
    subject: matterId,
    title: "Confirm repair slot",
  });
  recordDelivered(
    submitted.id,
    { rules: ["test"], verdict: "deliver" },
    clock()
  );
  return { asgId, cardId: submitted.id, row, worker };
};

const setupResumedMatterDoc = async (
  s: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  resumed: string;
}> => {
  seedMatterWithBodyAndNote(MATTER_LOG, matterId);
  const worker = await s.waiting();
  const row = assignmentOf(
    s.agentService.db,
    openAssignment(s.agentService, worker, {
      matter: matterId,
      openedBy: "owner",
    })
  );
  const agt = agentOf(s.agentService.db, worker);
  if (!(row && agt)) {
    throw new Error("expected assignment and agent");
  }
  replaceMatterWorkNotes(
    s.agentService,
    row,
    "Working prose from deleted-source fact"
  );
  await Bun.write(
    CORRECTIONS,
    `${JSON.stringify({ at: LATER, kind: "deleted", refs: ["msg:whatsapp|deleted-fact"], said: "Forget that message", schemaVersion: 1, withSources: true })}\n`
  );
  const resumed = await resumedRecordOf(s.agentService, {
    a: agt,
    isOwn: false,
    move: undefined,
    s: row,
    session: agt.session ?? "sess_1",
    turn: TURN_ONE,
  });
  return {
    resumed: resumed ?? "",
  };
};

const setupHeldMatterCard = async (
  s: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  cardId: string;
  row: NonNullable<ReturnType<typeof assignmentOf>>;
}> => {
  seedMatterWithBodyAndNote(MATTER_LOG, matterId);
  const worker = await s.waiting();
  const row = assignmentOf(
    s.agentService.db,
    openAssignment(s.agentService, worker, {
      matter: matterId,
      openedBy: "owner",
    })
  );
  if (!row) {
    throw new Error("expected open assignment row");
  }
  const submitted = await submitAgentRequest(s.agentService, row, {
    ask: "Confirm delivery window",
    context: "Vendor asked for a window.",
    deadline: iso(clock().getTime() + HOUR),
    options: [
      { id: "am", label: "Morning" },
      { id: "pm", label: "Afternoon" },
    ],
    question: "Pick a delivery window?",
    push: "none",
    recommended: "am",
    subject: matterId,
    title: "Delivery window",
  });
  recordDelivered(
    submitted.id,
    { rules: ["test"], until: iso(clock().getTime() + HOUR), verdict: "hold" },
    clock()
  );
  return { cardId: submitted.id, row };
};

const setupSoleWorkerMatterCard = async (
  s: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  cardId: string;
  row: NonNullable<ReturnType<typeof assignmentOf>>;
}> => {
  seedMatterWithBodyAndNote(MATTER_LOG, matterId);
  const sole = register(s.agentService, {
    brief: "Test brief: sole worker",
    folder: s.dir,
    matter: matterId,
    runtime: "fake",
  });
  const row = on(s.agentService, sole);
  const submitted = await submitAgentRequest(s.agentService, row, {
    ask: "Approve quote",
    context: "Plumber sent quote.",
    deadline: iso(clock().getTime() + HOUR),
    options: [
      { id: "yes", label: "Approve" },
      { id: "no", label: "Decline" },
    ],
    question: "Approve the repair quote?",
    push: "none",
    recommended: "yes",
    subject: matterId,
    title: "Approve quote",
  });
  recordDelivered(
    submitted.id,
    { rules: ["test"], verdict: "deliver" },
    clock()
  );
  return { cardId: submitted.id, row };
};

describe("matter and agent replacement acceptance", () => {
  afterEach(async () => {
    await Promise.all([
      rm(MATTER_LOG, { force: true }),
      rm(CORRECTIONS, { force: true }),
      rm(join(LIFE_STATE_DIR, "watch", "matter-waits.json"), { force: true }),
      ...dirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
    ]);
  });

  it("working markdown on matter suppresses deleted prose without restoring older prose while owner_note survives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-accept-doc-"));
    dirs.push(dir);
    const log = join(dir, "matter-log.jsonl");
    const id = "matter_00000000ac01";
    seedMatterWithBodyAndNote(log, id);

    const [full] = readUnmergedMatters(undefined, log);
    if (full === undefined) {
      throw new Error("expected projected matter");
    }
    expect(full.body).toBe("Revised body v2 with deleted-source fact");
    expect(full.ownerNotes).toHaveLength(1);
    expect(renderMatterDocument(full)).toContain(
      "Owner prefers Friday morning slot."
    );

    const deletions = {
      ...NO_DELETIONS,
      refs: new Set(["msg:whatsapp|deleted-fact"]),
    };
    const matter = readMatterById(id, deletions, log);
    if (!matter) {
      throw new Error("expected matter after deletion");
    }
    expect(matter.body).toBeUndefined();
    expect(matter.bodySuppressed).toBe(true);
    expect((matter.ownerNotes ?? []).map((n) => n.text)).toEqual([
      "Owner prefers Friday morning slot.",
    ]);
    expect(renderMatterDocument(matter)).not.toContain("Initial draft body v1");
    expect(renderMatterDocument(matter)).toContain(
      "Owner prefers Friday morning slot."
    );
  });

  it("turn-scoped revocable credentials revoke turn 1 grant immediately across A -> B -> A", () => {
    const { db } = setup().agentService;
    const grant1 = issueTurnCredential(db, {
      power: "full",
      agentId: "agt_shared",
      assignmentId: "asg_A",
      subjectId: "matter_A",
      turnId: TURN_ONE,
    });
    expect(verifyTurnCredential(db, "agt_shared", grant1.key)?.turnId).toBe(
      TURN_ONE
    );

    revokeTurnCredential(db, TURN_ONE);
    const grant2 = issueTurnCredential(db, {
      power: "full",
      agentId: "agt_shared",
      assignmentId: "asg_B",
      subjectId: "matter_B",
      turnId: TURN_TWO,
    });
    const grant3 = issueTurnCredential(db, {
      power: "full",
      agentId: "agt_shared",
      assignmentId: "asg_A",
      subjectId: "matter_A",
      turnId: TURN_THREE,
    });

    expect(verifyTurnCredential(db, "agt_shared", grant1.key)).toBeUndefined();
    expect(verifyTurnCredential(db, "agt_shared", grant2.key)?.subjectId).toBe(
      "matter_B"
    );
    expect(verifyTurnCredential(db, "agt_shared", grant3.key)?.turnId).toBe(
      TURN_THREE
    );

    revokeTurnCredential(db, TURN_TWO);
    revokeTurnCredential(db, TURN_THREE);
  });

  // Regression case: timed-close-swallows-his-words (periodic 2h timed auto-close is retired, and ending compute
  // never swallows the owner's words or wipes the Matter).
  it("ending compute on a matter writes durable working markdown and does not wipe the matter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-accept-end-"));
    dirs.push(dir);
    const db = openAgentServiceStore(join(dir, "agent-service.sqlite"));
    try {
      const agt = "agt_accept01";
      writing(db, () => {
        db.run(
          "insert into agent (id, brief, runtime, folder, status, created_at) values (?, 'worker', 'fake', ?, 'active', ?)",
          [agt, dir, AT]
        );
      });
      const service: AgentService = { db, runtimes: {} };
      const asg = openAssignment(service, agt, {
        matter: "matter_00000000ac02",
        openedBy: "owner",
      });
      const row = assignmentOf(db, asg);
      if (row === null) {
        throw new Error("expected open assignment row");
      }
      replaceMatterWorkNotes(
        service,
        row,
        "Checked quote and waiting for vendor."
      );
      expect(() => clearEndedAssignmentWork(service, row)).not.toThrow();
    } finally {
      db.close();
    }
  });

  it("trust boundary refuses stranger inferred matter for unattended tool use while allowing known or owner-authored", () => {
    const strangerInferred = {
      origin: "inferred" as const,
      people: ["person:stranger-unlisted"],
      steps: [],
    };
    const ownerOriginated = {
      origin: "ask" as const,
      people: ["person:stranger-unlisted"],
      steps: [],
    };
    const knownPerson = {
      origin: "inferred" as const,
      people: ["person:known-friend"],
      steps: [],
    };
    const people = {
      isKnownToHim: (ref: string) => ref === "person:known-friend",
      isKnownWriter: () => false,
    };

    expect(isMatterAuthorizedForUnattendedWork(strangerInferred, people)).toBe(
      false
    );
    expect(isMatterAuthorizedForUnattendedWork(ownerOriginated, people)).toBe(
      true
    );
    expect(isMatterAuthorizedForUnattendedWork(knownPerson, people)).toBe(true);
    expect(
      isMatterAuthorizedForUnattendedWork(
        {
          ...strangerInferred,
          steps: [
            {
              id: "step_owner_1",
              kind: "todo_item",
              owes: "owner",
              refs: [{ at: AT, ref: "todo:owner-step" }],
              text: "Follow up with vendor",
            },
          ],
        },
        people
      )
    ).toBe(true);
  });

  it("unassigned eligible Matter with active watch claims a standing worker and dispatches through production tick while refusing stranger inferred Matter", async () => {
    const s = setup();
    const worker = await s.waiting();
    seedUnassignedWatchMatters(
      "matter_00000000ac10",
      "matter_00000000ac11",
      clock().toISOString()
    );
    const runsBefore = s.fake.said.length;
    await tick(s.agentService, true);
    expect([
      openAssignmentOfMatter(s.agentService.db, "matter_00000000ac10")
        ?.agent_id,
      Boolean(openAssignmentOfMatter(s.agentService.db, "matter_00000000ac11")),
    ]).toStrictEqual([worker, false]);
    advance(MIN);
    await tick(s.agentService, false);
    expect(s.fake.said.length).toBeGreaterThan(runsBefore);
    expect(s.fake.said.at(-1)?.message ?? "").toContain("plumber-reply");
  });

  it("an empty key never authenticates or inherits a running managed turn across subject changes via HTTP handler", async () => {
    const s = setup();
    const handle = agentToolRequestHandler(s.agentService);
    const id = register(s.agentService, {
      brief: "Test brief: shared worker",
      folder: s.dir,
      runtime: "fake",
    });
    const emptyKey = agentToolConnectionOf(id).key;
    const { asgB, grantA, grantB } = seedSubjectSwitch(s, id);
    const run = (
      key: string,
      name: string,
      args: object
    ): ReturnType<typeof callMcpTool> =>
      callMcpTool({ args, handle, id, key, name });
    const [stale, spendEmpty, unnamed, named, legit] = await Promise.all([
      run(grantA.key, "replace_matter_work_notes", { text: "stale" }),
      handle(
        new Request(`http://127.0.0.1/spending/${id}`, {
          body: JSON.stringify({ usd: 1 }),
          headers: {
            authorization: `Bearer ${emptyKey}`,
            "content-type": "application/json",
          },
          method: "POST",
        })
      ),
      run(emptyKey, "replace_matter_work_notes", { text: "delayed" }),
      run(emptyKey, "replace_matter_work_notes", {
        assignment: asgB,
        text: "hijack",
      }),
      run(grantB.key, "set_assignment_wake_conditions", {
        events: [],
        reason: "Wait B",
        until: iso(clock().getTime() + HOUR),
      }),
    ]);
    expect([
      stale.status,
      spendEmpty.status,
      unnamed.status,
      named.status,
      legit.result?.isError,
    ]).toStrictEqual([
      HTTP_UNAUTHORIZED,
      HTTP_UNAUTHORIZED,
      HTTP_UNAUTHORIZED,
      HTTP_UNAUTHORIZED,
      false,
    ]);
    revokeTurnCredential(s.agentService.db, grantB.turnId);
  });

  it("durable Matter card survives finish_assignment, restart reconciliation, runtime stop, and routes owner answers to a claimed worker", async () => {
    const s = setup();
    const matterId = "matter_00000000ac20";
    const { cardId, row } = await setupDurableMatterCard(s, matterId);
    await endAssignment(s.agentService, row, "Waiting on owner decision");
    expect(await withdrawOrphanedRequests(s.agentService.db)).toStrictEqual([]);
    await withdrawOpenRequests(
      s.agentService.db,
      { ...row, id: undefined },
      "he stopped its agent"
    );
    expect(agentQuestionsNow().find((d) => d.id === cardId)?.state).toBe(
      "open"
    );
    await answerAfterPoll(s, cardId, ["book"]);
    const claimed = openAssignmentOfMatter(s.agentService.db, matterId);
    expect(
      queuedEvents(s.agentService.db, claimed?.id ?? "").map((e) => e.name)
    ).toContain("requestForOwner.answered");
  });

  it.each([false, true])(
    "an observed completion cannot claim a worker after finish (requests only %s)",
    async (requested) => {
      const s = setup();
      const matterId = "matter_00000000ac24";
      const { cardId, row } = await setupDurableMatterCard(s, matterId);
      await endAssignment(s.agentService, row, "Waiting on owner decision");
      await pollAnswers(s.agentService);
      advance(MIN);
      if (requested) enable();
      await recordDoneSeenIfOpen(cardId, { state: "seen" });
      expect(agentQuestionsNow().find((d) => d.id === cardId)?.state).toBe(
        "seen"
      );
      advance(MIN);
      await pollAnswers(s.agentService);
      expect(openAssignmentOfMatter(s.agentService.db, matterId)).toBeNull();
    }
  );

  it("resumed Matter turns read deletion-safe working Markdown without legacy NOTES.md", async () => {
    const s = setup();
    const { resumed } = await setupResumedMatterDoc(s, "matter_00000000ac21");
    expect(resumed).not.toContain("deleted-source fact");
    expect(resumed).toContain("Owner prefers Friday morning slot.");
  });
});

const answerAfterPoll = async (
  s: ReturnType<typeof setup>,
  cardId: string,
  picks: string[]
): Promise<void> => {
  await pollAnswers(s.agentService);
  advance(MIN);
  await answerSubmittedRequest(cardId, picks);
  advance(MIN);
  await pollAnswers(s.agentService);
};

describe("durable matter card edge cases", () => {
  it("a resumed worker sees its pending approval after context loss, then its actual outcome", async () => {
    const s = setup();
    const held = await setupHeldMatterCard(s, "matter_00000000ac29");
    const resume = () =>
      resumedRecordOf(s.agentService, {
        isOwn: false,
        s: held.row,
        session: "sess_1",
        turn: TURN_ONE,
      });
    const waiting = await resume();
    expect(waiting).toContain('<life-data from="pending_cards"');
    expect(waiting).toContain(held.cardId);
    await answerAfterPoll(s, held.cardId, ["am"]);
    const answered = await resume();
    expect(answered).not.toContain('<life-data from="pending_cards"');
    expect(answered).toContain('<life-data from="earlier_cards"');
    expect(answered).toContain(held.cardId);
    await rm(MATTER_LOG, { force: true });
  });

  it("endAssignment keeps a Matter card whose push is held: it is in the open requests like a delivered one", async () => {
    const s = setup();
    const held = await setupHeldMatterCard(s, "matter_00000000ac22");
    await endAssignment(s.agentService, held.row, "Done for now");
    expect(agentQuestionsNow().find((d) => d.id === held.cardId)?.state).toBe(
      "open"
    );
    await rm(MATTER_LOG, { force: true });
  });

  it("pollAnswers retains cursor when no standing worker exists and routes the answer once a worker stands", async () => {
    const s2 = setup();
    const matterId = "matter_00000000ac23";
    const sole = await setupSoleWorkerMatterCard(s2, matterId);
    await endAssignment(s2.agentService, sole.row, "Waiting on owner");
    await answerAfterPoll(s2, sole.cardId, ["yes"]);
    expect(openAssignmentOfMatter(s2.agentService.db, matterId)).toBeNull();
    await s2.waiting();
    await pollAnswers(s2.agentService);
    expect(
      queuedEvents(
        s2.agentService.db,
        openAssignmentOfMatter(s2.agentService.db, matterId)?.id ?? ""
      ).map((e) => e.name)
    ).toContain("requestForOwner.answered");
    await rm(MATTER_LOG, { force: true });
  });
});
