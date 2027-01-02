import { Database } from "bun:sqlite";
import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN, SECOND } from "../../core/clock";
import { setSettings, settings } from "../../core/settings";
import * as sqlite from "../../core/sqlite";
import { callFilterOf, readEndedCalls } from "../../events/ended-calls";
import { readPeople } from "../../memory/people/read-people";
import type { SourceEvent } from "../../records/source";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { toAppleS } from "../../sources/shared/normalize";
import { readEndedWhatsappCalls } from "../../sources/whatsapp/whatsapp";
import { copyWhatsapp } from "../../sources/whatsapp/whatsapp-copy";
import { WHATSAPP } from "../../sources/whatsapp/whatsapp-lids";
import {
  conversation,
  pageFixture,
  proto,
  turnFixture,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { apply, Page } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { openAssignment } from "../assignments/assignment-writes";
import { DEFAULT_SETTLE_MS } from "../contracts/wake-rule";
import {
  openAgentServiceStore,
  writeWait,
} from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  asgOf,
  chatSource,
  seeding,
  setup,
  T0,
} from "../test-support/test-agent-service";
import { pollCalls, pollMessages, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

// The wait contract's call.ended: a call with an agent's people wakes it once its words are in, by the voice server's signals.
// Made-up chat, calls and recordings; the watcher's store is a fresh one in a temp folder.

afterEach(() => {
  setSystemTime();
});

const at = (min: number) => new Date(T0 + min * MIN).toISOString();

const call = (startMin: number, seconds = 600): SourceEvent => ({
  at: at(startMin),
  chat: "Test Ana",
  fromMe: true,
  id: `whatsapp:call${startMin}`,
  phoneCall: { history: { at: at(startMin), seconds }, seconds, video: false },
  sender: "me",
  source: "whatsapp",
  text: "",
});

/** An agent service with a waiting agent (created at T0), the chat's calls in `calls`, an empty watcher store. */
async function calling() {
  const s = setup();
  const calls: SourceEvent[] = [];
  s.agentService.sources = [chatSource(calls)];
  const agent = await s.waiting();
  const watch = mkdtempSync(join(tmpdir(), "life-watch-"));
  const store = openStore(watch);
  const poll = () =>
    pollCalls(s.agentService, readPeopleOnce(), clock().getTime(), watch);
  const heard = (over: Record<string, unknown>) =>
    apply(store, Page.parse(pageFixture(over)));
  const queued = () =>
    queuedEvents(s.agentService.db, asgOf(s.agentService, agent)).filter(
      (e) => e.name === "call.ended"
    );
  return { ...s, agent, calls, heard, poll, queued, store, watch };
}

const job = (id: string, firstPage: number) => ({
  id,
  pages: [[firstPage, firstPage + 1]],
  sourceId: "phone-1",
  state: "completed",
});

const turn = (jobId: string, index: number, min: number, conv = "c1") => ({
  ...turnFixture(index, at(min), null, null, conv),
  jobId,
});

const CallEndedPayload = z.looseObject({
  answeredElsewhere: z.boolean().optional(),
  at: z.string().optional(),
  recordings: z.unknown().optional(),
  until: z.string().optional(),
});

test("a call that ended with its words in queues one call.ended: facts and recordings, no word", async () => {
  const { agent, calls, heard, poll, queued, agentService, path } =
    await calling();
  calls.push(call(5)); // 5 to 15 minutes in
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j1", 1, 9), turn("j2", 0, 30, "c2")],
  });
  advance(60 * MIN);
  await poll();
  await poll();
  expect(queued()).toHaveLength(1);
  const [row] = queued();
  expect(row?.event_id).toBe("whatsapp:call5.ended");
  const payload = CallEndedPayload.parse(JSON.parse(row?.payload ?? "{}"));
  expect(Object.keys(payload).sort()).toEqual([
    "at",
    "chat",
    "id",
    "people",
    "person",
    "recordings",
    "source",
    "until",
    "video",
  ]);
  expect([payload.at, payload.until]).toEqual([at(5), at(15)]);
  expect(payload.recordings).toEqual([
    { conversation: "c1", lastAt: at(9), turn: `j1:0@${at(6)}`, turns: 2 },
  ]);
  expect(row?.payload).not.toContain("hello");
  // An agent service reopened on the same store hears it as already queued.
  agentService.db.close();
  agentService.db = openAgentServiceStore(path);
  await poll();
  expect(queued()).toHaveLength(1);
  expect(agent).toBeTruthy();
});

