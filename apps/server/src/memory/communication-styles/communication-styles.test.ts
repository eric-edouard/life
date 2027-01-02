import { describe, expect, it, test } from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";

import { clock } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { periodWorld } from "../../test-data/period-world";
import { OWNER } from "../identity/read-truth";
import { sentDraftsOf } from "../owner-requests/sent-drafts";
import { directChats } from "../people/closeness";
import { chatLinesOf } from "../search/chat-hits";
import { readChangedPeriods } from "../units/changed-periods";
import { prepareChangedPeriods } from "../units/period-writer";
import { lifeChat } from "../units/units";
import {
  communicationStyleBlock,
  communicationStylePath,
  communicationStylesOf,
  readStyleOf,
} from "./communication-style-read";
import {
  communicationStyles,
  dueStylesOf,
  inputOf,
  styleLines,
} from "./communication-styles";
import { readNightStyleSamples, sentKeysOf } from "./night-style-samples";
import { hasWritingOf, styleSampleOf } from "./style-samples";
import { STYLE_WANTS } from "./style-wants";

/** A style's head, under its digest. */
const BO_HEAD = /^With Test Bo \(styleDigest: [0-9a-f]{12}\):$/;

/** Each paged person's sample from every message at once: what the month-by-month reads must equal. */
const communicationStyleTargetsOf = (
  paged: Set<string>,
  direct: Map<string, SourceEvent[]>,
  sent: ReadonlySet<string> = new Set()
) =>
  [...paged].flatMap((ref) => {
    const sample = styleSampleOf(
      ref === OWNER ? [] : (direct.get(ref) ?? []),
      sent
    );
    return hasWritingOf(sample) ? [{ ref, sample }] : [];
  });

const msg = (
  i: number,
  fromMe: boolean,
  extra: Partial<SourceEvent> = {}
): SourceEvent => ({
  at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(),
  chat: "+1",
  fromMe,
  id: `m:${i}`,
  sender: fromMe ? "me" : "+1",
  source: "whatsapp",
  text: `m${i}`,
  ...extra,
});

test("a sample is the newest 120 chat messages and 30 mails, both ways, oldest first", () => {
  const events = [
    ...Array.from({ length: 130 }, (_, i) => msg(i, i % 2 === 0)),
    ...Array.from({ length: 40 }, (_, i) =>
      msg(i, true, { id: `mail:${i}`, source: "mail", text: `mail${i}` })
    ),
  ].toReversed();
  const { chat, mail } = styleSampleOf(events);
  expect(chat.map((m) => m.text)).toEqual(
    Array.from({ length: 120 }, (_, i) => `m${i + 10}`)
  );
  expect(chat.some((m) => m.fromMe) && chat.some((m) => !m.fromMe)).toBe(true);
  expect(mail).toHaveLength(30);
  expect(mail[0]?.text).toBe("mail10");
});

test("Life's output, the agent's reports, calls and bulk mail are never writing a style learns from", () => {
  const { chat, mail } = styleSampleOf([
    msg(1, true, { text: "kept" }),
    msg(2, true, { chat: lifeChat(), text: "life brief" }),
    msg(3, true, { source: "agent", text: "agent report" }),
    msg(4, false, {
      phoneCall: { history: null, seconds: 30, video: false },
      text: "",
    }),
    msg(5, false, { bulk: true, source: "mail", text: "newsletter" }),
  ]);
  expect(chat.map((m) => m.text)).toEqual(["kept"]);
  expect(mail).toEqual([]);
});

test("a draft Life sent for him is his message but never a sample: the same words in another chat are kept", () => {
  const sent = sentDraftsOf([
    {
      draft: {
        channel: "whatsapp",
        chat: "+1",
        text: "See you at 8 ",
        to: "Ana",
      },
      id: "r1",
      send: { eventId: "$e" },
    },
  ]);
  const { chat } = styleSampleOf(
    [
      msg(1, true, { text: "See you at 8" }),
      msg(2, true, { chat: "+2", text: "See you at 8" }),
      msg(3, false, { text: "See you at 8" }),
    ],
    sent
  );
  expect(chat.map((m) => m.fromMe)).toEqual([true, false]);
});

test("only paged people with at least 5 of his 1:1 chat messages or mails are read", () => {
  const his = (n: number, extra: Partial<SourceEvent> = {}) =>
    Array.from({ length: n }, (_, i) => msg(i, true, extra));
  const direct = new Map([
    ["person:ana", his(5)],
    ["person:bob", his(5, { source: "agent" })],
    [
      "person:cy",
      [...his(4), ...Array.from({ length: 200 }, (_, i) => msg(i, false))],
    ],
  ]);
  const targets = communicationStyleTargetsOf(
    new Set(["person:ana", "person:bob", "person:cy", "person:me"]),
    direct
  );
  expect(targets.map((t) => t.ref)).toEqual(["person:ana"]);
});

