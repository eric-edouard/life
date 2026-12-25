import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";

import { clock, DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { pushIdOf } from "../../core/push-id";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { MATTER_INDEX } from "../../memory/matters/matter-index";
import * as checks from "../../memory/needs-owner/owner-request-model";
import type { SubmittedRequestDetails } from "../../memory/owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import * as readPeopleModule from "../../memory/people/read-people";
import {
  CHAT_SEARCH,
  indexChatsOnce,
} from "../../memory/search/chat-search-index";
import * as memoryLock from "../../memory/store/memory-lock";
import { CORRECTIONS, MATTER_LOG } from "../../memory/store/memory-paths";
import * as sourcesModule from "../../memory/units/sources";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import { ChatMarksFile } from "../../records/chat-mark";
import { MatterEvent } from "../../records/matter-event";
import {
  chatMessage,
  fakeMessaging,
  fakePeople,
} from "../../test-data/messaging-fake";
import * as agentWorkModule from "../agents/agent-work";
import { AGENT_TOOLS } from "../http/tools/agent-tools";
import { messagingToolsOf } from "../http/tools/messaging-tools";
import { readPendingOwnerRequests } from "../open-requests/open-requests";
import {
  pushNewRequestsForOwner,
  pushNewRequestsIfChanged,
  SEEN,
} from "../owner-requests/owner-request-push";
import type { ChatReadDeps, MessagingSource } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import { chatListReader } from "./chat-list";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  changeLocalChatState,
  readChatMarks,
} from "./chat-marks";
import { chatPageReader } from "./chat-page";
import {
  hiddenSubjectsOf,
  isMatterHidden,
  isRefHidden,
  isRequestHidden,
  readHiddenInLifeSummary,
} from "./hidden-in-life";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const TAP = { clientId: "phone" } as const;

function makeSource(
  name: "whatsapp" | "telegram",
  label: string,
  fake: ReturnType<typeof fakeMessaging>
): MessagingSource {
  return {
    label,
    messaging: fake.reads,
    name,
  };
}

function makeDeps(
  sources: MessagingSource[],
  people: ReturnType<typeof fakePeople>
): ChatReadDeps {
  return {
    cards: () => [],
    chatPictures: () => ({}),
    deletions: () => NO_DELETIONS,
    fileTexts: () => new Map(),
    handlePictures: () => ({}),
    now: () => NOW,
    ownerRequestsStamp: () => "0",
    people: () => Promise.resolve(people),
    peopleStamp: () => "1",
    sources: () => sources,
    sync: () => ({ moved: [], reach: new Map(), seq: 0 }),
  };
}

function resetMarks() {
  rmSync(CHAT_MARKS, { force: true });
  rmSync(CHAT_READ_THROUGH, { force: true });
  rmSync(CHAT_SEARCH, { force: true });
  rmSync(SEEN, { force: true });
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  rmSync(MATTER_INDEX, { force: true });
  rmSync(`${MATTER_INDEX}-wal`, { force: true });
  rmSync(`${MATTER_INDEX}-shm`, { force: true });
}

async function spyPeopleWith(
  basePeople: ReturnType<typeof fakePeople>,
  holdersOf: (addr: string) => string[] = () => []
) {
  const real = await readPeopleModule.readPeople();
  return spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    ...real,
    canon: (ref: string) => ref,
    holdersOf,
    isGuess: basePeople.isGuess,
    nameOf: (ref: string) => basePeople.partyOf(ref).name,
    partyOf: basePeople.partyOf,
    refOf: (ref: string) => ref,
    resolve: basePeople.resolve,
  });
}

function spyMessagingSources(
  entries: {
    label: string;
    messaging: ReturnType<typeof fakeMessaging>["reads"];
    name: "whatsapp" | "telegram";
  }[]
) {
  const real = sourcesModule.enabledSources();
  const byName = new Map<string, (typeof entries)[number]>(
    entries.map((e) => [e.name, e])
  );
  const overrides = entries.map((e) => {
    const existing = real.find((s) => s.name === e.name);
    if (existing) {
      return { ...existing, messaging: e.messaging };
    }
    const base = real[0];
    if (!base) {
      throw new Error("no enabled sources available to clone");
    }
    return { ...base, label: e.label, messaging: e.messaging, name: e.name };
  });
  return spyOn(sourcesModule, "enabledSources").mockReturnValue([
    ...overrides,
    ...real.filter((s) => !byName.has(s.name)),
  ]);
}

