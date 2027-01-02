import { describe, expect, it } from "bun:test";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
} from "../../agent-service-reads/agent-service-read";
import {
  knownAssignmentPowerOf,
  powerOf,
  readAssignmentPower,
} from "../../agent-service-reads/assignment-power";
import { OWNER } from "../../memory/identity/read-truth";
import { lifeVoice } from "../../memory/matters/instructions";
import { claimAgentTurn, runAgentTurn } from "../agent-turns/run-agent-turn";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import { setup } from "../test-support/test-agent-service";
import { openAssignment, register } from "./assignment-writes";
import { sessionAgentFor } from "./session-agent";

// An agent's power matches who started its work: he, or someone he knows, full; an unknown sender's words alone, reads.

type MatterFacts = NonNullable<Parameters<typeof powerOf>[1]>;
type Opener = "agent_service" | "owner";

/** A made-up directory: only `person:known` is someone he knows. */
const people = {
  isKnownToHim: (p: string): boolean => p === "person:known",
  isKnownWriter: (by: string): boolean => by === "person:known",
};

type TestStep = {
  ending?: MatterFacts["steps"][number]["ending"];
  kind?: MatterFacts["steps"][number]["kind"];
  refs?: { by?: string; ref: string }[];
};

/** An inferred matter with these people and steps. */
const inferred = (
  matterPeople: string[],
  steps: TestStep[] = []
): MatterFacts => ({
  origin: "inferred",
  people: matterPeople,
  steps: steps.map((step, i) => ({
    id: `step_${i}`,
    owes: "life",
    ...step,
    refs: (step.refs ?? []).map((r) => ({
      at: "2026-11-18T08:00:00.000Z",
      ...r,
    })),
  })),
});

/** A made-up worker's assignment on a matter an unknown sender's words opened, opened by `openedBy`. */
const assignmentBy = (
  agentService: AgentService,
  openedBy: Opener,
  id = register(agentService, { brief: "Test brief", runtime: "fake" })
): AssignmentRow => {
  const row = assignmentOf(
    agentService.db,
    openAssignment(agentService, id, {
      matter: "mat_unknown_sender",
      openedBy,
    })
  );
  if (!row) {
    throw new Error("no assignment");
  }
  return row;
};

interface Work {
  agentService: AgentService;
  auto: AssignmentRow;
  his: AssignmentRow;
}

/** One assignment he opened and one Life opened on an unknown sender's words, in a fresh made-up store. */
const workOf = (): Work => {
  const { agentService } = setup();
  return {
    agentService,
    auto: assignmentBy(agentService, "agent_service"),
    his: assignmentBy(agentService, "owner"),
  };
};

describe("powerOf for his own work", () => {
  it("is full for work he opened, whatever its matter", () => {
    const { his } = workOf();
    expect(powerOf(his, inferred(["person:stranger"]), people)).toBe("full");
    expect(powerOf(his, undefined, people)).toBe("full");
  });

  it("is full on a matter involving someone he knows, or holding a step of his own", () => {
    const { auto } = workOf();
    expect(
      powerOf(auto, inferred(["person:stranger", "person:known"]), people)
    ).toBe("full");
    expect(
      powerOf(
        auto,
        inferred(["person:stranger"], [{ kind: "todo_item", refs: [] }]),
        people
      )
    ).toBe("full");
    expect(
      powerOf(
        auto,
        inferred(
          ["person:stranger"],
          [{ kind: "to_do", refs: [{ by: OWNER, ref: "whatsapp:m1" }] }]
        ),
        people
      )
    ).toBe("full");
  });
});

describe("powerOf for an unknown sender's work", () => {
  it("is reads on a matter an unknown sender's words alone opened, or one not read", () => {
    const { auto } = workOf();
    expect(powerOf(auto, inferred(["person:stranger"]), people)).toBe("reads");
    // His own step that has ended no longer vouches for it.
    expect(
      powerOf(
        auto,
        inferred(
          ["person:stranger"],
          [{ ending: "done", kind: "todo_item", refs: [] }]
        ),
        people
      )
    ).toBe("reads");
    expect(powerOf(auto, undefined, people)).toBe("reads");
  });

  it("reads full for his own work, reads for no assignment or a matter Life can't read", async () => {
    const { agentService, auto, his } = workOf();
    const { db } = agentService;
    expect(await readAssignmentPower(db, his)).toBe("full");
    expect(await readAssignmentPower(db, undefined)).toBe("reads");
    expect(await readAssignmentPower(db, auto)).toBe("reads");
    // A judged reminder's turn only reads, even on work he opened.
    expect(
      await readAssignmentPower(db, { ...his, reminder_id: "rem_a1" })
    ).toBe("reads");
  });
});