test("explicit WhatsApp call history queues a 26-hour call once while default recovery never touches Desktop CallHistory", async () => {
  const { agent, agentService, heard, poll, queued } = await calling();
  const people = await readPeople();
  const { add, source, wa } = whatsappFixture();
  const seconds = (26 * HOUR) / SECOND;
  const start = T0 + 5 * MIN;
  const end = start + seconds * SECOND;
  const nativeStart = toAppleS(start);
  const on = settings().sources;
  const historyFile = join(WHATSAPP, "CallHistory.sqlite");
  mkdirSync(WHATSAPP, { recursive: true });
  const history = new Database(historyFile);
  try {
    setSettings({ sources: ["whatsapp"] });
    const explicitWhatsapp = [
      {
        ...chatSource([]),
        readEnded: (since: Date, through: Date) =>
          readEndedWhatsappCalls(since, through, ARCHIVE, WHATSAPP),
      },
    ];
    agentService.sources = explicitWhatsapp;
    writeWait(
      agentService.db,
      asgOf(agentService, agent),
      {
        events: [{ chat: "120@g.us", from_me: false }],
        reason: "call",
        until: ahead(10 * DAY),
      },
      false
    );
    add(1, "long", 59, null, -300);
    add(2, "other", 59, null, -302);
    add(3, "text", 0, "ordinary message", -300);
    for (const [pk, video] of [
      [1, 1],
      [2, 0],
    ] as const) {
      wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (?, ?)", [
        pk,
        proto([87, proto([1, proto([1, video], [3, seconds])])]),
      ]);
    }
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = Z_PK where ZMESSAGETYPE = 59");
    copyWhatsapp(source, ARCHIVE);
    heard({
      conversations: [conversation("c1"), conversation("c2")],
      jobs: [job("j1", 1), job("j2", 5)],
      turns: [turn("j1", 0, 6), turn("j2", 0, 5 + 26 * 60 + 1, "c2")],
    });
    setSystemTime(new Date(end + 7 * DAY - HOUR));
    const candidates = (now = clock().getTime()) =>
      readEndedCalls(people, explicitWhatsapp, now);
    expect(candidates()).toEqual([]); // No native call history schema yet.
    history.run(
      "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
    );
    const native = (callId: string, date: number, duration: number) =>
      history.run("insert into ZWACDCALLEVENT values (?, ?, ?)", [
        callId,
        date,
        duration,
      ]);
    native("text", nativeStart, seconds);
    native("other", nativeStart, seconds);
    expect(candidates()).toEqual([]); // These clocks match only the video call with a different id.
    native("long", nativeStart + 2, seconds - 2);
    expect(candidates()).toEqual([]); // Same end, conflicting start.
    history.run(
      "update ZWACDCALLEVENT set ZDATE = ?, ZDURATION = 0 where ZCALLIDSTRING = 'long'",
      [nativeStart]
    );
    await poll();
    expect(queued()).toEqual([]);
    history.run(
      "update ZWACDCALLEVENT set ZDURATION = ? where ZCALLIDSTRING = 'long'",
      [seconds + 0.5]
    );
    const id = "whatsapp:120@g.us/long";
    const span = {
      at: at(5),
      id,
      until: new Date(end).toISOString(),
      video: true,
    };
    // #4429: routine default polling never opens WhatsApp Desktop CallHistory.sqlite.
    const openNative = spyOn(sqlite, "openNativeStore");
    try {
      expect(readEndedCalls(people, undefined, clock().getTime())).toEqual([]);
      expect(openNative).not.toHaveBeenCalled();
      expect(candidates()).toMatchObject([span]);
      expect(openNative).toHaveBeenCalled();
    } finally {
      openNative.mockRestore();
    }
    expect(candidates(end - 1)).toEqual([]);
    expect(candidates(end)).toMatchObject([span]); // Native end is half a second later.
    expect(candidates(end + 7 * DAY)).toMatchObject([span]);
    expect(candidates(end + 7 * DAY + 1)).toEqual([]);
    // Voice is off: a populated watcher store supplies no recordings until Voice is enabled.
    await poll();
    expect(queued()).toEqual([]);
    setSettings({ sources: ["whatsapp", "voice"] });
    await poll();
    await poll();
    expect(queued().map((e) => e.event_id)).toEqual([`${id}.ended`]);
    expect(JSON.parse(queued()[0]?.payload ?? "{}")).toMatchObject(span);
    native("long", nativeStart, 1); // A duplicate native id outside the end window is still ambiguous.
    expect(candidates()).toEqual([]);
    history.run(
      "update ZWACDCALLEVENT set ZDATE = ? where ZCALLIDSTRING = 'other'",
      [nativeStart + 2]
    );
    expect(candidates()).toMatchObject([
      { id: "whatsapp:120@g.us/other", video: false },
    ]);
  } finally {
    history.close();
    wa.close();
    rmSync(historyFile, { force: true });
    rmSync(archiveDb("whatsapp"), { force: true });
    setSettings({ sources: on });
  }
});

