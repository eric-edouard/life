import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { appendMatterEvent } from "../memory/matters/matter-events";
import { MATTER_INDEX } from "../memory/matters/matter-index";
import { appendMatter } from "../memory/matters/matter-store";
import { MATTER_LOG, MATTER_VERSIONS } from "../memory/memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as deskRead from "./desk-read";
import { readMatterTalk } from "./matter-talk-read";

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

test("matter-wire-v2: a matter's work is its matter_work row: agent, lease and last result; idle with no agent when none", () => {
  const id = "matter_00000000aa04";
  storedMatter(id);
  const desk = new Database(":memory:");
  // The desk's own table (`MATTER_WORK_TABLE`, desk/store) as `readDesk` hands it: host reads, never imports, the desk.
  desk.run(
    "create table matter_work (matter_id text primary key, agent_id text not null, session text, lease text not null, last_result text, last_turn_at text)"
  );
  // Only `matter_work` is made: any other read of this desk reads as a desk Life can't read.
  const read = spyOn(deskRead, "readDesk").mockImplementation((f) => {
    try {
      return { state: "ok", value: f(desk) } as never;
    } catch {
      return { state: "unreadable" } as never;
    }
  });
  try {
    expect(readMatterTalk(id).work).toEqual({ lease: "idle" });
    desk.run(
      "insert into matter_work (matter_id, agent_id, lease, last_result) values (?, 'agt_000000000001', 'running', 'replied')",
      [id]
    );
    expect(readMatterTalk(id).work).toEqual({
      agent: "agt_000000000001",
      lastResult: "replied",
      lease: "running",
    });
  } finally {
    read.mockRestore();
    desk.close();
  }
});

test("matter-wire-v2: a matter the log holds reads from the log: its ask's goal, his take, its watch", () => {
  const id = "matter_00000000aa05";
  const at = "2026-12-03T10:00:00Z";
  try {
    appendMatterEvent({
      at,
      by: "owner",
      goal: "Gran has her watch back",
      kind: "opened",
      matterId: id,
      origin: "ask",
      people: [],
      primary: { at, ref: "msg:wa|7" },
      projects: [],
    });
    appendMatterEvent({
      action: "take",
      at: "2026-12-03T11:00:00Z",
      by: "owner",
      kind: "control",
      matterId: id,
    });
    appendMatterEvent({
      at: "2026-12-03T12:00:00Z",
      by: "owner",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "The shop's quote",
        triggers: [{ person: "person:test-shop" }],
        until: "2026-12-06T09:00:00Z",
        who: "the shop",
      },
    });
    expect(readMatterTalk(id)).toMatchObject({
      control: "owner",
      history: [
        {
          at,
          kind: "opened",
          ref: "msg:wa|7",
          text: "Gran has her watch back",
        },
        { at: "2026-12-03T12:00:00Z", kind: "watch", text: "The shop's quote" },
      ],
      lifecycle: "open",
      watch: {
        expects: "The shop's quote",
        until: "2026-12-06T09:00:00Z",
        who: "the shop",
      },
    });
  } finally {
    rmSync(MATTER_LOG, { force: true });
    rmSync(MATTER_INDEX, { force: true });
  }
});

// matter-readers-on-log (#2443, E2b-1): `read_matter`'s old fields come from the log alone, no legacy store.
test("readMatterTalk gives the old fields (hold, wait, next look, deadline, sources, unknowns) from the matter log alone", () => {
  const id = "matter_00000000aa06";
  const source = {
    at: "2026-12-03T09:30:00Z",
    channel: "whatsapp",
    quote: "Service takes 5 days.",
    ref: "msg:whatsapp|w9",
  };
  const write = (e: Record<string, unknown>) =>
    appendMatterEvent({ by: "code", matterId: id, ...e } as Parameters<
      typeof appendMatterEvent
    >[0]);
  try {
    write({
      at: "2026-12-03T10:00:00Z",
      deadline: "2026-12-06T18:00:00Z",
      goal: "Watch serviced and picked up",
      kind: "opened",
      origin: "inferred",
      people: [],
      primary: source,
      projects: [],
    });
    write({
      at: "2026-12-03T10:30:00Z",
      kind: "revised",
      refs: [source],
      unknowns: ["Whether the original crystal is still sealed"],
    });
    write({
      at: "2026-12-03T11:00:00Z",
      kind: "watch",
      watch: {
        expects: "Quote and pickup day from the shop",
        triggers: [{ from_me: false, person: "person:test-sam" }],
        until: "2026-12-05T09:00:00Z",
      },
    });
    write({
      action: "take",
      at: "2026-12-03T12:00:00Z",
      by: "owner",
      kind: "control",
    });
    const talk = readMatterTalk(id);
    expect(talk).toMatchObject({
      control: "owner",
      deadline: "2026-12-06T18:00:00Z",
      nextLook: "2026-12-05T09:00:00Z",
      ownerHoldsSince: "2026-12-03T12:00:00Z",
      unknowns: ["Whether the original crystal is still sealed"],
      wait: {
        expects: "Quote and pickup day from the shop",
        since: "2026-12-03T11:00:00Z",
      },
    });
    expect(talk.sources).toEqual([
      {
        at: source.at,
        channel: "whatsapp",
        quote: source.quote,
        sourceRef: source.ref,
      },
    ]);
  } finally {
    rmSync(MATTER_LOG, { force: true });
    rmSync(MATTER_INDEX, { force: true });
  }
});
