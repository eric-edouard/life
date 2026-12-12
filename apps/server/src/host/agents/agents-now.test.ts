import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_WOKE } from "../matters/matter-waits";
import { agentsNow } from "./agents-now";

test("agents-now-shows-only-heard-wakes: a leased watch is absent, the registered wait and facts-only wake remain", (): void => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  const at = "2026-12-10T10:00:00.000Z";
  const matter = "matter_00000000f201";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "Made-up renewal",
    kind: "opened",
    matterId: matter,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:whatsapp|made-up" },
    projects: [],
  });
  appendMatterEvent({
    at,
    by: "code",
    kind: "watch",
    matterId: matter,
    watch: {
      ends: false,
      expects: "A made-up reply",
      triggers: [{ chat: "never-heard" }],
    },
  });
  db.run(
    "insert into agent(id,brief,runtime,folder,status,created_at) values ('agt_visible','Made-up work','claude','/tmp/made-up','active',?)",
    [at]
  );
  const filters = [{ chat: "actually-heard", from_me: false }];
  db.run(
    "insert into assignment(id,agent_id,opened_at,opened_by,wait_events,wait_until,notes_path,matter_id) values ('asg_visible','agt_visible',?,'owner',?,'2026-12-10T12:00:00Z','/tmp/made-up-notes',?)",
    [at, JSON.stringify(filters), matter]
  );
  const payload = JSON.stringify({
    at,
    facts: ["Made-up renewal changed"],
    matter,
    why: "facts",
  });
  db.run(
    "insert into event(assignment_id,event_id,name,payload,received_at) values ('asg_visible','fact-wake',?,?,?)",
    [MATTER_WOKE, payload, at]
  );
  try {
    const agent = agentsNow(db, Date.parse(at), true).find(
      (a) => a.id === "agt_visible"
    );
    expect(agent?.filters).toStrictEqual(filters);
    expect(db.query("select name,payload from event").get()).toStrictEqual({
      name: MATTER_WOKE,
      payload,
    });
  } finally {
    db.close();
  }
});