test("an agent created after the call gets nothing", async () => {
  const { calls, heard, poll, queued, agentService } = await calling();
  calls.push(call(5));
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 30, "c2")],
  });
  seeding(agentService.db).run("update assignment set opened_at = ?", [at(16)]);
  advance(60 * MIN);
  await poll();
  expect(queued()).toHaveLength(0);
});

test("a call with no recording inside, or whose words are not in, queues nothing until they are", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push(call(5));
  advance(60 * MIN);
  await poll();
  expect(queued()).toHaveLength(0); // nothing heard inside
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1)],
    turns: [turn("j1", 0, 6)],
  });
  await poll();
  expect(queued()).toHaveLength(0); // no silence, no closing, no later turn: the recording may go on
  heard({
    conversations: [conversation("c2")],
    jobs: [job("j2", 5)],
    turns: [turn("j2", 0, 30, "c2")],
  });
  await poll();
  expect(queued()).toHaveLength(1);
});

test("two voice sources queue one complete set of refs after both settle", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push(call(5));
  heard({
    conversations: [
      conversation("c1"),
      conversation("c2", { closed: true, endAt: at(15) }),
    ],
    jobs: [job("j1", 1), { ...job("j2", 1), sourceId: "phone-2" }],
    turns: [
      { ...turn("j1", 0, 6), endAt: at(12) },
      { ...turn("j2", 0, 9, "c2"), endAt: at(13) },
    ],
  });
  advance(60 * MIN);
  await poll();
  expect(queued()).toEqual([]);
  heard({
    jobs: [{ ...job("j3", 4), state: "submitted" }, job("j4", 6)],
    turns: [turn("j4", 0, 16)],
  });
  await poll();
  expect(queued()).toEqual([]); // A later turn arrived, but this source still has pages pending.
  heard({
    jobs: [job("j3", 4)],
    turns: [turn("j3", 0, 14)],
  });
  await poll();
  await poll();
  expect(
    queued().map(
      (e): unknown => CallEndedPayload.parse(JSON.parse(e.payload)).recordings
    )
  ).toEqual([
    [
      { conversation: "c1", lastAt: at(14), turn: `j1:0@${at(6)}`, turns: 2 },
      { conversation: "c2", lastAt: at(9), turn: `j2:0@${at(9)}`, turns: 1 },
    ],
  ]);
});

