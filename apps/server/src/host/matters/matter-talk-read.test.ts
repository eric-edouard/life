import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test as it, spyOn } from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";

import * as agentServiceRead from "../../agent-service-reads/agent-service-read";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import { readMatterTalk } from "./matter-talk-read";

afterEach(() => {
  rmSync(MATTER_LOG, { force: true });
});

/** Every key `readMatterTalk` answers, sorted. */
const TALK_KEYS = [
  "control",
  "deadline",
  "document",
  "heldSince",
  "history",
  "lifecycle",
  "sources",
  "told",
  "unknowns",
  "watch",
  "work",
];

it("matter-wire-retired-fields: readMatterTalk gives deadline, sources and unknowns when stored, never the retired holder, wait, next look or hold", () => {
  const id = "matter_00000000aa01";
  seedMatterEvents([
    {
      at: "2026-12-03T10:00:00Z",
      deadline: "2026-12-06T18:00:00Z",
      goal: "Watch serviced and picked up",
      heldSince: "2026-12-03T12:00:00Z",
      id,
      matterKey: id,
      nextLook: "2026-12-05T09:00:00Z",
      primary: {
        at: "2026-12-03T09:30:00Z",
        channel: "whatsapp",
        quote: "Service takes 5 days.",
        ref: "msg:whatsapp|1",
      },
      title: "Watch repair",
      unknowns: ["Whether the original crystal is still sealed"],
      watch: {
        ends: false,
        expects: "Quote and pickup day from the shop",
        since: "2026-12-03T10:00:00Z",
        triggers: [{ from_me: false, person: "person:test-sam" }],
      },
    },
  ]);

  const talk = readMatterTalk(id);
  // Retired from the wire (#2443, E2b-2): `control` and `watch` say it; the read's exact keys.
  expect(
    Object.keys(talk).toSorted((x, y) => x.localeCompare(y))
  ).toStrictEqual(TALK_KEYS);
  expect(talk).toMatchObject({
    control: "owner",
    heldSince: "2026-12-03T12:00:00Z",
  });
  expect(talk.deadline).toBe("2026-12-06T18:00:00Z");
  // Regression case: read-matter-sources-are-raw-refs
  expect(talk.sources).toEqual([
    {
      at: "2026-12-03T09:30:00Z",
      channel: "whatsapp",
      quote: "Service takes 5 days.",
      ref: "msg:whatsapp|1",
    },
  ]);
  expect(talk.unknowns).toEqual([
    "Whether the original crystal is still sealed",
  ]);
});

it("readMatterTalk omits optional attention fields for unknown matters", () => {
  const talk = readMatterTalk("matter_00000000ffff");
  expect(talk.lifecycle).toBeUndefined();
  expect(talk.sources).toBeUndefined();
  expect(talk.unknowns).toBeUndefined();
});

// matter-wire-v2 (#2443, D2): `read_matter` gives the matter as `MatterNow` reads it: lifecycle, control, watch,
// work and history.
const storedMatter = (id: string, over: Partial<MatterSeed> = {}) =>
  seedMatterEvents([
    {
      at: "2026-12-03T10:00:00Z",
      goal: "Watch serviced and picked up",
      heldSince: "2026-12-03T12:00:00Z",
      id,
      matterKey: id,
      nextLook: "2026-12-05T09:00:00Z",
      primary: {
        at: "2026-12-03T09:30:00Z",
        channel: "whatsapp",
        quote: "Service takes 5 days.",
        ref: "msg:whatsapp|1",
      },
      title: "Watch repair",
      watch: {
        ends: false,
        expects: "Quote and pickup day from the shop",
        since: "2026-12-03T10:00:00Z",
        triggers: [{ from_me: false, person: "person:test-sam" }],
        until: "2026-12-05T09:00:00Z",
      },
      ...over,
    },
  ]);

it("matter-wire-v2: readMatterTalk gives lifecycle, control, watch, work and history (no mode: how far Life goes is his words)", () => {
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
    watch: {
      expects: "Quote and pickup day from the shop",
      until: "2026-12-05T09:00:00Z",
    },
    work: { lease: "idle" },
  });
  expect(talk.closed).toBeUndefined();
});

