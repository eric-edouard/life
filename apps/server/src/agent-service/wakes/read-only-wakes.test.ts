import { describe, expect, test as it, spyOn } from "bun:test";

import * as selection from "../../agent-service-reads/agent-selection-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { isReadsSession } from "../../agent-service-reads/agent-service-turn-reads";
import { parkedSessionOf } from "../../agent-service-reads/move-read";
import { clock, HOUR } from "../../core/clock";
import { setSettings } from "../../core/settings";
import { openAssignment, register } from "../assignments/assignment-writes";
import type { setup as setupOf } from "../test-support/test-agent-service";
import { advance, seeding, setup } from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

// A turn of read-only power (`AgentPower` `reads`, work an unknown sender's words alone started) always starts a fresh
// session, and a full turn never resumes a session such a turn started, even once that work is his: a stranger's words never reach a session of full
// power, nor his full session's context a read-only one.

type Service = ReturnType<typeof setupOf>["agentService"];
type Opener = (id: string) => string;

/** When the worker's own listening waits until: past any wake of these tests. */
const LATER = "2999-01-01T00:00:00.000Z";

/** A made-up worker whose own listening waits, holding idle session `ref` first run by a turn on `opener`. */
const withSession = (
  { agentService, fake }: ReturnType<typeof setupOf>,
  opener: Opener,
  ref = "ses_made_up"
): { id: string; work: string } => {
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [LATER, id]
  );
  const first = opener(id);
  seeding(agentService.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at, is_reads) values (?, 'fake', ?, ?, ?, 0)",
    [id, ref, `fake://${ref}`, LATER]
  );
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, session) values (?, ?, 'first turn', ?, ?, ?, ?)",
    [id, first, LATER, LATER, LATER, ref]
  );
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id = ?",
    [LATER, first]
  );
  seeding(agentService.db).run(
    "update agent set session = ?, link = ? where id = ?",
    [ref, `fake://${ref}`, id]
  );
  fake.sessions.set(ref, { running: false });
  return { id, work: first };
};

/** Work an unknown sender's words alone started: Life opened it on a matter he knows no one in. */
const strangers =
  (agentService: Service): Opener =>
  (id: string): string =>
    openAssignment(agentService, id, {
      matter: "mat_unknown_sender",
      openedBy: "agent_service",
    });
/** Work he opened himself. */
const his =
  (agentService: Service): Opener =>
  (id: string): string =>
    openAssignment(agentService, id, { openedBy: "owner" });

/** `id`'s turn over, its assignment `work` due again an hour later. */
const endAndWait = (
  { agentService, fake }: ReturnType<typeof setupOf>,
  id: string,
  work: string
): void => {
  seeding(agentService.db).run(
    "update turn set ended_at = ?, outcome = 'waited' where agent_id = ?",
    [clock().toISOString(), id]
  );
  for (const session of fake.sessions.values()) {
    session.running = false;
  }
  advance(HOUR);
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id = ?",
    [clock().toISOString(), work]
  );
};

