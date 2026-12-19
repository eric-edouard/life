import { describe, expect, test as it } from "bun:test";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { isReadsSession } from "../../agent-service-reads/agent-service-turn-reads";
import { clock, HOUR } from "../../core/clock";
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
): string => {
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where agent_id = ?",
    [LATER, id]
  );
  const first = opener(id);
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, session) values (?, ?, 'first turn', ?, ?, ?, ?)",
    [id, first, LATER, LATER, LATER, ref]
  );
  seeding(agentService.db).run(
    "update assignment set wait_until = ? where id = ?",
    [LATER, first]
  );
  seeding(agentService.db).run("update agent set session = ? where id = ?", [
    ref,
    id,
  ]);
  fake.sessions.set(ref, { running: false });
  return id;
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
    const id = withSession(t, his(t.agentService));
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
    const id = withSession(t, his(t.agentService));
    his(t.agentService)(id);
    await wakeDue(t.agentService);
    const [given] = t.fake.said;
    expect(given?.power).toBe("full");
    expect(given?.ref).toBe("ses_made_up");
  });
});