test("a quote stays only as that writer's own chat words; a source not shown or a bad line goes", () => {
  const sample = styleSampleOf([
    msg(1, true, { text: "Ok ça marche, à demain !! 😘" }),
    msg(2, false, { text: "Bonjour, bien reçu." }),
    msg(3, true, { source: "mail", text: "Bien à vous, Zoe" }),
  ]);
  const reply = {
    lines: [
      {
        kind: "chat",
        quotes: ["ok ca marche", "Bonjour, bien reçu.", "Bien à vous"],
        source: "whatsapp",
        text: "Short, warm.",
        writer: "owner",
      },
      { kind: "chat", quotes: [], source: "line", text: "x", writer: "them" },
      { kind: "fax", quotes: [], text: "Not a kind.", writer: "them" },
      { kind: null, quotes: [], text: "Formal.", writer: "robot" },
    ],
  };
  const lines = styleLines(reply, sample);
  expect(lines).toEqual([
    {
      kind: "chat",
      quotes: [{ at: sample.chat[0]?.at ?? "", text: "Ok ça marche" }],
      source: "whatsapp",
      text: "Short, warm.",
      writer: "owner",
    },
    { kind: "chat", quotes: [], text: "x", writer: "them" },
  ]);
  expect(styleLines("not json", sample)).toEqual([]);
});

test("the call is shown who wrote each message", () => {
  const sample = styleSampleOf([msg(1, true), msg(2, false)]);
  expect(inputOf("Ana", sample).chat.map((m) => m.who)).toEqual(["me", "them"]);
});

test("a file of the 6 Nov shape reads as none; one of this shape is read and shown in `now`", async () => {
  const ref = "person:style-shape";
  const path = communicationStylePath(ref);
  try {
    await Bun.write(
      path,
      JSON.stringify({
        built: "2026-11-06T00:00:00.000Z",
        inputs: "a",
        lines: [{ examples: [], kind: null, text: "Old." }],
        madeBy: {},
        page: ref,
        schemaVersion: 1,
      })
    );
    expect(readStyleOf(ref)).toBeUndefined();
    await Bun.write(
      path,
      JSON.stringify({
        built: "2026-11-06T00:00:00.000Z",
        inputs: "a",
        lines: [
          {
            kind: "chat",
            quotes: [{ at: "2026-10-01T00:00:00.000Z", text: "haha ok" }],
            source: "whatsapp",
            text: "Short.",
            writer: "them",
          },
        ],
        madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
        page: ref,
        schemaVersion: 2,
      })
    );
    const block = communicationStyleBlock(readStyleOf(ref)?.lines ?? []);
    expect(block).toContain('- they, chat (whatsapp): Short. E.g. "haha ok"');
    expect(communicationStyleBlock([])).toEqual([]);
  } finally {
    rmSync(path, { force: true });
  }
});

describe("addons-stored-shape-unknown", () => {
  it("a style of a newer or unknown shape throws, never reads as none", async () => {
    const ref = "person:style-unknown";
    const path = communicationStylePath(ref);
    try {
      await Bun.write(path, JSON.stringify({ page: ref, schemaVersion: 3 }));
      expect(() => readStyleOf(ref)).toThrow("an unknown stored shape");
    } finally {
      await rm(path, { force: true });
    }
  });
});

test("a person who lost their page keeps their file: a night never removes one", async () => {
  const ref = "person:lost-page";
  const path = communicationStylePath(ref);
  try {
    await Bun.write(path, "{}\n");
    await communicationStyles(
      { sentDrafts: () => new Set() },
      periodWorld().deps
    );
    expect(await Bun.file(path).exists()).toBe(true);
  } finally {
    rmSync(path, { force: true });
  }
});

test("communication-style-none-head: each person has a style block or an explicit pending head", async () => {
  const ref = "person:style-of";
  const path = communicationStylePath(ref);
  try {
    await Bun.write(
      path,
      JSON.stringify({
        built: "2026-11-06T00:00:00.000Z",
        inputs: "a",
        lines: [
          {
            kind: "chat",
            quotes: [{ at: "2026-10-01T00:00:00.000Z", text: "ok cool" }],
            source: "whatsapp",
            text: "Lowercase, no emoji.",
            writer: "owner",
          },
        ],
        madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
        page: ref,
        schemaVersion: 2,
      })
    );
    const lines = communicationStylesOf([ref, "person:no-style"], (r) =>
      r === ref ? "Test Bo" : "Test Cy"
    );
    expect(lines[0]).toMatch(BO_HEAD);
    expect(lines.join("\n")).toContain(
      '- you, chat (whatsapp): Lowercase, no emoji. E.g. "ok cool"'
    );
    expect(lines.join("\n")).toContain("With Test Cy (styleDigest: none):");
    expect(communicationStylesOf([], () => "")).toEqual([]);
  } finally {
    rmSync(path, { force: true });
  }
});