describe("V10 Hide in Life — storage, identity folding, chat/group/person/matter visibility", () => {
  beforeEach(resetMarks);
  afterEach(resetMarks);

  test("hiding a resolved person hides linked chats across two networks, keeps unrelated namesake visible, and preserves independent chat/message/notify/archive marks on unhide", async () => {
    const waFake = fakeMessaging([
      { chat: "wa_northwind", members: ["+15550100001"], name: "Northwind" },
      {
        chat: "wa_northwind_other",
        members: ["+15550100099"],
        name: "Northwind",
      },
    ]);
    waFake.add(
      "wa_northwind",
      chatMessage({
        at: "2026-12-24T11:50:00.000Z",
        chat: "wa_northwind",
        id: "w1",
        sender: "+15550100001",
        text: "See you tonight",
      })
    );
    waFake.through("wa_northwind", { unread: 2 });
    waFake.add(
      "wa_northwind_other",
      chatMessage({
        at: "2026-12-24T11:40:00.000Z",
        chat: "wa_northwind_other",
        id: "w2",
        sender: "+15550100099",
        text: "Unrelated namesake",
      })
    );
    waFake.through("wa_northwind_other", { unread: 1 });

    const tgFake = fakeMessaging([
      {
        chat: "tg_northwind",
        members: ["tg_northwind_handle"],
        name: "Northwind",
      },
    ]);
    tgFake.add(
      "tg_northwind",
      chatMessage({
        at: "2026-12-24T11:55:00.000Z",
        chat: "tg_northwind",
        id: "t1",
        sender: "tg_northwind_handle",
        text: "Also sent on Telegram",
      })
    );
    tgFake.through("tg_northwind", { unread: 3 });

    const people = fakePeople(
      {
        "+15550100001": "person:northwind-one",
        "+15550100099": "person:northwind-two",
        tg_northwind_handle: "person:northwind-one",
      },
      {
        "person:northwind-one": { name: "Northwind" },
        "person:northwind-two": { name: "Northwind" },
      }
    );
    const deps = makeDeps(
      [
        makeSource("whatsapp", "WhatsApp", waFake),
        makeSource("telegram", "Telegram", tgFake),
      ],
      people
    );
    const list = chatListReader(chatFoldReader(deps));

    // Set independent marks first: notify on person, archive + per-message hide + independent chat hide on WA chat.
    await changeLocalChatState(
      { notify: "quiet", person: "person:northwind-one" },
      TAP
    );
    await changeLocalChatState(
      {
        archived: true,
        chats: [{ chat: "chat:whatsapp|wa_northwind" }],
        hide: ["msg:whatsapp|w1"],
        hiddenInLife: true,
      },
      TAP
    );

    // Hide the resolved person.
    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind-one" },
      TAP,
      undefined,
      (ref) => ref
    );

    const hiddenList = await list({ merged: true }, true);
    expect("chats" in hiddenList).toBe(true);
    if (!("chats" in hiddenList)) throw new Error("expected chats");
    // Both WA and TG chats for person:northwind-one are hidden; unrelated namesake person:northwind-two stays visible.
    expect(hiddenList.chats.map((c) => c.person)).toEqual([
      "person:northwind-two",
    ]);
    expect(hiddenList.unreadChats).toBe(1);
    expect(hiddenList.archivedCount).toBe(0);
    expect(
      hiddenList.networkReach.find((n) => n.source === "telegram")?.unread
    ).toBe(0);
    expect(
      hiddenList.networkReach.find((n) => n.source === "whatsapp")?.unread
    ).toBe(1);

    // New arrival in hidden person's Telegram chat stays hidden.
    tgFake.add(
      "tg_northwind",
      chatMessage({
        at: "2026-12-24T11:59:00.000Z",
        chat: "tg_northwind",
        id: "t2",
        sender: "tg_northwind_handle",
        text: "Another message while hidden",
      })
    );
    const afterArrival = await list({ merged: true }, true);
    expect("chats" in afterArrival).toBe(true);
    if (!("chats" in afterArrival)) throw new Error("expected chats");
    expect(afterArrival.chats.map((c) => c.person)).toEqual([
      "person:northwind-two",
    ]);

    // Temporary reveal (includeHidden: true) surfaces hidden rows and moves version.
    const revealed = await list(
      { ifNot: afterArrival.version, includeHidden: true, merged: true },
      true
    );
    expect("chats" in revealed).toBe(true);
    if (!("chats" in revealed)) throw new Error("expected revealed chats");
    expect(
      revealed.chats
        .map((c) => c.person)
        .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))
    ).toEqual(["person:northwind-one", "person:northwind-two"]);

    // Show person:northwind-one again: Telegram chat returns, independent WA chat hide + archive + message hide + notify stay intact!
    await changeLocalChatState(
      { hiddenInLife: false, person: "person:northwind-one" },
      TAP,
      undefined,
      (ref) => ref
    );

    const afterShow = await list({ merged: true }, true);
    expect("chats" in afterShow).toBe(true);
    if (!("chats" in afterShow)) throw new Error("expected chats after show");
    const northwindRow = afterShow.chats.find(
      (c) => c.person === "person:northwind-one"
    );
    expect(northwindRow?.merged?.map((m) => m.ref)).toEqual([
      "chat:telegram|tg_northwind",
    ]);

    const marksAfter = readChatMarks(NOW);
    expect(marksAfter.people["person:northwind-one"]?.notify).toBe("quiet");
    expect(
      marksAfter.people["person:northwind-one"]?.hiddenInLife
    ).toBeUndefined();
    expect(marksAfter.chats["chat:whatsapp|wa_northwind"]?.hiddenInLife).toBe(
      true
    );
    expect(marksAfter.chats["chat:whatsapp|wa_northwind"]?.archived).toBe(true);
    expect(marksAfter.chats["chat:whatsapp|wa_northwind"]?.hidden).toEqual([
      "w1",
    ]);
  });

  test("shared group chat stays visible while suppressing hidden person's messages, quotes, reactions, preview and member name", async () => {
    const waFake = fakeMessaging([
      {
        chat: "grp_1",
        isGroup: true,
        members: ["+15550100001", "+15550100002"],
        name: "Weekend crew",
      },
    ]);
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:00:00.000Z",
        chat: "grp_1",
        id: "g1",
        sender: "+15550100002",
        senderName: "Alder",
        text: "Bringing croissants",
      })
    );
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:10:00.000Z",
        chat: "grp_1",
        id: "g2",
        sender: "+15550100001",
        senderName: "Northwind",
        text: "Secret message from Northwind",
      })
    );
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:12:00.000Z",
        chat: "grp_1",
        id: "g3",
        reactions: [
          { fromMe: false, key: "👍", sender: "+15550100001" },
          { fromMe: false, key: "👍", sender: "+15550100002" },
        ],
        replyTo: "g2",
        sender: "+15550100002",
        senderName: "Alder",
        text: "Sounds good",
      })
    );
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:20:00.000Z",
        chat: "grp_1",
        id: "g4",
        sender: "+15550100001",
        senderName: "Northwind",
        text: "Latest message by hidden person",
      })
    );

    const people = fakePeople(
      {
        "+15550100001": "person:northwind",
        "+15550100002": "person:alder",
      },
      {
        "person:northwind": { name: "Northwind" },
        "person:alder": { name: "Alder" },
      }
    );
    const waSource = makeSource("whatsapp", "WhatsApp", waFake);
    indexChatsOnce([waSource], NO_DELETIONS);
    const deps = makeDeps([waSource], people);
    const readFold = chatFoldReader(deps);
    const list = chatListReader(readFold);
    const page = chatPageReader(readFold, () => []);

    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      TAP,
      undefined,
      (ref) => ref
    );

    const listed = await list({}, true);
    expect("chats" in listed).toBe(true);
    if (!("chats" in listed)) throw new Error("expected chats");
    // Group stays visible, preview falls back to Alder's message instead of Northwind's newest.
    expect(listed.chats).toHaveLength(1);
    expect(listed.chats[0]?.name).toBe("Weekend crew");
    expect(listed.chats[0]?.last.preview).toBe("Sounds good");

    const opened = await page({ chat: "chat:whatsapp|grp_1" }, true);
    expect(opened.messages.map((m) => m.id)).toEqual([
      "msg:whatsapp|g3",
      "msg:whatsapp|g1",
    ]);
    // Reply to hidden person is redacted as gone, and reactions omit hidden sender.
    expect(opened.messages[0]?.replyTo).toEqual({
      gone: true,
      id: "msg:whatsapp|g2",
    });
    expect(opened.messages[0]?.reactions).toEqual([
      { count: 1, key: "👍", mine: false, names: ["Alder"] },
    ]);
    expect(
      "memberNames" in opened.chat ? opened.chat.memberNames : undefined
    ).toEqual(["Alder"]);

    // Temporary reveal shows all group messages again.
    const revealedPage = await page(
      { chat: "chat:whatsapp|grp_1", includeHidden: true },
      true
    );
    expect(revealedPage.messages.map((m) => m.id)).toEqual([
      "msg:whatsapp|g4",
      "msg:whatsapp|g3",
      "msg:whatsapp|g2",
      "msg:whatsapp|g1",
    ]);
  });

  test("identity merges fold hidden state cleanly and unhiding clears merged aliases without losing notify", async () => {
    const canon = (ref: string) =>
      ref === "person:northwind-old" ? "person:northwind-canon" : ref;

    // Simulate an older stored mark written before merge.
    await changeLocalChatState(
      { notify: "quiet", person: "person:northwind-old" },
      TAP
    );
    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind-old" },
      TAP,
      undefined,
      (ref) => ref
    );

    const hidden = hiddenSubjectsOf(readChatMarks(NOW), canon);
    expect(hidden.people.has("person:northwind-canon")).toBe(true);

    // Unhiding canonical person clears the alias's hiddenInLife while keeping its notify!
    await changeLocalChatState(
      { hiddenInLife: false, person: "person:northwind-canon" },
      TAP,
      undefined,
      canon
    );
    const after = readChatMarks(NOW);
    expect(hiddenSubjectsOf(after, canon).people.size).toBe(0);
    expect(after.people["person:northwind-old"]?.notify).toBe("quiet");
  });

  test("matters hide and restore independently, and spoken/typed conversation inference is refused", async () => {
    // Conversation / agent inference cannot toggle Hide in Life.
    await expect(
      changeLocalChatState(
        { hiddenInLife: true, person: "person:northwind" },
        { from: "spoken", said: "we were talking about hide in life" },
        undefined,
        (ref) => ref
      )
    ).rejects.toThrow("Hide in Life can only be changed directly");

    await expect(
      changeLocalChatState(
        { hiddenInLife: true, matter: "matter_01" },
        { from: "typed", said: "hide matter_01" }
      )
    ).rejects.toThrow("Hide in Life can only be changed directly");

    // Self cannot be hidden.
    await expect(
      changeLocalChatState(
        { hiddenInLife: true, person: "person:me" },
        TAP,
        undefined,
        (ref) => ref
      )
    ).rejects.toThrow("cannot hide yourself");

    // App tap hides and shows a Matter cleanly, and schema parses strictly.
    await changeLocalChatState(
      { hiddenInLife: true, matter: "matter_01" },
      TAP
    );
    const file = ChatMarksFile.parse(readChatMarks(NOW));
    expect(file.matters?.matter_01?.hiddenInLife).toBe(true);

    const hidden = hiddenSubjectsOf(file);
    expect(isMatterHidden(hidden, (r) => r, { id: "matter_01" })).toBe(true);
    expect(isMatterHidden(hidden, (r) => r, { id: "matter_02" })).toBe(false);
    expect(
      isRequestHidden(hidden, (r) => r, { matter: { id: "matter_01" } })
    ).toBe(true);
    expect(isRefHidden(hidden, (r) => r, "life:matter_01/thread")).toBe(true);

    await changeLocalChatState(
      { hiddenInLife: false, matter: "matter_01" },
      TAP
    );
    const restored = readChatMarks(NOW);
    expect(restored.matters).toBeUndefined();
  });

  test("push suppression removes delivered alerts on hide, suppresses new pushes, and avoids duplicate backlogged notifications on unhide", async () => {
    const pushSpy = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(
      true
    );
    const makeCard = (
      ref: string,
      pushId: string,
      question: string
    ): checks.OpenRequestForOwner => ({
      about: [],
      asker: "Life",
      at: null,
      cardVersion: "v1",
      clips: [],
      confirm: [],
      context: null,
      deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
      draft: null,
      goal: null,
      group: "agent question",
      isWaitingOnOwner: true,
      kind: "agent question",
      lifeLinks: [],
      likelyPeople: [],
      links: [],
      matter: { id: "matter_secret", name: "Private errand" },
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: [],
      pushId,
      question,
      ref,
      ridesOn: {
        matterIds: ["matter_secret"],
        matters: 1,
        observations: 0,
        pages: 0,
      },
      said: null,
      since: null,
      subject: null,
      title: "Private errand",
    });
    const cardOne = makeCard("dec_hidden_1", "0000000000000001", "Approve?");
    const cardTwo = makeCard("dec_hidden_2", "0000000000000002", "Follow up?");
    let currentOpen = [cardOne];
    const lookSpy = spyOn(checks, "readRequestsForOwner").mockImplementation(
      () => Promise.resolve(currentOpen)
    );
    try {
      // First look baselines cardOne as open (no push on first run).
      await pushNewRequestsForOwner();
      expect(pushSpy).not.toHaveBeenCalled();

      // Hide matter_secret -> next look removes cardOne's delivered notification from the phone.
      await changeLocalChatState(
        { hiddenInLife: true, matter: "matter_secret" },
        TAP
      );
      await pushNewRequestsForOwner();
      expect(pushSpy).toHaveBeenCalledWith({
        kind: "requestsForOwner.removed",
        removed: ["0000000000000001"],
      });
      pushSpy.mockClear();

      // New cardTwo arrives while hidden -> NO push sent!
      currentOpen = [cardOne, cardTwo];
      await pushNewRequestsForOwner();
      expect(pushSpy).not.toHaveBeenCalled();

      // Show matter_secret again -> NO duplicate backlogged push fires for cardTwo!
      await changeLocalChatState(
        { hiddenInLife: false, matter: "matter_secret" },
        TAP
      );
      await pushNewRequestsForOwner();
      expect(pushSpy).not.toHaveBeenCalled();
    } finally {
      lookSpy.mockRestore();
      pushSpy.mockRestore();
    }
  });

  test("search_chat_messages suppresses hidden people and chats from both named chats and hits while keeping namesakes and non-hidden group senders", async () => {
    const waFake = fakeMessaging([
      { chat: "wa_northwind", members: ["+15550100001"], name: "Northwind" },
      { chat: "wa_other", members: ["+15550100099"], name: "Northwind" },
      {
        chat: "grp_1",
        isGroup: true,
        members: ["+15550100001", "+15550100002"],
        name: "Crew",
      },
    ]);
    waFake.add(
      "wa_northwind",
      chatMessage({
        at: "2026-12-24T11:00:00.000Z",
        chat: "wa_northwind",
        id: "m1",
        sender: "+15550100001",
        senderName: "Northwind",
        text: "secret-dinner-plan",
      })
    );
    waFake.add(
      "wa_other",
      chatMessage({
        at: "2026-12-24T11:01:00.000Z",
        chat: "wa_other",
        id: "m2",
        sender: "+15550100099",
        senderName: "Northwind",
        text: "secret-dinner-plan",
      })
    );
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:02:00.000Z",
        chat: "grp_1",
        id: "m3",
        sender: "+15550100001",
        senderName: "Northwind",
        text: "secret-dinner-plan",
      })
    );
    waFake.add(
      "grp_1",
      chatMessage({
        at: "2026-12-24T11:03:00.000Z",
        chat: "grp_1",
        id: "m4",
        sender: "+15550100002",
        senderName: "Alder",
        text: "secret-dinner-plan",
      })
    );

    const people = fakePeople(
      {
        "+15550100001": "person:northwind-one",
        "+15550100002": "person:alder",
        "+15550100099": "person:northwind-two",
      },
      {
        "person:northwind-one": { name: "Northwind" },
        "person:northwind-two": { name: "Northwind" },
        "person:alder": { name: "Alder" },
      }
    );
    const waSource = makeSource("whatsapp", "WhatsApp", waFake);
    indexChatsOnce([waSource], NO_DELETIONS);
    const deps = makeDeps([waSource], people);
    const tools = messagingToolsOf(deps);
    const searchTool = tools.find((t) => t.name === "search_chat_messages");
    if (!searchTool) throw new Error("missing search_chat_messages");

    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind-one" },
      TAP,
      undefined,
      (ref) => ref
    );

    const caller: Parameters<typeof searchTool.run>[1] = {
      can: {
        actsOnHisTurnOnly: false,
        isHisRead: true,
        requiresSaid: false,
        word: "his",
        writesQuietLine: false,
      },
      isHisPhone: false,
      reader: { clientId: "phone", kind: "app" },
      report: () => {},
      server: {
        mcp: new McpServer({ name: "test", version: "0.0.0" }),
        mode: "connector",
        pages: new Map(),
      },
    };

    const readRefs = (answer: unknown, key: "chats" | "hits"): string[] => {
      if (typeof answer !== "object" || answer === null) {
        return [];
      }
      const list: unknown = Reflect.get(answer, key);
      if (!Array.isArray(list)) {
        return [];
      }
      return list.flatMap((entry: unknown) => {
        if (typeof entry !== "object" || entry === null) {
          return [];
        }
        if (
          key === "chats" &&
          "ref" in entry &&
          typeof entry.ref === "string"
        ) {
          return [entry.ref];
        }
        if (
          key === "hits" &&
          "message" in entry &&
          typeof entry.message === "object" &&
          entry.message !== null &&
          "id" in entry.message &&
          typeof entry.message.id === "string"
        ) {
          return [entry.message.id];
        }
        return [];
      });
    };

    const byName = await searchTool.run({ q: "Northwind" }, caller);
    expect(readRefs(byName, "chats")).toEqual(["chat:whatsapp|wa_other"]);

    const byWord = await searchTool.run({ q: "secret-dinner-plan" }, caller);
    // Excludes hidden person's direct chat (m1) and group message (m3); keeps namesake (m2) and Alder's group message (m4).
    expect(
      readRefs(byWord, "hits").toSorted((a, b) => a.localeCompare(b))
    ).toEqual(["msg:whatsapp|m2", "msg:whatsapp|m4"]);

    // Temporary reveal surfaces all matches again.
    const revealed = await searchTool.run(
      { includeHidden: true, q: "secret-dinner-plan" },
      caller
    );
    expect(
      readRefs(revealed, "hits").toSorted((a, b) => a.localeCompare(b))
    ).toEqual([
      "msg:whatsapp|m1",
      "msg:whatsapp|m2",
      "msg:whatsapp|m3",
      "msg:whatsapp|m4",
    ]);
  });

  test("readHiddenInLifeSummary returns affectedMatters for matters linked to hidden people or hidden chats, separate from explicit matters", async () => {
    const waFake = fakeMessaging([
      {
        chat: "15550100088@s.whatsapp.net",
        members: ["+15550100088"],
        name: "Cedar",
      },
      {
        chat: "grp_secret@g.us",
        isGroup: true,
        members: ["+15550100002", "+15550100003"],
        name: "Secret Crew",
      },
    ]);
    const origKey = waFake.reads.readChatKeyOf;
    waFake.reads.readChatKeyOf = () => (key: string) =>
      key === "999@lid" ? "15550100088@s.whatsapp.net" : origKey()(key);

    const basePeople = fakePeople(
      {
        "+15550100001": "person:northwind",
        "+15550100002": "person:alder",
        "+15550100088": "person:cedar",
      },
      {
        "person:northwind": { name: "Northwind" },
        "person:alder": { name: "Alder" },
        "person:cedar": { name: "Cedar" },
      }
    );
    const peopleSpy = await spyPeopleWith(basePeople);

    try {
      // Empty fast path includes empty affectedMatters.
      expect(await readHiddenInLifeSummary([], NOW)).toEqual({
        affectedMatters: [],
        chats: [],
        matters: [],
        people: [],
      });

      const openedAt = "2026-12-24T10:00:00.000Z";
      const writeOpened = (e: MatterEvent) =>
        appendJsonl(MATTER_LOG, MatterEvent, [e]);
      // Explicit hidden matter (must stay in explicit `matters` only, never duplicated in `affectedMatters`).
      writeOpened({
        at: openedAt,
        by: "model",
        goal: "Explicitly hidden matter",
        id: "mev_000000000001",
        kind: "opened",
        matterId: "matter_000000000001",
        origin: "inferred",
        people: ["person:northwind"],
        primary: {
          at: openedAt,
          channel: "gmail",
          ref: "msg:gmail|gmail:t1/m1",
        },
        projects: [],
        title: "Explicit secret",
      });
      // Multi-person matter involving hidden person (no `onlyParty`) -> must appear in `affectedMatters`.
      writeOpened({
        at: openedAt,
        by: "model",
        goal: "Joint trip with Northwind and Alder",
        id: "mev_000000000002",
        kind: "opened",
        matterId: "matter_000000000002",
        origin: "inferred",
        people: ["person:northwind", "person:alder"],
        primary: {
          at: openedAt,
          channel: "gmail",
          ref: "msg:gmail|gmail:t2/m2",
        },
        projects: [],
        title: "Joint trip",
      });
      // Reply matter linked to a hidden chat via folded @lid chat key -> must appear in `affectedMatters`.
      writeOpened({
        at: openedAt,
        by: "model",
        goal: "Reply in Cedar chat",
        id: "mev_000000000003",
        kind: "opened",
        matterId: "matter_000000000003",
        matterKey: "reply:999@lid",
        origin: "inferred",
        people: ["person:cedar"],
        primary: {
          at: openedAt,
          channel: "whatsapp",
          ref: "msg:whatsapp|whatsapp:999@lid/m1",
        },
        projects: [],
        title: "Reply to Cedar",
      });
      // Matter linked to a hidden group chat via cited message ref -> must appear in `affectedMatters`.
      writeOpened({
        at: openedAt,
        by: "model",
        goal: "Book table for Secret Crew",
        id: "mev_000000000004",
        kind: "opened",
        matterId: "matter_000000000004",
        origin: "inferred",
        people: ["person:alder"],
        primary: {
          at: openedAt,
          channel: "whatsapp",
          ref: "msg:whatsapp|whatsapp:grp_secret@g.us/m9",
        },
        projects: [],
        title: "Crew booking",
      });
      // Unrelated visible matter -> must appear in neither `matters` nor `affectedMatters`.
      writeOpened({
        at: openedAt,
        by: "model",
        goal: "Alder coffee",
        id: "mev_000000000005",
        kind: "opened",
        matterId: "matter_000000000005",
        origin: "inferred",
        people: ["person:alder"],
        primary: {
          at: openedAt,
          channel: "gmail",
          ref: "msg:gmail|gmail:t5/m5",
        },
        projects: [],
        title: "Coffee with Alder",
      });

      const messagingOf = (source: string) =>
        source === "whatsapp" ? waFake.reads : undefined;
      await changeLocalChatState(
        { hiddenInLife: true, matter: "matter_000000000001" },
        TAP,
        messagingOf
      );
      await changeLocalChatState(
        { hiddenInLife: true, person: "person:northwind" },
        TAP,
        messagingOf,
        (r) => r
      );
      await changeLocalChatState(
        {
          chats: [
            { chat: "chat:whatsapp|15550100088@s.whatsapp.net" },
            { chat: "chat:whatsapp|grp_secret@g.us" },
          ],
          hiddenInLife: true,
        },
        TAP,
        messagingOf
      );

      const summary = await readHiddenInLifeSummary([], NOW, messagingOf);
      expect(summary.matters.map((m) => m.id)).toEqual(["matter_000000000001"]);
      expect(summary.affectedMatters).toEqual([
        "matter_000000000002",
        "matter_000000000003",
        "matter_000000000004",
      ]);
      expect(summary.affectedMatters).not.toContain("matter_000000000001");
      expect(summary.affectedMatters).not.toContain("matter_000000000005");
    } finally {
      peopleSpy.mockRestore();
    }
  });

  test("read_agent_work hides running and finished work on matters linked to hidden people/chats while includeHidden reveals it", async () => {
    const basePeople = fakePeople(
      { "+15550100001": "person:northwind", "+15550100002": "person:alder" },
      {
        "person:northwind": { name: "Northwind" },
        "person:alder": { name: "Alder" },
      }
    );
    const openedAt = "2026-12-24T10:00:00.000Z";
    appendJsonl(MATTER_LOG, MatterEvent, [
      {
        at: openedAt,
        by: "model",
        goal: "Follow up with Northwind",
        id: "mev_000000000011",
        kind: "opened",
        matterId: "matter_000000000011",
        origin: "inferred",
        people: ["person:northwind", "person:alder"],
        primary: {
          at: openedAt,
          channel: "gmail",
          ref: "msg:gmail|gmail:t11/m11",
        },
        projects: [],
        title: "Hidden person matter",
      },
      {
        at: openedAt,
        by: "model",
        goal: "Follow up with Alder",
        id: "mev_000000000012",
        kind: "opened",
        matterId: "matter_000000000012",
        origin: "inferred",
        people: ["person:alder"],
        primary: {
          at: openedAt,
          channel: "gmail",
          ref: "msg:gmail|gmail:t12/m12",
        },
        projects: [],
        title: "Visible matter",
      },
    ]);
    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      TAP,
      undefined,
      (r) => r
    );

    const makeWork = (
      matter: string | null,
      title: string,
      turn: number
    ): agentWorkModule.AgentWork => ({
      doing: "Drafting reply",
      endedAt: null,
      eta: null,
      isSilent: false,
      isStarting: false,
      matter,
      outcome: null,
      runsOn: { driver: "codex", label: "Codex", model: null },
      since: openedAt,
      steps: null,
      title,
      turn,
    });
    const allWork: agentWorkModule.AgentWorkNow = {
      finished: [
        {
          ...makeWork("matter_000000000011", "Hidden finished", 1),
          endedAt: openedAt,
          outcome: "done",
        },
        {
          ...makeWork("matter_000000000012", "Visible finished", 2),
          endedAt: openedAt,
          outcome: "done",
        },
      ],
      running: [
        makeWork("matter_000000000011", "Hidden running", 3),
        makeWork("matter_000000000012", "Visible running", 4),
      ],
    };

    const peopleSpy = await spyPeopleWith(basePeople);
    const workSpy = spyOn(agentWorkModule, "readAgentWork").mockImplementation(
      (_now, isHidden) => ({
        finished: allWork.finished.filter(
          (w) => !(w.matter !== null && isHidden?.(w.matter) === true)
        ),
        running: allWork.running.filter(
          (w) => !(w.matter !== null && isHidden?.(w.matter) === true)
        ),
      })
    );
    const tool = AGENT_TOOLS.find((t) => t.name === "read_agent_work");
    if (!tool) throw new Error("missing read_agent_work");
    const caller = {
      can: {
        actsOnHisTurnOnly: false,
        isHisRead: true,
        requiresSaid: false,
        word: "his" as const,
        writesQuietLine: false,
      },
      isHisPhone: true,
      reader: { clientId: "phone", kind: "app" as const },
      report: () => {},
      server: {
        mcp: new McpServer({ name: "test", version: "0.0.0" }),
        mode: "connector" as const,
        pages: new Map(),
      },
    };
    const matterIdsOf = (
      answer: unknown,
      key: "finished" | "running"
    ): (string | null)[] => {
      if (typeof answer !== "object" || answer === null) return [];
      const list: unknown = Reflect.get(answer, key);
      if (!Array.isArray(list)) return [];
      return list.flatMap((item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "matter" in item &&
        (typeof item.matter === "string" || item.matter === null)
          ? [item.matter]
          : []
      );
    };
    try {
      const hiddenView = await tool.run({}, caller);
      expect(matterIdsOf(hiddenView, "running")).toEqual([
        "matter_000000000012",
      ]);
      expect(matterIdsOf(hiddenView, "finished")).toEqual([
        "matter_000000000012",
      ]);

      const revealed = await tool.run({ includeHidden: true }, caller);
      expect(matterIdsOf(revealed, "running")).toEqual([
        "matter_000000000011",
        "matter_000000000012",
      ]);
      expect(matterIdsOf(revealed, "finished")).toEqual([
        "matter_000000000011",
        "matter_000000000012",
      ]);
    } finally {
      workSpy.mockRestore();
      peopleSpy.mockRestore();
    }
  });

  test("pushNewRequestsIfChanged while memory lock is held suppresses hidden subject, matter party, mailParty and chat draft cards", async () => {
    const waFake = fakeMessaging([
      {
        chat: "15550100001@s.whatsapp.net",
        members: ["+15550100001"],
        name: "Northwind",
      },
    ]);
    waFake.add(
      "15550100001@s.whatsapp.net",
      chatMessage({
        at: "2026-12-24T11:00:00.000Z",
        chat: "15550100001@s.whatsapp.net",
        id: "w1",
        sender: "+15550100001",
        text: "Hi",
      })
    );
    const origKey = waFake.reads.readChatKeyOf;
    waFake.reads.readChatKeyOf = () => (key: string) =>
      key === "777@lid" ? "15550100001@s.whatsapp.net" : origKey()(key);

    const basePeople = fakePeople(
      {
        "+15550100001": "person:northwind",
        "northwind@example.com": "person:northwind",
        "alder@example.com": "person:alder",
      },
      {
        "person:northwind": { name: "Northwind" },
        "person:alder": { name: "Alder" },
      }
    );

    const nowIso = clock().toISOString();
    const deadlineIso = new Date(clock().getTime() + 2 * DAY).toISOString();
    appendJsonl(MATTER_LOG, MatterEvent, [
      {
        at: nowIso,
        by: "model",
        goal: "Matter with Northwind",
        id: "mev_000000000021",
        kind: "opened",
        matterId: "matter_000000000021",
        origin: "inferred",
        people: ["person:northwind"],
        primary: {
          at: nowIso,
          channel: "gmail",
          ref: "msg:gmail|gmail:t21/m21",
        },
        projects: [],
        title: "Northwind errand",
      },
    ]);

    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      TAP,
      undefined,
      (r) => r
    );

    const pushSpy = spyOn(voiceServerPush, "notifyPhone").mockResolvedValue(
      true
    );
    const lockSpy = spyOn(memoryLock, "isLocked").mockReturnValue(true);
    const lookSpy = spyOn(checks, "readRequestsForOwner").mockResolvedValue([]);
    const peopleSpy = await spyPeopleWith(basePeople, (addr) =>
      addr === "northwind@example.com"
        ? ["person:northwind"]
        : addr === "alder@example.com"
          ? ["person:alder"]
          : []
    );
    const sourcesSpy = spyMessagingSources([
      { label: "WhatsApp", messaging: waFake.reads, name: "whatsapp" },
    ]);

    try {
      // Baseline SEEN so subsequent locked pass pushes genuinely new visible cards.
      lockSpy.mockReturnValue(false);
      await pushNewRequestsIfChanged();
      lockSpy.mockReturnValue(true);
      pushSpy.mockClear();

      const writeCard = (
        id: string,
        extra: Partial<SubmittedRequestDetails>
      ): void => {
        appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
          {
            ask: "Confirm action",
            asker: "worker",
            at: nowIso,
            context: "Context",
            deadline: deadlineIso,
            id,
            kind: "asked",
            links: [],
            onSilence: null,
            options: [
              { id: "yes", label: "Yes" },
              { id: "no", label: "No" },
            ],
            question: "Go ahead?",
            recommended: "yes",
            schemaVersion: OWNER_REQUESTS_VERSION,
            title: id,
            ...extra,
          },
          {
            at: nowIso,
            id,
            kind: "delivered",
            schemaVersion: OWNER_REQUESTS_VERSION,
            verdict: "deliver",
          },
        ]);
      };

      // 1. Hidden subject directly.
      writeCard("dec_0000000000a1", { subject: "person:northwind" });
      // 2. Hidden matter onlyParty / linked person (matter itself NOT explicitly hidden).
      writeCard("dec_0000000000a2", { matter: "matter_000000000021" });
      // 3. Hidden mail recipient (mailParty).
      writeCard("dec_0000000000a3", {
        draft: {
          channel: "gmail",
          subject: "Hello",
          text: "Checking in",
          to: "northwind@example.com",
        },
      });
      // 4. Hidden WhatsApp chat via unfolded @lid draft.
      writeCard("dec_0000000000a4", {
        draft: {
          channel: "whatsapp",
          chat: "777@lid",
          text: "Ping",
          to: "Northwind",
        },
      });
      // 5. Unrelated visible card -> MUST still push while locked.
      writeCard("dec_0000000000a5", {
        draft: {
          channel: "gmail",
          subject: "Coffee",
          text: "See you soon",
          to: "alder@example.com",
        },
      });

      await pushNewRequestsIfChanged();
      expect(pushSpy).toHaveBeenCalledTimes(1);
      expect(pushSpy).toHaveBeenCalledWith({
        kind: "requestForOwner.new",
        level: "active",
        pushId: pushIdOf("dec_0000000000a5"),
      });
    } finally {
      sourcesSpy.mockRestore();
      peopleSpy.mockRestore();
      lookSpy.mockRestore();
      lockSpy.mockRestore();
      pushSpy.mockRestore();
    }
  });

  test("readPendingOwnerRequests folds chat keys, resolves opaque 1:1 chats via summary (not raw chat ID) including NSE pushId, and preserves agent access", async () => {
    const waFake = fakeMessaging([
      {
        chat: "15550100088@s.whatsapp.net",
        members: ["+15550100088"],
        name: "Cedar",
      },
    ]);
    const origKey = waFake.reads.readChatKeyOf;
    waFake.reads.readChatKeyOf = () => (key: string) =>
      key === "555@lid" ? "15550100088@s.whatsapp.net" : origKey()(key);

    const tgFake = fakeMessaging([
      {
        chat: "tg_opaque_room_1",
        isGroup: false,
        members: ["tg_northwind_handle"],
        name: "Northwind",
      },
      {
        chat: "tg_northwind_handle",
        isGroup: true,
        members: ["tg_alder_handle", "tg_other_handle"],
        name: "Visible group with colliding chat ID",
      },
    ]);
    tgFake.add(
      "tg_opaque_room_1",
      chatMessage({
        at: "2026-12-24T11:00:00.000Z",
        chat: "tg_opaque_room_1",
        id: "tm1",
        sender: "tg_northwind_handle",
        text: "Private DM",
      })
    );
    tgFake.add(
      "tg_northwind_handle",
      chatMessage({
        at: "2026-12-24T11:05:00.000Z",
        chat: "tg_northwind_handle",
        id: "tm2",
        sender: "tg_alder_handle",
        text: "Group update",
      })
    );

    const basePeople = fakePeople(
      {
        "+15550100088": "person:cedar",
        tg_northwind_handle: "person:northwind",
        tg_alder_handle: "person:alder",
      },
      {
        "person:northwind": { name: "Northwind" },
        "person:cedar": { name: "Cedar" },
        "person:alder": { name: "Alder" },
      }
    );

    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      TAP,
      undefined,
      (r) => r
    );
    await changeLocalChatState(
      {
        chats: [{ chat: "chat:whatsapp|555@lid" }],
        hiddenInLife: true,
      },
      TAP
    );

    const makeCard = (
      ref: string,
      pushId: string,
      draft: { channel: string; chat: string; to: string }
    ): checks.OpenRequestForOwner => ({
      about: [],
      asker: "Life",
      at: null,
      cardVersion: "v1",
      clips: [],
      confirm: [],
      context: null,
      deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
      draft: {
        channel: draft.channel,
        chat: draft.chat,
        text: "Draft text",
        to: draft.to,
      },
      goal: null,
      group: "agent question",
      isWaitingOnOwner: true,
      kind: "agent question",
      lifeLinks: [],
      likelyPeople: [],
      links: [],
      matter: null,
      notSent: null,
      onMatters: [],
      onSilence: null,
      options: [],
      pushId,
      question: "Send?",
      ref,
      ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
      said: null,
      since: null,
      subject: null,
      title: ref,
    });

    // 1. Folded chat key: stored mark is 555@lid, draft uses folded phone JID.
    const foldedCard = makeCard("dec_folded_1", "1111111111111111", {
      channel: "whatsapp",
      chat: "15550100088@s.whatsapp.net",
      to: "Cedar",
    });
    // 2. Opaque 1:1 Telegram chat ID whose sole member resolves to hidden person:northwind.
    const opaqueDmCard = makeCard("dec_opaque_dm", "2222222222222222", {
      channel: "telegram",
      chat: "tg_opaque_room_1",
      to: "Northwind",
    });
    // 3. Visible group whose raw chat ID happens to equal Northwind's handle (must NOT be mis-resolved as handle).
    const groupCard = makeCard("dec_group_visible", "3333333333333333", {
      channel: "telegram",
      chat: "tg_northwind_handle",
      to: "Visible group",
    });

    const peopleSpy = await spyPeopleWith(basePeople);
    const sourcesSpy = spyMessagingSources([
      { label: "WhatsApp", messaging: waFake.reads, name: "whatsapp" },
      { label: "Telegram", messaging: tgFake.reads, name: "telegram" },
    ]);
    const lookSpy = spyOn(checks, "ownerRequestsAndKeyNow").mockResolvedValue({
      generation: 1,
      key: "test-key",
      requestsForOwner: [foldedCard, opaqueDmCard, groupCard],
    });

    try {
      // Owner full list hides folded chat and opaque 1:1 DM, keeps visible group.
      const ownerList = await readPendingOwnerRequests(50, { his: true });
      expect("requestsForOwner" in ownerList).toBe(true);
      if (!("requestsForOwner" in ownerList)) throw new Error("expected list");
      expect(ownerList.requestsForOwner.map((c) => c.ref)).toEqual([
        "dec_group_visible",
      ]);

      // NSE pushId lookup must also hide both the folded chat card and opaque 1:1 DM card.
      const nseFolded = await readPendingOwnerRequests(1, {
        his: true,
        pushId: "1111111111111111",
      });
      expect(
        "requestsForOwner" in nseFolded && nseFolded.requestsForOwner
      ).toEqual([]);

      const nseOpaque = await readPendingOwnerRequests(1, {
        his: true,
        pushId: "2222222222222222",
      });
      expect(
        "requestsForOwner" in nseOpaque && nseOpaque.requestsForOwner
      ).toEqual([]);

      const nseVisible = await readPendingOwnerRequests(1, {
        his: true,
        pushId: "3333333333333333",
      });
      expect(
        "requestsForOwner" in nseVisible
          ? nseVisible.requestsForOwner.map((c) => c.ref)
          : []
      ).toEqual(["dec_group_visible"]);

      // Agent access (his: false) sees all cards untouched.
      const agentList = await readPendingOwnerRequests(50, { his: false });
      expect("requestsForOwner" in agentList).toBe(true);
      if (!("requestsForOwner" in agentList)) throw new Error("expected list");
      expect(agentList.requestsForOwner.map((c) => c.ref)).toEqual([
        "dec_folded_1",
        "dec_opaque_dm",
        "dec_group_visible",
      ]);
    } finally {
      lookSpy.mockRestore();
      sourcesSpy.mockRestore();
      peopleSpy.mockRestore();
    }
  });

  test("chat-page membersOf still excludes independently hidden chats when opening a hidden person directly unless includeHidden is set", async () => {
    const waFake = fakeMessaging([
      { chat: "wa_secret", members: ["+15550100001"], name: "Northwind" },
    ]);
    waFake.add(
      "wa_secret",
      chatMessage({
        at: "2026-12-24T11:50:00.000Z",
        chat: "wa_secret",
        id: "w1",
        sender: "+15550100001",
        text: "Independently hidden WhatsApp chat",
      })
    );
    const tgFake = fakeMessaging([
      {
        chat: "tg_normal",
        members: ["tg_northwind_handle"],
        name: "Northwind",
      },
    ]);
    tgFake.add(
      "tg_normal",
      chatMessage({
        at: "2026-12-24T11:55:00.000Z",
        chat: "tg_normal",
        id: "t1",
        sender: "tg_northwind_handle",
        text: "Telegram chat only hidden via person",
      })
    );

    const people = fakePeople(
      {
        "+15550100001": "person:northwind",
        tg_northwind_handle: "person:northwind",
      },
      { "person:northwind": { name: "Northwind" } }
    );
    const deps = makeDeps(
      [
        makeSource("whatsapp", "WhatsApp", waFake),
        makeSource("telegram", "Telegram", tgFake),
      ],
      people
    );
    const page = chatPageReader(chatFoldReader(deps), () => []);

    await changeLocalChatState(
      { hiddenInLife: true, person: "person:northwind" },
      TAP,
      undefined,
      (ref) => ref
    );
    await changeLocalChatState(
      { chats: [{ chat: "chat:whatsapp|wa_secret" }], hiddenInLife: true },
      TAP
    );

    // Direct open of hidden person without includeHidden: independently hidden WA chat stays excluded.
    const opened = await page({ person: "person:northwind" }, true);
    expect(opened.messages.map((m) => m.id)).toEqual(["msg:telegram|t1"]);
    expect(
      "merged" in opened.chat
        ? (opened.chat.merged?.map((m) => m.ref) ?? [])
        : []
    ).toEqual(["chat:telegram|tg_normal"]);

    // With includeHidden: true, independently hidden WA chat is also shown.
    const revealed = await page(
      { includeHidden: true, person: "person:northwind" },
      true
    );
    expect(revealed.messages.map((m) => m.id)).toEqual([
      "msg:telegram|t1",
      "msg:whatsapp|w1",
    ]);
  });
});