test("late recordings recover a ready call; an older call without speech goes out unrecorded once the store is past it", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push(call(5), call(30));
  advance(DAY);
  await poll();
  expect(queued()).toHaveLength(0);
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 35), turn("j2", 0, 50, "c2")],
  });
  await poll();
  await poll();
  expect(
    queued().map((event): [string, unknown] => [
      event.event_id,
      CallEndedPayload.parse(JSON.parse(event.payload)).recordings,
    ])
  ).toEqual([
    [
      "whatsapp:call30.ended",
      [
        {
          conversation: "c1",
          lastAt: at(35),
          turn: `j1:0@${at(35)}`,
          turns: 1,
        },
      ],
    ],
    ["whatsapp:call5.unrecorded", []],
  ]);
});

test("a call not recorded goes out unrecorded, and again with its words if the pendant's recording lands late", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push(call(5));
  advance(DAY);
  heard({
    conversations: [conversation("c2")],
    jobs: [{ ...job("j2", 5), sourceId: "phone-2" }],
    turns: [turn("j2", 0, 50, "c2")],
  });
  await poll();
  heard({
    conversations: [conversation("c1", { closed: true, endAt: at(15) })],
    jobs: [job("j1", 1)],
    turns: [turn("j1", 0, 6)],
  });
  await poll();
  await poll();
  expect(queued().map((event) => event.event_id)).toEqual([
    "whatsapp:call5.unrecorded",
    "whatsapp:call5.ended",
  ]);
});

test("a call handed with its words is never handed again unrecorded when its recording is withdrawn", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push(call(5));
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 30, "c2")],
  });
  advance(HOUR);
  await poll();
  heard({
    removed: [{ firstPage: 1, kind: "job", ref: "j1", sourceId: "phone-1" }],
  });
  await poll();
  expect(queued().map((e) => e.event_id)).toEqual(["whatsapp:call5.ended"]);
});

// call-picked-up-on-phone-never-ended: a WhatsApp call he picked up on his phone has no length on the Mac, so it never woke a wait.
test("a WhatsApp call picked up on another device ends with the conversation recorded with it", async () => {
  const { calls, heard, poll, queued } = await calling();
  calls.push({
    ...call(5),
    phoneCall: {
      answeredElsewhere: true,
      history: { at: at(5), seconds: 0 },
      seconds: 0,
      video: false,
    },
  });
  heard({
    conversations: [conversation("c1", { endAt: at(20) })],
    jobs: [job("j1", 1)],
    turns: [turn("j1", 0, 6), turn("j1", 1, 19)],
  });
  advance(HOUR);
  await poll();
  expect(queued()).toEqual([]); // Its conversation may still go on.
  heard({
    conversations: [conversation("c1", { closed: true, endAt: at(20) })],
  });
  await poll();
  await poll();
  expect(
    queued().map((e): unknown[] => {
      const payload = CallEndedPayload.parse(JSON.parse(e.payload));
      return [
        e.event_id,
        payload.answeredElsewhere,
        payload.at,
        payload.until,
        payload.recordings,
      ];
    })
  ).toEqual([
    [
      "whatsapp:call5.ended",
      true,
      at(5),
      at(20),
      [{ conversation: "c1", lastAt: at(19), turn: `j1:0@${at(6)}`, turns: 2 }],
    ],
  ]);
});

test("a message and the call that ended make one turn that says both", async () => {
  const { agent, calls, agentService, fake, heard, poll, queued, turns } =
    await calling();
  await pollMessages(agentService, readPeopleOnce()); // the message cursor starts now
  calls.push(call(5), {
    ...call(5),
    at: at(20),
    fromMe: false,
    id: "whatsapp:m1",
    phoneCall: undefined,
    text: "ok",
  });
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 30, "c2")],
  });
  advance(30 * MIN);
  await pollMessages(agentService, readPeopleOnce());
  await poll();
  expect(queued()).toHaveLength(1);
  advance(DEFAULT_SETTLE_MS);
  await wakeDue(agentService);
  const said = fake.said.at(-1)?.message ?? "";
  expect(said).toContain("message.received");
  expect(said).toContain("call.ended");
  expect(turns(agent)).toHaveLength(2);
});

