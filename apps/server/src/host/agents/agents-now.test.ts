import { Database } from "bun:sqlite";
import { describe, expect, test as it, onTestFinished } from "bun:test";
import { rm } from "node:fs/promises";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { shortNameOf } from "../../agent-service-reads/move-read";
import { HOUR } from "../../core/clock";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_WITHDRAWN,
} from "../../events/events";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { MATTER_WOKE } from "../matters/matter-waits";
import { agentsNow, agentsOnMatter } from "./agents-now";

const OVERDUE_HOURS = 4;

const openSyntheticMatter = (id: string, at: string): void => {
  appendMatterEvent({
    at,
    by: "owner",
    goal: `Made-up goal for ${id}`,
    kind: "opened",
    matterId: id,
    origin: "ask",
    people: [],
    primary: { at, ref: `msg:whatsapp|${id}` },
    projects: [],
  });
};

const seedMattersForHealth = (
  times: { t0: string; t1: string },
  ids: { closed: string; held: string; open: string }
): void => {
  for (const id of [ids.closed, ids.held, ids.open]) {
    openSyntheticMatter(id, times.t0);
  }
  appendMatterEvent({
    at: times.t1,
    by: "code",
    ending: "done",
    kind: "closed",
    matterId: ids.closed,
    refs: [{ at: times.t1, ref: `msg:whatsapp|${ids.closed}-done` }],
  });
  appendMatterEvent({
    action: "take",
    at: times.t1,
    by: "owner",
    kind: "control",
    matterId: ids.held,
  });
};

const seedHealthFixture = (
  db: Database,
  times: { t0: string; t1: string }
): void => {
  const ids = {
    closed: "matter_00000000f202",
    held: "matter_00000000f203",
    open: "matter_00000000f204",
  };
  seedMattersForHealth(times, ids);
  db.run(
    "insert into agent(id,brief,runtime,folder,status,created_at) values ('agt_health','Made-up worker','codex','/tmp/made-up','active',?)",
    [times.t0]
  );
  db.run(
    "insert into assignment(id,agent_id,opened_at,opened_by,matter_id) values ('asg_closed_m','agt_health',?,'agent_service',?), ('asg_held_m','agt_health',?,'agent_service',?), ('asg_open_m','agt_health',?,'owner',?)",
    [times.t0, ids.closed, times.t0, ids.held, times.t0, ids.open]
  );
  db.run(
    "insert into turn(agent_id,assignment_id,matter_id,cause,outcome,started_at,ended_at,begun_at,heard_at) values ('agt_health','asg_closed_m',?,'deadline','waited',?,?,?,?), ('agt_health','asg_held_m',?,'deadline','waited',?,?,?,?)",
    [
      ids.closed,
      times.t0,
      times.t0,
      times.t0,
      times.t0,
      ids.held,
      times.t0,
      times.t0,
      times.t0,
      times.t0,
    ]
  );
  db.run(
    "insert into event(assignment_id,event_id,name,payload,received_at) values ('asg_closed_m','dec_closed.withdrawn',?,?,?), ('asg_closed_m','dec_closed.answered',?,?,?), ('asg_held_m','dec_held.withdrawn',?,?,?)",
    [
      OWNER_REQUEST_WITHDRAWN,
      JSON.stringify({ at: times.t1, id: "dec_closed" }),
      times.t1,
      OWNER_REQUEST_ANSWERED,
      JSON.stringify({
        answer: { at: times.t1 },
        at: times.t1,
        id: "dec_closed2",
      }),
      times.t1,
      OWNER_REQUEST_WITHDRAWN,
      JSON.stringify({ at: times.t1, id: "dec_held" }),
      times.t1,
    ]
  );
};