it("matter-wire-v2: a closed matter reads closed, with its ending and its proof", () => {
  const id = "matter_00000000aa03";
  storedMatter(id, { heldSince: undefined, watch: undefined });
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

it("closed-proof-once: a closing that cites one record by two quotes gives it once", () => {
  const id = "matter_00000000aa0a";
  storedMatter(id, { heldSince: undefined, watch: undefined });
  const at = "2026-12-04T09:58:00Z";
  appendMatterEvent({
    at: "2026-12-04T10:00:00.000Z",
    by: "code",
    ending: "done",
    kind: "closed",
    matterId: id,
    refs: [
      { at, quote: "Is it paid yet?", ref: "msg:whatsapp|asked" },
      { at, quote: "Yes, all paid.", ref: "msg:whatsapp|paid" },
      { at, quote: "Paid in cash.", ref: "msg:whatsapp|paid" },
    ],
  });
  expect(readMatterTalk(id).closed?.refs.map((r) => r.ref)).toEqual([
    "msg:whatsapp|asked",
    "msg:whatsapp|paid",
  ]);
});

it("junked-mail-closes-matter: a close because its mail went to junk reads why, in its history too", () => {
  const id = "matter_00000000aa09";
  storedMatter(id, {
    followedFor: "none",
    heldSince: undefined,
    watch: undefined,
  });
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

it("matter-wire-v2: a matter's work is derived from assignment/agent/turn: agent, lease and last result; idle with no agent when none", () => {
  const id = "matter_00000000aa04";
  storedMatter(id);
  const agentService = new Database(":memory:");
  agentService.run(`
    create table agent (id text primary key, status text not null, session text);
    create table assignment (id text primary key, agent_id text not null, matter_id text, opened_at text not null, closed_at text);
    create table turn (id integer primary key, assignment_id text not null, cause text not null, outcome text, ended_at text);
  `);
  const read = spyOn(
    agentServiceRead,
    "readAgentServiceStore"
  ).mockImplementation((f) => {
    try {
      return { state: "ok" as const, value: f(agentService) };
    } catch {
      return { state: "unreadable" as const, why: "error" };
    }
  });
  try {
    expect(readMatterTalk(id).work).toEqual({ lease: "idle" });
    agentService.run(
      "insert into agent (id, status) values ('agt_000000000001', 'active')"
    );
    agentService.run(
      "insert into assignment (id, agent_id, matter_id, opened_at) values ('asg_000000000001', 'agt_000000000001', ?, '2026-12-03T10:00:00Z')",
      [id]
    );
    agentService.run(
      "insert into turn (id, assignment_id, cause, outcome, ended_at) values (1, 'asg_000000000001', 'event', 'replied', '2026-12-03T10:01:00Z'), (2, 'asg_000000000001', 'event', null, null)"
    );
    expect(readMatterTalk(id).work).toEqual({
      agent: "agt_000000000001",
      lastResult: "replied",
      lease: "running",
    });
  } finally {
    read.mockRestore();
    agentService.close();
  }
});

it("matter-wire-v2: a matter the log holds reads from the log: its ask's goal, his take, its watch", () => {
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
it("readMatterTalk gives deadline, sources and unknowns from the matter log alone", () => {
  const id = "matter_00000000aa06";
  const source = {
    at: "2026-12-03T09:30:00Z",
    channel: "whatsapp",
    quote: "Service takes 5 days.",
    ref: "msg:whatsapp|w9",
  };
  try {
    appendMatterEvent({
      at: "2026-12-03T10:00:00Z",
      by: "code",
      deadline: "2026-12-06T18:00:00Z",
      goal: "Watch serviced and picked up",
      kind: "opened",
      matterId: id,
      origin: "inferred",
      people: [],
      primary: source,
      projects: [],
    });
    appendMatterEvent({
      at: "2026-12-03T10:30:00Z",
      by: "code",
      kind: "revised",
      matterId: id,
      refs: [source],
      unknowns: ["Whether the original crystal is still sealed"],
    });
    appendMatterEvent({
      at: "2026-12-03T11:00:00Z",
      by: "code",
      kind: "watch",
      matterId: id,
      watch: {
        ends: false,
        expects: "Quote and pickup day from the shop",
        triggers: [{ from_me: false, person: "person:test-sam" }],
        until: "2026-12-05T09:00:00Z",
      },
    });
    appendMatterEvent({
      action: "take",
      at: "2026-12-03T12:00:00Z",
      by: "owner",
      kind: "control",
      matterId: id,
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
        ref: source.ref,
      },
    ]);
  } finally {
    rmSync(MATTER_LOG, { force: true });
    rmSync(MATTER_INDEX, { force: true });
  }
});

describe("matter-closure-proof-parity", () => {
  it("readMatterTalk wires owner, code and model closed.proof from folded events", async () => {
    const proofRef = {
      at: "2026-12-04T09:58:00Z",
      quote: "Watch is ready and picked up.",
      ref: "msg:whatsapp|proof",
    };
    const evidence = new Map([[proofRef.ref, { text: proofRef.quote }]]);
    try {
      const results = (["owner", "code", "model"] as const).map((by, i) => {
        const id = `matter_00000000ab0${i}`;
        storedMatter(id, { heldSince: undefined, watch: undefined });
        appendMatterEvent(
          {
            at: "2026-12-04T10:00:00.000Z",
            by,
            ending: "done",
            kind: "closed",
            matterId: id,
            refs: by === "owner" ? [] : [proofRef],
          },
          by === "model" ? { evidence } : undefined
        );
        const talk = readMatterTalk(id);
        return { closed: talk.closed, lifecycle: talk.lifecycle };
      });
      expect(results).toStrictEqual([
        {
          closed: {
            at: "2026-12-04T10:00:00.000Z",
            ending: "done",
            proof: "owner",
            refs: [],
          },
          lifecycle: "closed",
        },
        {
          closed: {
            at: "2026-12-04T10:00:00.000Z",
            ending: "done",
            proof: "code",
            refs: [proofRef],
          },
          lifecycle: "closed",
        },
        {
          closed: {
            at: "2026-12-04T10:00:00.000Z",
            ending: "done",
            proof: "model",
            refs: [proofRef],
          },
          lifecycle: "closed",
        },
      ]);
    } finally {
      await rm(MATTER_LOG, { force: true });
      await rm(MATTER_INDEX, { force: true });
    }
  });
});