test("two calls that ended make one wake that carries both", async () => {
  const { agent, calls, agentService, fake, heard, poll, queued, turns } =
    await calling();
  calls.push(call(5), call(20));
  heard({
    conversations: [conversation("c1"), conversation("c2"), conversation("c3")],
    jobs: [job("j1", 1), job("j2", 5), job("j3", 9)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 22, "c2"), turn("j3", 0, 40, "c3")],
  });
  advance(50 * MIN); // before its deadline (60 minutes), so the wake is the calls'
  await poll();
  expect(queued().map((e) => e.event_id)).toEqual([
    "whatsapp:call20.ended",
    "whatsapp:call5.ended",
  ]);
  await wakeDue(agentService);
  expect(turns(agent)).toHaveLength(1);
  advance(DEFAULT_SETTLE_MS);
  await wakeDue(agentService);
  expect(turns(agent)).toHaveLength(2);
  expect(turns(agent).at(-1)?.cause).toBe("event");
  expect(fake.said.at(-1)?.message.match(/call\.ended/g)).toHaveLength(2);
});

test("a call the agent's own wait and its matter's both want wakes the matter's, once, poll after poll", async () => {
  const { agent, calls, agentService, heard, poll, queued } = await calling();
  const matter = openAssignment(agentService, agent, {
    matter: "obs_test_call",
    openedBy: "owner",
  });
  writeWait(
    agentService.db,
    matter,
    { events: [ANA], reason: "r", until: ahead(DAY) },
    false
  );
  calls.push(call(5));
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 30, "c2")],
  });
  advance(60 * MIN);
  await poll();
  await poll();
  expect(queued()).toEqual([]);
  expect(queuedEvents(agentService.db, matter).map((e) => e.event_id)).toEqual([
    "whatsapp:call5.ended",
  ]);
});

// recorded-call-woke-twice: a recorded call used to wake its agent as call.ended and again as matter.related.
// With matter-net retired as a waker (#2443, C2), polling a recorded call queues call.ended once and never matter.related.
test("recorded-call-woke-twice: a recorded call wakes its agent once as call.ended and never as matter.related", async () => {
  const { agent, calls, agentService, heard, poll } = await calling();
  calls.push(call(5));
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j1", 1, 9), turn("j2", 0, 30, "c2")],
  });
  advance(60 * MIN);
  await poll();
  await poll();
  expect(
    queuedEvents(agentService.db, asgOf(agentService, agent)).map((e) => e.name)
  ).toEqual(["call.ended"]);
});

// watch-hears-calls (his decision of 7 Dec 2026): an agent watching a chat or a person hears its calls, whatever words,
// app or side its filter narrows its messages to. Agents watching for a word used to miss every call.
test("watch-hears-calls: a wait on a chat's words hears that chat's call; a person's filter hears their calls in any app", async () => {
  const { agent, calls, agentService, heard, poll, queued } = await calling();
  writeWait(
    agentService.db,
    asgOf(agentService, agent),
    {
      events: [{ ...ANA, channels: ["telegram"], text_matches: "quote" }],
      reason: "the quote",
      until: ahead(DAY),
    },
    false
  );
  calls.push(call(5));
  heard({
    conversations: [conversation("c1"), conversation("c2")],
    jobs: [job("j1", 1), job("j2", 5)],
    turns: [turn("j1", 0, 6), turn("j2", 0, 30, "c2")],
  });
  advance(60 * MIN);
  await poll();
  expect(queued().map((e) => e.event_id)).toEqual(["whatsapp:call5.ended"]);
  const window = { after: at(0) };
  expect(
    callFilterOf({
      ...window,
      channels: ["whatsapp"],
      from_me: false,
      person: "Test Ana",
      text_matches: "quote",
    })
  ).toEqual({ ...window, person: "Test Ana" });
  // A filter on words alone, his own side, a quantity or only an event channel hears no call.
  for (const f of [
    { text_matches: "quote" },
    { from_me: true },
    { channels: ["payments"], person: "Test Ana" },
  ]) {
    expect(callFilterOf(f)).toBeNull();
  }
});