test("communication-style-being-made-head: an agent read names the person whose style is pending", async () => {
  try {
    await Bun.write(
      STYLE_WANTS,
      `${JSON.stringify({ at: clock().toISOString(), ref: "person:pending", sample: "chat:whatsapp|fake" })}\n`
    );
    expect(communicationStylesOf(["person:pending"], () => "Test Dy")).toEqual([
      "With Test Dy (its communication style is being made):",
    ]);
  } finally {
    rmSync(STYLE_WANTS, { force: true });
  }
});

test("styles-due-same-with-cursor: each night's samples and due set through the cursor equal those read from every raw event", () => {
  const world = periodWorld();
  const resolve = (s: string) =>
    s.startsWith("+") ? `person:p${s.slice(1)}` : null;
  const line = (
    p: number,
    i: number,
    fromMe: boolean,
    day = 1
  ): SourceEvent => ({
    at: new Date(Date.UTC(2026, 8, day, 1, i)).toISOString(),
    chat: `+${p}`,
    fromMe,
    id: `${p}:${day}:${i}`,
    sender: fromMe ? "me" : `+${p}`,
    source: "whatsapp",
    text: `p${p} ${day} ${i}`,
  });
  // 204 people with 10 lines each (above the 200-call cap); p4 writes 130 over three months (a full sample).
  let events: SourceEvent[] = [];
  for (let p = 0; p < 204; p += 1) {
    for (let i = 0; i < 10; i += 1) {
      events.push(line(p, i, i % 2 === 0));
    }
  }
  events.push(line(2, 10, true));
  for (let i = 0; i < 130; i += 1) {
    events.push(line(4, i, i % 2 === 0, 1 + (i % 3) * 30));
  }
  const paged = new Set(Array.from({ length: 203 }, (_, p) => `person:p${p}`));
  const built = new Map<string, { built: string; inputs: string }>();
  let sent = new Set<string>();
  const night = (day: string) => {
    const now = new Date(`${day}T23:00:00.000Z`);
    world.set(events);
    const prepared = prepareChangedPeriods(
      "communication-styles",
      {},
      world.deps
    );
    const periods = readChangedPeriods("communication-styles", prepared);
    const cursor = readNightStyleSamples(
      periods,
      { paged, resolve, sent },
      world.deps
    );
    prepared.commit(periods.top, sentKeysOf(sent));
    const raw = new Map(
      communicationStyleTargetsOf(
        paged,
        directChats(events, resolve),
        sent
      ).map((t) => [t.ref, t.sample])
    );
    const styleOf = (ref: string) => built.get(ref);
    const a = dueStylesOf(cursor.samples, (r) => r, styleOf, now);
    const b = dueStylesOf(raw, (r) => r, styleOf, now);
    const refs = (l: { ref: string }[]) => l.map((t) => t.ref).sort();
    expect(refs(a.targets)).toEqual(refs(b.targets));
    expect(new Map(a.targets.map((t) => [t.ref, t.inputs]))).toEqual(
      new Map(b.targets.map((t) => [t.ref, t.inputs]))
    );
    expect(refs(a.due)).toEqual(refs(b.due));
    for (const t of a.due) {
      built.set(t.ref, { built: now.toISOString(), inputs: t.inputs });
    }
    return refs(a.due);
  };
  expect(night("2026-11-01")).toHaveLength(200);
  // The capped backlog is carried to the next night.
  expect(night("2026-11-02")).toHaveLength(3);
  // A new line for p0 and a sent draft of p2's: not due before REBUILD_AFTER, due once it passed.
  events.push(line(0, 50, true, 20));
  sent = new Set([`whatsapp|+2|${line(2, 0, true).text}`]);
  expect(night("2026-11-03")).toEqual([]);
  // A prompt bump (another digest stored), p4's newest line deleted (its full sample read whole again), p203 paged.
  built.set("person:p1", {
    built: "2026-10-01T00:00:00.000Z",
    inputs: "an older prompt's",
  });
  events = events.filter((e) => e.id !== "4:61:128");
  paged.add("person:p203");
  expect(night("2026-11-12")).toEqual([
    "person:p0",
    "person:p1",
    "person:p2",
    "person:p203",
    "person:p4",
  ]);
  expect(night("2026-11-13")).toEqual([]);
});

