import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/server";

import { clock, DAY } from "../../core/clock";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import * as checks from "../../memory/needs-owner/owner-request-model";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import {
  CHAT_SEARCH,
  indexChatsOnce,
} from "../../memory/search/chat-search-index";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import * as voiceServerPush from "../../phone-push/voice-server-push";
import { ChatMarksFile } from "../../records/chat-mark";
import {
  chatMessage,
  fakeMessaging,
  fakePeople,
} from "../../test-data/messaging-fake";
import { messagingToolsOf } from "../http/tools/messaging-tools";
import {
  pushNewRequestsForOwner,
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
});