it("agents-now-shows-only-heard-wakes: a leased watch is absent, the registered wait and facts-only wake remain", (): void => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  const at = "2026-12-10T10:00:00.000Z";
  const matter = "matter_00000000f201";
  onTestFinished(() => rm(MATTER_LOG, { force: true }));
  openSyntheticMatter(matter, at);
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
    "insert into assignment(id,agent_id,opened_at,opened_by,wait_events,wait_until,matter_id) values ('asg_visible','agt_visible',?,'owner',?,'2026-12-10T12:00:00Z',?)",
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

describe("agentsNow health on closed and held matters", () => {
  it("agents-now-ignores-non-waking-closed-and-held-matter-events: closed or owner-held matter events never mark an active agent not listening, while an open matter event does", (): void => {
    const before = readSettings();
    const db = new Database(":memory:");
    db.run(SCHEMA);
    onTestFinished(async () => {
      writeSettings(SETTINGS, before);
      db.close();
      await rm(MATTER_LOG, { force: true });
    });
    const t0 = "2026-12-10T10:00:00.000Z";
    const t1 = "2026-12-10T11:00:00.000Z";
    const t2 = "2026-12-10T11:30:00.000Z";
    const now = Date.parse(t1) + OVERDUE_HOURS * HOUR;
    seedHealthFixture(db, { t0, t1 });
    setSettings({
      agentService: { ...before.agentService, requestedWorkSince: t0 },
    });
    const fine = agentsNow(db, now).find((a) => a.id === "agt_health");
    expect(fine?.health).toStrictEqual({ verdict: "fine", why: [] });

    db.run(
      "insert into event(assignment_id,event_id,name,payload,received_at) values ('asg_open_m','dec_open.answered',?,?,?)",
      [
        OWNER_REQUEST_ANSWERED,
        JSON.stringify({ answer: { at: t2 }, at: t2, id: "dec_open" }),
        t2,
      ]
    );
    const broken = agentsNow(db, now).find((a) => a.id === "agt_health");
    expect(broken?.health.verdict).toBe("broken");
    expect(broken?.health.why[0]).toStartWith("Not listening: ");
  });

  it("agents-now-abstracts-system-prompts: never leaks main-session or worker-brief system prompts into user-visible title", (): void => {
    const db = new Database(":memory:");
    db.run(SCHEMA);
    onTestFinished(() => db.close());
    const at = "2026-12-10T10:00:00.000Z";
    db.run(
      "insert into agent(id,brief,role,runtime,folder,status,created_at) values ('agt_main',?,'main','codex','/tmp/made-up','active',?)",
      ["Owner is the person whose memory this is: me in lines", at]
    );
    db.run(
      "insert into agent(id,brief,runtime,folder,status,created_at) values ('agt_worker',?,'codex','/tmp/made-up','active',?)",
      [
        "You are one of Owner's agents: you take Owner's asks of Life and what is new.",
        at,
      ]
    );
    db.run(
      "insert into agent(id,brief,name,runtime,folder,status,created_at) values ('agt_named',?,'Travel Desk','codex','/tmp/made-up','active',?)",
      ["You are one of Owner's agents: you take Owner's asks of Life.", at]
    );
    db.run(
      "insert into agent(id,brief,runtime,folder,status,created_at) values ('agt_custom','Track apartment viewing dates','codex','/tmp/made-up','active',?)",
      [at]
    );
    const list = agentsNow(db, Date.parse(at));
    expect(list.find((a) => a.id === "agt_main")?.title).toBe("Ask Life");
    expect(list.find((a) => a.id === "agt_worker")?.title).toBe(
      "Worker · since 10 Dec"
    );
    expect(list.find((a) => a.id === "agt_named")?.title).toBe(
      "Travel Desk · since 10 Dec"
    );
    expect(list.find((a) => a.id === "agt_custom")?.title).toBe(
      "Track apartment viewing dates · since 10 Dec"
    );
    expect(
      shortNameOf({
        brief: "Owner is the person whose memory this is",
        name: null,
        role: "main",
      })
    ).toBe("Ask Life");
    expect(
      shortNameOf({
        brief: "You are one of Owner's agents: you take Owner's asks of Life.",
        name: null,
        role: null,
      })
    ).toBe("Worker");
    expect(
      shortNameOf({
        brief: "Track apartment viewing dates",
        name: null,
        role: null,
      })
    ).toBe("Track apartment viewing dates");

    // Reserved agents (`reminders`, `peers`) are excluded from `agentsOnMatter` as well as `agentsNow`.
    db.run(
      "insert into agent(id,brief,role,runtime,folder,status,created_at) values ('agt_rem','Internal reminder prompt','reminders','codex','/tmp/made-up','active',?)",
      [at]
    );
    db.run(
      "insert into assignment(id,agent_id,opened_at,opened_by,matter_id) values ('asg_rem','agt_rem',?,'agent_service','matter_00000000f299'), ('asg_wrk','agt_worker',?,'agent_service','matter_00000000f299')",
      [at, at]
    );
    expect(
      agentsOnMatter(db, "matter_00000000f299", Date.parse(at)).map((a) => a.id)
    ).toEqual(["agt_worker"]);
  });
});

it("a nameless worker's title counts the other matters it still holds, never a closed one", () => {
  onTestFinished(() => rm(MATTER_LOG, { force: true }));
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  const at = "2026-12-10T10:00:00.000Z";
  const ids = ["a", "b", "c"].map((x) => `matter_00000000f40${x}`);
  for (const id of ids) {
    openSyntheticMatter(id, at);
  }
  db.run(
    "insert into agent(id,brief,runtime,folder,status,created_at) values ('agt_w','You are one of Owner''s agents: you take asks.','codex','/tmp/made-up','active',?)",
    [at]
  );
  for (const [i, id] of ids.entries()) {
    db.run(
      "insert into assignment(id,agent_id,opened_at,opened_by,matter_id,closed_at) values (?,'agt_w',?,'owner',?,?)",
      [`asg_${i}`, `2026-12-1${i}T10:00:00.000Z`, id, i === 2 ? at : null]
    );
  }
  expect(agentsNow(db, Date.parse(at))[0]?.title).toBe(
    `Made-up goal for ${ids[0]} +1 · since 10 Dec`
  );
});