describe("read-only power and sessions", () => {
  it("a read-only turn starts a fresh session, never the idle one its agent holds", async () => {
    const t = setup();
    const { id } = withSession(t, his(t.agentService));
    strangers(t.agentService)(id);
    await wakeDue(t.agentService);
    const [given] = t.fake.said;
    expect(given?.power).toBe("reads");
    expect(given?.ref).not.toBe("ses_made_up");
  });

  it("work that becomes his never resumes in full the session its read-only turn started", async () => {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const work = strangers(t.agentService)(id);
    await wakeDue(t.agentService);
    const [first] = t.fake.said;
    expect(first?.power).toBe("reads");
    // What its power rests on changes: the same work, the same agent, the same session, full from now on.
    seeding(t.agentService.db).run(
      "update assignment set opened_by = 'owner' where id = ?",
      [work]
    );
    const ref = first?.ref ?? "";
    expect(agentOf(t.agentService.db, id)?.session).toBe(ref);
    expect(isReadsSession(t.agentService.db, id, ref)).toBe(true);
    endAndWait(t, id, work);
    await wakeDue(t.agentService);
    const [, next] = t.fake.said;
    expect(next?.power).toBe("full");
    expect(next?.ref).not.toBe(ref);
    // The session his full turn starts is an ordinary one, resumed as ever.
    expect(isReadsSession(t.agentService.db, id, next?.ref ?? "")).toBe(false);
  });

  it("a full turn still resumes the idle session his own work opened", async () => {
    const t = setup();
    const { work } = withSession(t, his(t.agentService));
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [clock().toISOString(), work]
    );
    await wakeDue(t.agentService);
    const [given] = t.fake.said;
    expect(given?.power).toBe("full");
    expect(given?.ref).toBe("ses_made_up");
  });

  it("a matterless assignment does not borrow a sibling matter session (A -> own -> A)", async () => {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const matterWork = openAssignment(t.agentService, id, {
      matter: "mat_a",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    const refA = t.fake.said[0]?.ref ?? "";
    endAndWait(t, id, matterWork);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, matterWork]
    );

    const ownWork = his(t.agentService)(id);
    await wakeDue(t.agentService);
    const refOwn = t.fake.said[1]?.ref ?? "";
    expect(refOwn).not.toBe(refA);

    endAndWait(t, id, matterWork);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, ownWork]
    );
    await wakeDue(t.agentService);
    expect(t.fake.said[2]?.ref).toBe(refA);
  });

  it("a busy sibling thread does not block an idle assignment from waking", async () => {
    const t = setup();
    const { id, work: sibling } = withSession(
      t,
      his(t.agentService),
      "ses_busy_sibling"
    );
    t.fake.sessions.set("ses_busy_sibling", { running: true });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, sibling]
    );
    const target = openAssignment(t.agentService, id, {
      matter: "mat_idle_target",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    expect(t.fake.said).toHaveLength(1);
    expect(t.fake.said[0]?.ref).not.toBe("ses_busy_sibling");
    expect(agentOf(t.agentService.db, id)?.session).toBe(t.fake.said[0]?.ref);
    expect(target).toBeTruthy();
  });

  it("computer-now-on-full-turns: a worker's full turns carry it, first and resumed; a read-only or Isolated one never", async () => {
    const t = setup();
    t.agentService.computerNow = () => Promise.resolve("COMPUTER NOW");
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const work = openAssignment(t.agentService, id, {
      matter: "mat_owner_work",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    endAndWait(t, id, work);
    await wakeDue(t.agentService);
    expect(t.fake.said[1]?.ref).toBe(t.fake.said[0]?.ref ?? "");
    endAndWait(t, id, work);
    // Isolated runs on OpenRouter models alone.
    const selected = selection.runSelectionOf;
    const isolatedModel = spyOn(selection, "runSelectionOf").mockImplementation(
      (...args) => ({
        ...selected(...args),
        model: "openrouter/example/test",
      })
    );
    setSettings({ agentAccess: "isolated" });
    try {
      await wakeDue(t.agentService);
    } finally {
      isolatedModel.mockRestore();
      setSettings({ agentAccess: null });
    }
    endAndWait(t, id, work);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, work]
    );
    strangers(t.agentService)(id);
    await wakeDue(t.agentService);
    expect(
      t.fake.said.map((s) => [s.power, s.message.includes("COMPUTER NOW")])
    ).toEqual([
      ["full", true],
      ["full", true],
      ["full", false],
      ["reads", false],
    ]);
  });

  it("same-assignment reads wakes reuse their own reads session without killing a sibling full session", async () => {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const fullWork = openAssignment(t.agentService, id, {
      matter: "mat_owner_work",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    const fullRef = t.fake.said[0]?.ref ?? "";
    expect(t.fake.said[0]?.power).toBe("full");
    expect(isReadsSession(t.agentService.db, id, fullRef)).toBe(false);
    endAndWait(t, id, fullWork);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, fullWork]
    );

    const readsWork = strangers(t.agentService)(id);
    await wakeDue(t.agentService);
    const readsRef = t.fake.said[1]?.ref ?? "";
    expect(t.fake.said[1]?.power).toBe("reads");
    expect(readsRef).not.toBe(fullRef);
    expect(isReadsSession(t.agentService.db, id, readsRef)).toBe(true);

    // Second wake on the same reads assignment reuses its own reads session.
    endAndWait(t, id, readsWork);
    await wakeDue(t.agentService);
    expect(t.fake.said[2]?.power).toBe("reads");
    expect(t.fake.said[2]?.ref).toBe(readsRef);

    // Sibling full assignment still resumes its own full session (never killed by readsWork).
    endAndWait(t, id, fullWork);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, readsWork]
    );
    await wakeDue(t.agentService);
    expect(t.fake.said[3]?.power).toBe("full");
    expect(t.fake.said[3]?.ref).toBe(fullRef);
    expect(agentOf(t.agentService.db, id)?.session).toBe(fullRef);
  });

  it("multi-assignment full turns keep separate reusable sessions per assignment", async () => {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const workA = openAssignment(t.agentService, id, {
      matter: "mat_a",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    const refA = t.fake.said[0]?.ref ?? "";
    endAndWait(t, id, workA);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, workA]
    );

    const workB = openAssignment(t.agentService, id, {
      matter: "mat_b",
      openedBy: "owner",
    });
    await wakeDue(t.agentService);
    const refB = t.fake.said[1]?.ref ?? "";
    expect(refB).not.toBe(refA);
    endAndWait(t, id, workA);
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, workB]
    );

    await wakeDue(t.agentService);
    expect(t.fake.said[2]?.ref).toBe(refA);
    expect(agentOf(t.agentService.db, id)?.session).toBe(refA);
  });

  it("parkedSessionOf excludes reads sessions and restores model/options from the parking move", () => {
    const t = setup();
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    const at = clock().toISOString();
    seeding(t.agentService.db).run(
      `insert into session (agent_id, runtime, ref, link, started_at, ended_at, why_ended, is_reads) values
        (?, 'fake', 'ses_full_a', 'link_a', ?, ?, 'runtime', 0),
        (?, 'fake', 'ses_full_b', 'link_b', ?, ?, 'runtime', 0),
        (?, 'fake', 'life-reads-c', 'link_c', ?, ?, 'runtime', 1)`,
      [id, at, at, id, at, at, id, at, at]
    );
    seeding(t.agentService.db).run(
      `insert into move (ask, agent_id, asked_at, from_runtime, from_model, from_options, from_session, moved_at)
       values ('ask_park', ?, ?, 'fake', 'custom-model', '[{"id":"effort","value":"high"}]', 'ses_full_a', ?)`,
      [id, at, at]
    );
    const parked = parkedSessionOf(t.agentService.db, id, "fake");
    expect(parked?.ref).toBe("ses_full_b");
    expect(parked?.model).toBe("custom-model");
    expect(parked?.options).toBe('[{"id":"effort","value":"high"}]');
  });

  it("dead channel.* events do not bypass the stranger inferred-matter trust boundary", async () => {
    const t = setup();
    const { seedMatterEvents } = await import("../../test-data/test-matters");
    const { MATTER_INDEX } = await import("../../memory/matters/matter-index");
    const { MATTER_LOG } = await import("../../memory/store/memory-paths");
    const { rmSync } = await import("node:fs");
    const matterId = "matter_00000000c001";
    const at = clock().toISOString();
    seedMatterEvents([
      {
        at,
        goal: "Stranger inquiry",
        id: matterId,
        origin: "inferred",
        people: [],
        primary: { at, channel: "whatsapp", ref: "stranger-chat" },
        projects: [],
      },
    ]);
    const id = register(t.agentService, {
      brief: "Test brief",
      runtime: "fake",
    });
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where agent_id = ?",
      [LATER, id]
    );
    const work = openAssignment(t.agentService, id, {
      matter: matterId,
      openedBy: "agent_service",
    });
    seeding(t.agentService.db).run(
      "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at) values (?, ?, 'first turn', ?, ?, ?)",
      [id, work, at, at, at]
    );
    seeding(t.agentService.db).run(
      "update assignment set wait_until = ? where id = ?",
      [LATER, work]
    );
    seeding(t.agentService.db).run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'e1', ?, '{}', ?)",
      [work, "channel.created", at]
    );
    // Advance past EVENT_GAP_MS (10 min) and DEFAULT_SETTLE_MS (60 s) so dueOf is actually due
    // and wakeDue reaches isRefusedOnItsMatter.
    advance(HOUR);
    try {
      await wakeDue(t.agentService);
      expect(t.fake.said).toHaveLength(0);

      // Control: in the exact same due setup, an explicit message.received event wakes the agent,
      // proving channel.created was refused by isRefusedOnItsMatter rather than skipped as not-yet-due.
      seeding(t.agentService.db).run(
        "insert into event (assignment_id, event_id, name, payload, received_at) values (?, 'e2', ?, '{}', ?)",
        [work, "message.received", at]
      );
      await wakeDue(t.agentService);
      expect(t.fake.said).toHaveLength(1);
    } finally {
      rmSync(MATTER_LOG, { force: true });
      rmSync(MATTER_INDEX, { force: true });
    }
  });
});
