import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as deskRead from "../desk-store/desk-read";
import { recordMatterControl } from "../memory/matters/matter-controls";
import { appendMatterEvent } from "../memory/matters/matter-events";
import { MATTER_INDEX } from "../memory/matters/matter-index-store";
import { MATTER_LOG } from "../memory/memory-files";
import { seedMatters } from "../test-data/test-matters";
import { readMatterTalk } from "./matter-talk-read";

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
});

test("matter-wire-retired-fields: readMatterTalk gives deadline, sources and unknowns when stored, never the retired holder, wait, next look or hold", () => {
  const id = "matter_00000000aa01";
  seedMatters([
    {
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
          sourceRef: "msg:whatsapp|1",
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
    },
  ]);

  const talk = readMatterTalk(id);
  // Retired from the wire (#2443, E2b-2): `control` and `watch` say it.
  for (const key of [
    "holder",
    "move",
    "moveBlocked",
    "moveTo",
    "nextLook",
    "ownerHoldsSince",
    "wait",
  ]) {
    expect(key in talk).toBe(false);
  }
  expect(talk).toMatchObject({ control: "owner" });
  expect(talk.deadline).toBe("2026-12-06T18:00:00Z");
  expect(talk.sources).toEqual([
    {
      at: "2026-12-03T09:30:00Z",
      channel: "whatsapp",
      quote: "Service takes 5 days.",
      sourceRef: "msg:whatsapp|1",
    },
  ]);
  expect(talk.unknowns).toEqual([
    "Whether the original crystal is still sealed",
  ]);
});

test("readMatterTalk omits optional attention fields for unknown matters", () => {
  const talk = readMatterTalk("matter_00000000ffff");
  expect(talk.lifecycle).toBeUndefined();
  expect(talk.sources).toBeUndefined();
  expect(talk.unknowns).toBeUndefined();
});

// matter-wire-v2 (#2443, D2): `read_matter` gives the matter as `MatterNow` reads it: lifecycle, control, mode, watch,
// work and history.
const storedMatter = (id: string, over: Record<string, unknown> = {}) =>
  seedMatters([
    {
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
          sourceRef: "msg:whatsapp|1",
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
    } as never,
  ]);

test("matter-wire-v2: readMatterTalk gives lifecycle, control, mode, watch, work and history", () => {
  const id = "matter_00000000aa02";
  storedMatter(id);
  const talk = readMatterTalk(id);
  expect(talk).toMatchObject({
    control: "owner",
    history: [
      {
        at: "2026-12-03T09:30:00Z",
        kind: "opened",
        ref: "msg:whatsapp|1",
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
  storedMatter(id, { ownerHoldsSince: undefined, wait: undefined });
  recordMatterControl(
    id,
    { kind: "dismiss" },
    { now: new Date("2026-12-04T08:00:00Z") }
  );
  const talk = readMatterTalk(id);
  expect(talk).toMatchObject({
    closed: {
      at: "2026-12-04T08:00:00.000Z",
      ending: "dropped",
      proof: "owner",
    },
    control: "life",
    lifecycle: "closed",
  });
  expect(talk.watch).toBeUndefined();
  expect(talk.history?.at(-1)).toEqual({
    at: "2026-12-04T08:00:00.000Z",
    ending: "dropped",
    kind: "closed",
  });
});

test("junked-mail-closes-matter: a close because its mail went to junk reads why, in its history too", () => {
  const id = "matter_00000000aa09";
  storedMatter(id, { ownerHoldsSince: undefined, wait: undefined });
  appendMatterEvent({
    at: "2026-12-04T05:00:00.000Z",
    by: "code",
    ending: "dropped",
    kind: "closed",
    matterId: id,
    refs: [{ at: "2026-12-03T09:30:00Z", ref: "msg:whatsapp|1" }],
    why: "junked",
  });
  const talk = readMatterTalk(id);
  expect(talk.closed).toMatchObject({ proof: "code", why: "junked" });
  expect(talk.history?.at(-1)).toMatchObject({
    kind: "closed",
    text: "Closed: its mail was moved to junk or trash",
  });
});

test("matter-wire-v2: a matter's work is its matter_work row: agent, lease and last result; idle with no agent when none", () => {
  const id = "matter_00000000aa04";
  storedMatter(id);
  const desk = new Database(":memory:");
  // The desk's own table (`matter_work`, `desk-store/desk-schema.ts`) as `readDesk` hands it: host reads, never imports, the desk.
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
      primary: { at, ref: "msg:whatsapp|7" },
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
          ref: "msg:whatsapp|7",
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

// matter-readers-on-log (#2443, E2b-1): `read_matter`'s fields come from the log alone, no legacy store.
test("readMatterTalk gives deadline, sources and unknowns from the matter log alone", () => {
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
      unknowns: ["Whether the original crystal is still sealed"],
      watch: {
        expects: "Quote and pickup day from the shop",
        until: "2026-12-05T09:00:00Z",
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