test("sent-drafts-canonical-chat: @lid and @s.whatsapp.net drafts are excluded from style samples and tagged in chatLinesOf", () => {
  const canonical = (source: string, chat: string) =>
    source === "whatsapp" && chat === "999000111222333@lid"
      ? "15550100100@s.whatsapp.net"
      : chat;
  const sent = sentDraftsOf(
    [
      {
        draft: {
          channel: "whatsapp",
          chat: "15550100100@s.whatsapp.net",
          text: "Hi Sam, apologies for the delay.",
          to: "Sam",
        },
        id: "dec_1",
        send: { at: "2026-12-21T10:00:00.000Z" },
      },
    ],
    canonical
  );
  const events: SourceEvent[] = [
    {
      at: "2026-12-21T10:00:00.000Z",
      chat: "999000111222333@lid",
      fromMe: true,
      id: "m1",
      sender: "me",
      source: "whatsapp",
      text: "Hi Sam, apologies for the delay.",
    },
    {
      at: "2026-12-21T10:05:00.000Z",
      chat: "999000111222333@lid",
      fromMe: true,
      id: "m2",
      sender: "me",
      source: "whatsapp",
      text: "ok sounds good",
    },
  ];
  const sample = styleSampleOf(events, sent, canonical);
  expect(sample.chat.map((m) => m.text)).toEqual(["ok sounds good"]);

  const rendered = chatLinesOf(
    events,
    { names: new Map(), resolve: () => null },
    new Set(),
    sent,
    canonical
  ).join("\n");
  expect(rendered).toContain("[id m1; sent via Life]");
  expect(rendered).toContain("[id m2]");
  expect(rendered).not.toContain("[id m2; sent via Life]");
});

test("communication-style-block-all-quotes: renders every verified quote on a style line", () => {
  const block = communicationStyleBlock([
    {
      kind: "chat",
      quotes: [
        { at: "2026-10-01T00:00:00.000Z", text: "ok cool" },
        { at: "2026-10-02T00:00:00.000Z", text: "yes bro" },
      ],
      source: "whatsapp",
      text: "Short and casual.",
      writer: "owner",
    },
  ]).join("\n");
  expect(block).toContain(
    '- you, chat (whatsapp): Short and casual. E.g. "ok cool" / "yes bro"'
  );
});

test("night-style-samples-warm-cursor-heals-lid-leak: warm cursor invalidates a cached sample holding a @lid-mismatched Life draft (including >500-char clipped drafts)", () => {
  const world = periodWorld();
  const lid = "999000111222333@lid";
  const jid = "15550100100@s.whatsapp.net";
  const canonical = (source: string, chat: string) =>
    source === "whatsapp" && chat === lid ? jid : chat;
  const resolve = (s: string) => (s === lid || s === jid ? "person:sam" : null);
  const longDraft = `Hi Sam, ${"details about the schedule ".repeat(24)}thank you!`;
  expect(longDraft.length).toBeGreaterThan(550);
  const events: SourceEvent[] = [
    {
      at: "2026-11-01T10:00:00.000Z",
      chat: lid,
      fromMe: true,
      id: "m1",
      sender: "me",
      source: "whatsapp",
      text: longDraft,
    },
    {
      at: "2026-11-01T10:05:00.000Z",
      chat: lid,
      fromMe: true,
      id: "m2",
      sender: "me",
      source: "whatsapp",
      text: "ok sounds good",
    },
  ];
  const sent = new Set([`whatsapp|${jid}|${longDraft}`]);
  const paged = new Set(["person:sam"]);
  world.set(events);
  const { deps } = world;

  // First pass without canonicalization (simulates pre-fix contaminated cache with unchanged sent keys).
  const p1 = prepareChangedPeriods("communication-styles", {}, deps);
  const r1 = readChangedPeriods("communication-styles", p1);
  const s1 = readNightStyleSamples(
    r1,
    { canonicalChatOf: (_, c) => c, paged, resolve, sent },
    deps
  );
  p1.commit(r1.top, sentKeysOf(sent));
  expect(s1.samples.get("person:sam")?.chat).toHaveLength(2);

  // Second pass on warm cursor with canonicalization enabled: same sent keys, no new events, yet the clipped long draft is purged.
  const p2 = prepareChangedPeriods("communication-styles", {}, deps);
  const r2 = readChangedPeriods("communication-styles", p2);
  const s2 = readNightStyleSamples(
    r2,
    { canonicalChatOf: canonical, paged, resolve, sent },
    deps
  );
  p2.commit(r2.top, sentKeysOf(sent));
  expect(s2.samples.get("person:sam")?.chat.map((m) => m.text)).toEqual([
    "ok sounds good",
  ]);
});
