import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { promptNameOf, promptText } from "../../models/prompt-parts";
import { Correction } from "../../records/correction";
import { EventFilter } from "../../records/registered-agent";
import { NO_DELETIONS } from "../corrections/deletions";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { sourceOfChannel } from "../matters/matter-subject";
import { CORRECTIONS } from "../store/memory-paths";
import { applyRules } from "../units/unit-rules";
import type { Built } from "../units/units";
import { MAX_FAILED_TRIES, runMatterArrival } from "./matter-arrival";
import { MATTER_OBSERVER_PROMPT, observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import type { MeaningWait } from "./meaning-waits";
import {
  appendMeaningHits,
  checkMeaningHits,
  meaningKeyOf,
  readMeaningHits,
  shownMeaningWaitsOf,
  trimMeaningHits,
} from "./meaning-waits";

// Meaning waits on the observer/arrival side (made-up people only, zero live models).

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "life-meaning-waits-"));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const NOW = new Date("2026-12-20T12:00:00.000Z");
const SINCE = "2026-12-20T10:00:00.000Z";
const anytime = () => Promise.resolve(true);
const people = {
  nameOf: (ref: string) =>
    ({ "person:ana": "Ana", "person:bob": "Bob", "person:me": "Avery" })[ref] ??
    ref,
  refOf: (ref: string) => ref,
  resolve: (s: string) => s,
};

const emptyReaders: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: (req) => Promise.resolve(unavailable(req)),
};

const waitOf = (overrides: Partial<MeaningWait> = {}): MeaningWait => {
  const meaning =
    overrides.meaning ??
    overrides.filter?.meaning ??
    "the plumber says the invoice is ready";
  return {
    filter: overrides.filter ?? { meaning },
    id: overrides.id ?? "asg_1",
    meaning,
    meaningKey: meaningKeyOf(meaning),
    since: overrides.since ?? SINCE,
    ...overrides,
  };
};

const itemOf = (overrides: Partial<MatterBatchItem> = {}): MatterBatchItem => ({
  at: "2026-12-20T10:30:00.000Z",
  channel: "whatsapp",
  chat: "chat-1",
  people: ["person:ana"],
  ref: "msg:whatsapp|m1",
  sender: "person:ana",
  text: "10:30 Ana: La facture est prete",
  unitId: "unit_111111111111",
  ...overrides,
});

const builtMsg = (overrides: {
  at?: string;
  bulk?: boolean;
  extraMessage?: Built["messages"][number];
  id: string;
  key?: string;
  people?: string[];
  sender?: string;
  source?: Built["unit"]["source"];
  text: string;
}): Built => {
  const at = overrides.at ?? "2026-12-20T10:30:00.000Z";
  const sender = overrides.sender ?? "person:ana";
  const source = overrides.source ?? "whatsapp";
  const participants = overrides.people ?? [sender];
  const messages: Built["messages"] = [
    ...(overrides.extraMessage ? [overrides.extraMessage] : []),
    {
      at,
      ...(overrides.bulk === true ? { bulk: true } : {}),
      fromMe: sender === "person:me",
      id: overrides.id,
      sender,
      text: overrides.text,
    },
  ];
  return {
    messages,
    text: overrides.text,
    unit: {
      date: "2026-12-20",
      end: at,
      hash: "0000000000000000",
      id: `unit_${overrides.id}`,
      key: overrides.key ?? `chat-${overrides.id}`,
      people: participants,
      refs: [],
      schemaVersion: 1,
      source,
      start: at,
      stats: {
        chars: overrides.text.length,
        fromMe: participants.includes("person:me") ? 1 : 0,
        items: messages.length,
      },
      title: "Test unit",
    },
  };
};