describe("powerOf for a reply matter", () => {
  const reply = (
    writers: { by?: string }[] | undefined,
    steps: TestStep[] = []
  ): MatterFacts => ({
    ...inferred(["person:known"], steps),
    matterKey: "reply:!chatKai",
    ...(writers && { writers }),
  });

  it("is full only when everyone who wrote in it is known, his own lines aside", () => {
    const { auto } = workOf();
    const known = { by: "person:known" };
    const powers = [
      [known],
      [known, { by: OWNER }],
      [known, { by: "unknown:Leo" }],
      [known, {}],
      [{ by: OWNER }],
      [],
      undefined,
    ].map((writers) => powerOf(auto, reply(writers), people));
    expect(powers).toStrictEqual([
      "full",
      "full",
      "reads",
      "reads",
      "reads",
      "reads",
      "reads",
    ]);
  });

  it("never counts its steps, whatever their kind", () => {
    const { auto } = workOf();
    const steps: TestStep[] = [
      { kind: "todo_item", refs: [] },
      { kind: "to_do", refs: [{ by: OWNER, ref: "whatsapp:m1" }] },
    ];
    expect(powerOf(auto, reply([{ by: "unknown:Leo" }], steps), people)).toBe(
      "reads"
    );
  });
});

describe("a turn's power", () => {
  it("is claimed at reads, set on its credential, and given to its session agent; never full without it", () => {
    const { agentService } = setup();
    const id = register(agentService, { brief: "Test brief", runtime: "fake" });
    const assignment = assignmentBy(agentService, "agent_service", id);
    const a = agentOf(agentService.db, id);
    if (!a) {
      throw new Error("no agent");
    }
    const turn = claimAgentTurn(agentService.db, {
      agent: a,
      assignmentId: assignment.id,
      cause: "first turn",
    });
    if (turn === null) {
      throw new Error("no turn");
    }
    expect(activeTurnCredentialOf(agentService.db, turn)?.power).toBe("reads");
    const agent = sessionAgentFor(agentService.db, a, {
      assignmentId: assignment.id,
      session: a.session,
      turnId: turn,
    });
    expect(agent.power).toBe("reads");
    expect(
      [agent.rules, agent.inForce].join("\n").split(lifeVoice([]))
    ).toHaveLength(2);
    // A turn that can't act is never told that a request is its yes.
    expect(agent.inForce).not.toContain("Approvals preference");
  });

  it("keeps owner-opened read-only roles and reminders at reads through runAgentTurn", async () => {
    const { agentService } = setup();
    const { db } = agentService;
    const cases: {
      label: string;
      reminderId?: string;
      role: string | null;
    }[] = [
      { label: "peers", role: "peers" },
      { label: "plugin_chat", role: "plugin_chat" },
      { label: "host_update", role: "host_update" },
      { label: "reminder", reminderId: "rem_owner_1", role: null },
    ];
    for (const c of cases) {
      const id = register(agentService, {
        brief: `Test ${c.label}`,
        runtime: "fake",
      });
      if (c.role !== null) {
        writing(db, () => {
          db.query("update agent set role = ? where id = ?").run(c.role, id);
        });
      }
      const assignment = assignmentBy(agentService, "owner", id);
      const { reminderId } = c;
      if (reminderId !== undefined) {
        writing(db, () => {
          db.query("update assignment set reminder_id = ? where id = ?").run(
            reminderId,
            assignment.id
          );
        });
      }
      const a = agentOf(db, id);
      const row = assignmentOf(db, assignment.id);
      if (!a || !row) {
        throw new Error(`missing seeded ${c.label}`);
      }
      expect(knownAssignmentPowerOf(db, row)).toBe("reads");
      let seenPower: string | undefined;
      const result = await runAgentTurn(agentService, {
        agent: a,
        assignmentId: row.id,
        cause: "first turn",
        context: {
          canClaim: () => true,
          mode: "wake",
          selectedEvents: [],
        },
        dispatch: ({ turn }) => {
          seenPower = activeTurnCredentialOf(db, turn)?.power;
          return Promise.resolve({
            run: {
              begun: Promise.resolve(),
              ended: Promise.resolve({ ok: true }),
            },
          });
        },
      });
      expect(result.kind).toBe("started");
      expect(seenPower).toBe("reads");
    }

    const ordinary = assignmentBy(agentService, "owner");
    expect(knownAssignmentPowerOf(db, ordinary)).toBe("full");
    expect(
      knownAssignmentPowerOf(db, { opened_by: "agent_service" }, "main")
    ).toBeUndefined();
    expect(knownAssignmentPowerOf(db, { opened_by: "owner" }, "main")).toBe(
      "full"
    );
  });
});
