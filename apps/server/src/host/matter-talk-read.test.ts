import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { appendMatter } from "../memory/matters/matter-store";
import { MATTER_VERSIONS } from "../memory/memory-files";
import { matterWorkOf, readMatterTalk } from "./matter-talk-read";

afterEach(() => {
  rmSync(MATTER_VERSIONS, { force: true });
});

test("readMatterTalk includes wait, nextLook, deadline, sources, unknowns and ownerHoldsSince when stored", () => {
  const id = "matter_00000000aa01";
  appendMatter({
    areas: [],
    at: "2026-12-03T10:00:00Z",
    deadline: "2026-12-06T18:00:00Z",
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: "Watch serviced and picked up",
    id,
    impact: "medium",
    materialChange: "none",
    matterKey: id,
    nextLook: "2026-12-05T09:00:00Z",
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    ownerHoldsSince: "2026-12-03T12:00:00Z",
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources: [
      {
        at: "2026-12-03T09:30:00Z",
        channel: "whatsapp",
        quote: "Service takes 5 days.",
        sourceRef: "msg:wa|1",
      },
    ],
    state: "open",
    steps: [],
    title: "Watch repair",
    unknowns: ["Whether the original crystal is still sealed"],
    wait: {
      events: [{ from_me: false, person: "person:test-sam" }],
      expects: "Quote and pickup day from the shop",
      since: "2026-12-03T10:00:00Z",
    },
  });

  const talk = readMatterTalk(id);
  expect(talk.ownerHoldsSince).toBe("2026-12-03T12:00:00Z");
  expect(talk.deadline).toBe("2026-12-06T18:00:00Z");
  expect(talk.nextLook).toBe("2026-12-05T09:00:00Z");
  expect(talk.wait).toEqual({
    expects: "Quote and pickup day from the shop",
    since: "2026-12-03T10:00:00Z",
  });
  expect(talk.sources).toEqual([
    {
      at: "2026-12-03T09:30:00Z",
      channel: "whatsapp",
      quote: "Service takes 5 days.",
      sourceRef: "msg:wa|1",
    },
  ]);
  expect(talk.unknowns).toEqual([
    "Whether the original crystal is still sealed",
  ]);
});

test("readMatterTalk omits optional attention fields for unknown matters", () => {
  const talk = readMatterTalk("matter_00000000ffff");
  expect(talk.ownerHoldsSince).toBeUndefined();
  expect(talk.wait).toBeUndefined();
  expect(talk.nextLook).toBeUndefined();
  expect(talk.sources).toBeUndefined();
  expect(talk.unknowns).toBeUndefined();
});

// matter-wire-v2 (#2443, D2): `read_matter` adds the matter as `MatterNow` reads it beside the fields the phone decodes
// today, so the phone's next UI reads lifecycle, control, mode, watch, work and history with no field taken away.
const storedMatter = (id: string, over: Record<string, unknown> = {}) =>
  appendMatter({
    areas: [],
    at: "2026-12-03T10:00:00Z",
    deadline: null,
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: "Watch serviced and picked up",
    id,
    impact: "medium",
    materialChange: "none",
    matterKey: id,
    nextLook: "2026-12-05T09:00:00Z",
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    ownerHoldsSince: "2026-12-03T12:00:00Z",
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources: [
      {
        at: "2026-12-03T09:30:00Z",
        channel: "whatsapp",
        quote: "Service takes 5 days.",
        sourceRef: "msg:wa|1",
      },
    ],
    state: "open",
    steps: [],
    title: "Watch repair",
    unknowns: [],
    wait: {
      events: [{ from_me: false, person: "person:test-sam" }],
      expects: "Quote and pickup day from the shop",
      since: "2026-12-03T10:00:00Z",
    },
    ...over,
  } as never);

test("matter-wire-v2: readMatterTalk adds lifecycle, control, mode, watch, work and history beside the old fields", () => {
  const id = "matter_00000000aa02";
  storedMatter(id);
  const talk = readMatterTalk(id);
  expect(talk).toMatchObject({
    control: "owner",
    history: [
      {
        at: "2026-12-03T09:30:00Z",
        kind: "opened",
        ref: "msg:wa|1",
        text: "Watch serviced and picked up",
      },
      {
        at: "2026-12-03T10:00:00Z",
        kind: "watch",
        text: "Quote and pickup day from the shop",
      },
    ],
    lifecycle: "open",
    mode: "handle",
    // The old fields stay until the phone ships its v2 UI.
    nextLook: "2026-12-05T09:00:00Z",
    ownerHoldsSince: "2026-12-03T12:00:00Z",
    wait: { expects: "Quote and pickup day from the shop" },
    watch: {
      expects: "Quote and pickup day from the shop",
      until: "2026-12-05T09:00:00Z",
    },
    work: { lease: "idle" },
  });
  expect(talk.closed).toBeUndefined();
});

test("matter-wire-v2: a closed matter reads closed, with its ending and its proof", () => {
  const id = "matter_00000000aa03";
  storedMatter(id, {
    closedAt: "2026-12-04T08:00:00Z",
    nextLook: null,
    ownerHoldsSince: undefined,
    state: "dismissed",
    wait: undefined,
  });
  const talk = readMatterTalk(id);
  expect(talk).toMatchObject({
    closed: { at: "2026-12-04T08:00:00Z", ending: "dropped", proof: "legacy" },
    control: "life",
    lifecycle: "closed",
  });
  expect(talk.watch).toBeUndefined();
  expect(talk.history?.at(-1)).toEqual({
    at: "2026-12-04T08:00:00Z",
    ending: "dropped",
    kind: "closed",
  });
});

test("matter-wire-v2: a matter's work is its open assignment's agent and lease, else its newest one's, with the last turn's outcome", () => {
  const db = new Database(":memory:");
  db.run(
    "create table assignment (id text, agent_id text, matter_id text, opened_at text, closed_at text)"
  );
  db.run(
    "create table turn (id integer primary key, assignment_id text, ended_at text, outcome text)"
  );
  const m = "matter_00000000aa04";
  expect(matterWorkOf(db, m)).toEqual({ lease: "idle" });
  db.run(
    "insert into assignment values ('asg_1', 'agt_old', ?, '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')",
    [m]
  );
  db.run(
    "insert into turn (assignment_id, ended_at, outcome) values ('asg_1', '2026-12-02T00:00:00Z', 'finished')"
  );
  expect(matterWorkOf(db, m)).toEqual({
    agent: "agt_old",
    lastResult: "finished",
    lease: "idle",
  });
  db.run(
    "insert into assignment values ('asg_2', 'agt_new', ?, '2026-12-03T00:00:00Z', null)",
    [m]
  );
  expect(matterWorkOf(db, m)).toMatchObject({
    agent: "agt_new",
    lease: "parked",
  });
  db.run("insert into turn (assignment_id) values ('asg_2')");
  expect(matterWorkOf(db, m)).toEqual({
    agent: "agt_new",
    lastResult: "finished",
    lease: "running",
  });
});