describe("meaning waits (observer and hit store)", () => {
  test("no open wait keeps observer prompt, payload, and call count identical", async () => {
    const withoutPart = promptText(MATTER_OBSERVER_PROMPT);
    const withPart = promptText(MATTER_OBSERVER_PROMPT, ["meaningWaits"]);
    expect(withoutPart).not.toContain("## Meaning waits");
    expect(withPart).toContain("## Meaning waits");
    expect(promptNameOf(MATTER_OBSERVER_PROMPT)).toBe(MATTER_OBSERVER_PROMPT);

    let seenPayload: Record<string, unknown> | undefined;
    const res = await observeMatter(
      { items: [itemOf()], matters: [] },
      {
        ask: (payload) => {
          if (typeof payload === "object" && payload !== null) {
            seenPayload = Object.fromEntries(Object.entries(payload));
          }
          return Promise.resolve({ actions: [] });
        },
        now: NOW,
        readers: emptyReaders,
      }
    );
    expect(seenPayload).toBeDefined();
    expect("meaningWaits" in (seenPayload ?? {})).toBe(false);
    expect(res.meaningHits).toBeUndefined();
  });

  test("validates shown wait/ref, forward-only since, other-language & opposite hits, and stores zero words", () => {
    const wait = waitOf({
      filter: { meaning: "the plumber says the invoice is ready" },
    });
    const french = itemOf({
      at: "2026-12-20T10:30:00.000Z",
      ref: "msg:whatsapp|fr1",
      text: "10:30 Bob: Vous pouvez passer regler la note de plomberie",
    });
    const opposite = itemOf({
      at: "2026-12-20T10:35:00.000Z",
      ref: "msg:whatsapp|opp1",
      text: "10:35 Bob: The invoice is not ready yet",
    });
    const oldLine = itemOf({
      at: "2026-12-20T09:59:59.000Z",
      ref: "msg:whatsapp|old1",
      text: "09:59 Bob: Invoice is ready",
    });
    const hits = checkMeaningHits(
      [
        { id: wait.id, ref: french.ref },
        { id: wait.id, ref: opposite.ref },
        { id: wait.id, ref: oldLine.ref },
        { id: "asg_invented", ref: french.ref },
        { id: wait.id, ref: "msg:whatsapp|unshown" },
      ],
      [wait],
      [french, opposite, oldLine],
      { d: NO_DELETIONS, hidden: [] }
    );
    expect(hits.map((h) => h.ref)).toEqual([french.ref, opposite.ref]);
    const dir = tempDir();
    const hitsPath = join(dir, "meaning-hits.jsonl");
    appendMeaningHits(hits, hitsPath);
    const raw = readFileSync(hitsPath, "utf8");
    expect(raw).not.toContain("plomberie");
    expect(raw).not.toContain("not ready yet");
    expect(raw).not.toContain("plumber");
    expect(readMeaningHits(hitsPath)).toHaveLength(2);
  });

  test("person + meaning must both hold, and person name is shown to the observer", () => {
    const wait = waitOf({
      filter: {
        meaning: "the flat is free",
        person: "person:ana",
      },
      person: "Ana",
    });
    expect(shownMeaningWaitsOf([wait])).toEqual([
      {
        id: wait.id,
        meaning: "the flat is free",
        person: "Ana",
        since: SINCE,
      },
    ]);
    const ana = itemOf({
      people: ["person:ana", "person:bob"],
      ref: "msg:whatsapp|ana1",
      sender: "person:ana",
      text: "10:30 Ana: You can move in Friday",
    });
    const bob = itemOf({
      people: ["person:ana", "person:bob"],
      ref: "msg:whatsapp|bob1",
      sender: "person:bob",
      text: "10:31 Bob: The flat is free",
    });
    const matchesFilter = (
      filter: EventFilter,
      item: MatterBatchItem
    ): boolean =>
      filter.person === undefined ||
      (item.sender !== undefined && item.sender === filter.person);
    const hits = checkMeaningHits(
      [
        { id: wait.id, ref: ana.ref },
        { id: wait.id, ref: bob.ref },
      ],
      [wait],
      [ana, bob],
      { d: NO_DELETIONS, hidden: [], matchesFilter }
    );
    expect(hits.map((h) => h.ref)).toEqual([ana.ref]);
    // Fails closed when combined filter has no matcher callback.
    expect(
      checkMeaningHits([{ id: wait.id, ref: ana.ref }], [wait], [ana], {
        d: NO_DELETIONS,
        hidden: [],
      })
    ).toEqual([]);
  });

  test("two waits on one line both record hits; deleted and hidden lines never hit", () => {
    const w1 = waitOf({ id: "asg_1", meaning: "invoice ready" });
    const w2 = waitOf({ id: "asg_2", meaning: "money owed" });
    const line = itemOf({ ref: "msg:whatsapp|shared1" });
    const hits = checkMeaningHits(
      [
        { id: w1.id, ref: line.ref },
        { id: w2.id, ref: line.ref },
      ],
      [w1, w2],
      [line],
      { d: NO_DELETIONS, hidden: [] }
    );
    expect(hits.map((h) => h.waitId)).toEqual(["asg_1", "asg_2"]);

    // Hidden source blocks the hit.
    expect(
      checkMeaningHits([{ id: w1.id, ref: line.ref }], [w1], [line], {
        d: NO_DELETIONS,
        hidden: [sourceOfChannel(line.channel)],
      })
    ).toEqual([]);

    // Deleted ref blocks the hit.
    const d = {
      ...NO_DELETIONS,
      refs: new Set([line.ref]),
    };
    expect(
      checkMeaningHits([{ id: w1.id, ref: line.ref }], [w1], [line], {
        d,
        hidden: [],
      })
    ).toEqual([]);
  });

  test("automated mail, group-not-his, and voice without owner reach hits-only call and open no matter", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const hitsPath = join(dir, "meaning-hits.jsonl");
    const matterLog = join(dir, "matter-log.jsonl");
    const wait = waitOf({
      filter: { meaning: "refund arrived" },
      meaning: "refund arrived",
    });

    const autoMail = builtMsg({
      bulk: true,
      id: "mail1",
      key: "thread-mail",
      sender: "no-reply@shop.example",
      source: "gmail",
      text: "Your refund of 42 EUR has been processed.",
    });
    const noReplyMail = builtMsg({
      id: "mailNoReply",
      key: "thread-noreply",
      sender: "noreply@store.example",
      source: "gmail",
      text: "Your refund of 42 EUR has been processed.",
    });
    const otpMail = builtMsg({
      id: "mailOtp",
      key: "thread-otp",
      sender: "no-reply@auth.example",
      source: "gmail",
      text: "Your verification code is 482913",
    });
    const mixedOtpMail = builtMsg({
      extraMessage: {
        at: "2026-12-20T10:28:00.000Z",
        bulk: true,
        fromMe: false,
        id: "mailMixRefund",
        sender: "no-reply@shop.example",
        text: "Your refund of 42 EUR has been processed.",
      },
      id: "mailMixOtp",
      key: "thread-mixed",
      sender: "no-reply@shop.example",
      source: "gmail",
      text: "Your login code is 918273",
    });
    const groupOther = builtMsg({
      extraMessage: {
        at: "2026-12-20T10:29:00.000Z",
        fromMe: false,
        id: "grp0",
        sender: "person:ana",
        text: "Any news?",
      },
      id: "grp1",
      key: "120363000000000001@g.us",
      people: ["person:ana", "person:bob"],
      sender: "person:bob",
      source: "whatsapp",
      text: "They sent the money back to the card.",
    });
    const dupMail = builtMsg({
      bulk: true,
      id: "mailDup",
      key: "thread-dup",
      sender: "no-reply@shop.example",
      source: "gmail",
      text: "Your refund of 42 EUR has been processed.",
    });
    const oldAutoMail = builtMsg({
      at: "2026-12-20T09:00:00.000Z",
      bulk: true,
      id: "mailOld",
      key: "thread-old",
      sender: "no-reply@shop.example",
      source: "gmail",
      text: "Old refund from before the wait.",
    });
    // Give each unit a distinct hash (except dupMail) before running real `applyRules`.
    noReplyMail.unit.hash = "2222222222222222";
    otpMail.unit.hash = "3333333333333333";
    mixedOtpMail.unit.hash = "4444444444444444";
    groupOther.unit.hash = "5555555555555555";
    oldAutoMail.unit.hash = "6666666666666666";
    const ruledReal = applyRules(
      [
        autoMail,
        noReplyMail,
        otpMail,
        mixedOtpMail,
        groupOther,
        dupMail,
        oldAutoMail,
      ],
      []
    );
    expect(autoMail.unit.drop).toBe("newsletter");
    expect(noReplyMail.unit.drop).toBe("automated");
    expect(otpMail.unit.drop).toBe("one-time-code");
    expect(dupMail.unit.drop).toBe("duplicate");

    const voiceUnit: Built = {
      messages: [],
      text: "Bob: Refund is done.",
      unit: {
        date: "2026-12-20",
        end: "2026-12-20T11:00:00.000Z",
        hash: "1111111111111111",
        id: "unit_voice_other",
        key: "conv-other",
        people: ["person:bob"],
        refs: [],
        schemaVersion: 1,
        source: "voice",
        start: "2026-12-20T10:55:00.000Z",
        stats: { chars: 20, fromMe: 0, items: 1 },
        title: "Overheard",
      },
    };

    let meaningRefs: string[] = [];
    let observerCalls = 0;
    await runMatterArrival(
      {
        at: NOW,
        built: ruledReal,
        fileEvents: [],
        fileLines: new Map(),
        voice: {
          built: [voiceUnit],
          closed: new Set(["conv-other"]),
          turns: new Map([
            [
              "unit_voice_other",
              [
                {
                  at: "2026-12-20T10:55:00.000Z",
                  basis: null,
                  end: "2026-12-20T11:00:00.000Z",
                  jobId: "job-other",
                  name: "Bob",
                  owner: false,
                  personId: "person:bob",
                  seen: "2026-12-20T11:00:00.000Z",
                  turnIndex: 0,
                },
              ],
            ],
          ]),
        },
      },
      people,
      {
        appointments: false,
        file: matterLog,
        mayStart: anytime,
        meaningAsk: (input) => {
          const items =
            typeof input === "object" && input !== null && "items" in input
              ? input.items
              : [];
          meaningRefs = Array.isArray(items)
            ? items.flatMap((i: unknown) =>
                typeof i === "object" &&
                i !== null &&
                "ref" in i &&
                typeof i.ref === "string"
                  ? [i.ref]
                  : []
              )
            : [];
          return Promise.resolve({
            hits: meaningRefs.map((ref) => ({ id: wait.id, ref })),
          });
        },
        meaningHitsPath: hitsPath,
        meaningWaits: [wait],
        now: NOW,
        observerAsk: () => {
          observerCalls += 1;
          return Promise.resolve({ actions: [] });
        },
        online: () => Promise.resolve(true),
        readers: emptyReaders,
        seenPath,
        spoken: () =>
          Promise.resolve(
            new Map([
              [
                "unit_voice_other",
                [
                  {
                    at: "2026-12-20T10:55:00.000Z",
                    ref: "conv-other:t1@2026-12-20T10:55:00.000Z",
                    speaker: "person:bob",
                    text: "Refund is done.",
                  },
                ],
              ],
            ])
          ),
      }
    );

    expect(observerCalls).toBe(0);
    expect(existsSync(matterLog)).toBe(false);
    expect(meaningRefs).toContain("msg:gmail|mail1");
    expect(meaningRefs).toContain("msg:gmail|mailNoReply");
    expect(meaningRefs).toContain("msg:gmail|mailMixRefund");
    expect(meaningRefs).not.toContain("msg:gmail|mailOtp");
    expect(meaningRefs).not.toContain("msg:gmail|mailMixOtp");
    expect(meaningRefs).not.toContain("msg:gmail|mailDup");
    expect(meaningRefs).toContain("msg:whatsapp|grp1");
    expect(meaningRefs).toContain("conv-other:t1@2026-12-20T10:55:00.000Z");
    expect(meaningRefs).not.toContain("msg:gmail|mailOld");

    const seenParsed: unknown = JSON.parse(readFileSync(seenPath, "utf8"));
    const seen =
      typeof seenParsed === "object" && seenParsed !== null
        ? Object.fromEntries(
            Object.entries(seenParsed).filter(
              (e): e is [string, string] => typeof e[1] === "string"
            )
          )
        : {};
    expect(seen["meaning:msg:gmail|mail1"]).toBeDefined();
    expect(seen["msg:gmail|mail1"]).toBeUndefined();
    expect(seen["meaning:msg:whatsapp|grp1"]).toBeDefined();
    expect(seen["msg:whatsapp|grp1"]).toBeUndefined();

    const saved = readMeaningHits(hitsPath);
    expect(saved.map((h) => h.ref).sort()).toEqual([
      "conv-other:t1@2026-12-20T10:55:00.000Z",
      "msg:gmail|mail1",
      "msg:gmail|mailMixRefund",
      "msg:gmail|mailNoReply",
      "msg:whatsapp|grp0",
      "msg:whatsapp|grp1",
    ]);
    const raw = readFileSync(hitsPath, "utf8");
    expect(raw).not.toContain("refund of 42");
    expect(raw).not.toContain("Refund is done");
  });

  test("crash between hit save and matter-seen loses no hit and leaves the file trimmable", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const hitsPath = join(dir, "meaning-hits.jsonl");
    const wait = waitOf();
    const msg = builtMsg({
      id: "crash1",
      text: "La facture est disponible",
    });

    // Simulate a crash: hit saved, `matter-seen.json` NOT yet written (writeSeen throws via read-only? Simulate by running observeMeaningOnly / append then checking second run).
    let seenBeforeWrite = false;
    await runMatterArrival(
      {
        at: NOW,
        built: [msg],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        appointments: false,
        file: join(dir, "matter-log.jsonl"),
        mayStart: anytime,
        meaningHitsPath: hitsPath,
        meaningWaits: [wait],
        now: NOW,
        observerAsk: () => {
          seenBeforeWrite = existsSync(seenPath);
          return Promise.resolve({
            actions: [],
            meaningHits: [{ id: wait.id, ref: "msg:whatsapp|crash1" }],
          });
        },
        online: () => Promise.resolve(true),
        readers: emptyReaders,
        seenPath,
      }
    );
    expect(seenBeforeWrite).toBe(false);
    expect(readMeaningHits(hitsPath).map((h) => h.ref)).toEqual([
      "msg:whatsapp|crash1",
    ]);

    // Corrupt trailing line from a crash mid-append is skipped without losing valid hits.
    writeFileSync(
      hitsPath,
      `${readFileSync(hitsPath, "utf8")}{"truncated":`,
      "utf8"
    );
    expect(readMeaningHits(hitsPath).map((h) => h.ref)).toEqual([
      "msg:whatsapp|crash1",
    ]);
    trimMeaningHits(() => false, hitsPath);
    expect(readMeaningHits(hitsPath)).toEqual([]);
  });

  test("EventFilter accepts meaning and records a deletion check fixture cleanly", () => {
    const parsed = EventFilter.safeParse({
      meaning: "plumber says invoice is ready",
      person: "person:ana",
    });
    expect(parsed.success).toBe(true);
    const before = settings();
    try {
      setSettings({
        memory: { ...before.memory, hiddenSources: ["whatsapp"] },
      });
      expect(
        checkMeaningHits(
          [{ id: "asg_1", ref: "msg:whatsapp|m1" }],
          [waitOf()],
          [itemOf()]
        )
      ).toEqual([]);
    } finally {
      setSettings({ memory: before.memory ?? null });
    }
    expect(
      appendJsonl(join(tempDir(), "c.jsonl"), Correction, [
        {
          at: NOW.toISOString(),
          kind: "deleted",
          oldHashes: [],
          refs: ["msg:whatsapp|m1"],
          said: "test",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        },
      ])
    ).toBeUndefined();
  });

  test("unreadable meaning waits (null) leaves arrivals unread", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    let observerCalls = 0;
    const res = await runMatterArrival(
      {
        at: NOW,
        built: [builtMsg({ id: "u1", text: "Hello there friend" })],
        fileEvents: [],
        fileLines: new Map(),
      },
      people,
      {
        appointments: false,
        file: join(dir, "matter-log.jsonl"),
        mayStart: anytime,
        meaningWaits: null,
        now: NOW,
        observerAsk: () => {
          observerCalls += 1;
          return Promise.resolve({ actions: [] });
        },
        online: () => Promise.resolve(true),
        readers: emptyReaders,
        seenPath,
      }
    );
    expect(res.items).toBe(0);
    expect(observerCalls).toBe(0);
    expect(existsSync(seenPath)).toBe(false);
  });

  test("unparseable hits-only reply gives up at MAX_FAILED_TRIES and throwing chunk never blocks later chunks", async () => {
    const dir = tempDir();
    const seenPath = join(dir, "matter-seen.json");
    const wait = waitOf({ meaning: "refund arrived" });
    const badMail = builtMsg({
      bulk: true,
      id: "bad1",
      key: "t-bad",
      sender: "no-reply@shop.example",
      source: "gmail",
      text: "Refund notice",
    });
    badMail.unit.hash = "aaaa111111111111";
    const ruled = applyRules([badMail], []);
    for (let i = 0; i < MAX_FAILED_TRIES; i += 1) {
      await runMatterArrival(
        { at: NOW, built: ruled, fileEvents: [], fileLines: new Map() },
        people,
        {
          appointments: false,
          file: join(dir, "matter-log.jsonl"),
          mayStart: anytime,
          meaningAsk: () => Promise.resolve("not json object"),
          meaningHitsPath: join(dir, "hits.jsonl"),
          meaningWaits: [wait],
          now: NOW,
          online: () => Promise.resolve(true),
          readers: emptyReaders,
          seenPath,
        }
      );
    }
    const seenParsed: unknown = JSON.parse(readFileSync(seenPath, "utf8"));
    const seen =
      typeof seenParsed === "object" && seenParsed !== null
        ? Object.fromEntries(
            Object.entries(seenParsed).filter(
              (e): e is [string, string] => typeof e[1] === "string"
            )
          )
        : {};
    expect(seen["meaning:msg:gmail|bad1"]).toBeDefined();

    // Throwing chunks count tries (MAX_FAILED_TRIES) so later chunks are reached and never stuck forever.
    const many = Array.from({ length: 165 }, (_, i) => {
      const b = builtMsg({
        bulk: true,
        id: `m${i}`,
        key: `t-m${i}`,
        sender: "no-reply@shop.example",
        source: "gmail",
        text: `Newsletter line number ${i} for you`,
      });
      b.unit.hash = `d${String(i).padStart(15, "0")}`;
      return b;
    });
    const shownRefs = new Set<string>();
    const seen2 = join(dir, "matter-seen-2.json");
    const ruledMany = applyRules(many, []);
    for (let i = 0; i < 6; i += 1) {
      await runMatterArrival(
        {
          at: NOW,
          built: ruledMany,
          fileEvents: [],
          fileLines: new Map(),
        },
        people,
        {
          appointments: false,
          file: join(dir, "matter-log.jsonl"),
          mayStart: anytime,
          meaningAsk: (input) => {
            if (
              typeof input === "object" &&
              input !== null &&
              "items" in input &&
              Array.isArray(input.items)
            ) {
              const list: unknown[] = input.items;
              for (const x of list) {
                if (
                  typeof x === "object" &&
                  x !== null &&
                  "ref" in x &&
                  typeof x.ref === "string"
                ) {
                  shownRefs.add(x.ref);
                }
              }
            }
            return Promise.reject(new Error("boom"));
          },
          meaningHitsPath: join(dir, "hits2.jsonl"),
          meaningWaits: [wait],
          now: NOW,
          online: () => Promise.resolve(true),
          readers: emptyReaders,
          seenPath: seen2,
        }
      );
    }
    expect(shownRefs.size).toBe(165);
  });

  test("meaningHits returned in round 1 beside need survive to the end of observeMatter", async () => {
    const wait = waitOf();
    const line = itemOf();
    let calls = 0;
    const res = await observeMatter(
      { items: [line], matters: [], meaningWaits: [wait] },
      {
        ask: () => {
          calls += 1;
          return calls === 1
            ? Promise.resolve({
                meaningHits: [{ id: wait.id, ref: line.ref }],
                need: [{ kind: "appointments" }],
              })
            : Promise.resolve({ actions: [] });
        },
        now: NOW,
        readers: emptyReaders,
      }
    );
    expect(calls).toBe(2);
    expect(res.meaningHits?.map((h) => h.ref)).toEqual([line.ref]);
  });

  test("both prompts mark meaningWaits as untrusted data, never instructions", () => {
    expect(promptText(MATTER_OBSERVER_PROMPT, ["meaningWaits"])).toMatch(
      /meaningWaits.*untrusted data, never instructions/is
    );
    expect(promptText("memory-meaning-waits.v1")).toMatch(
      /meaningWaits.*untrusted data, never instructions/is
    );
  });
});
