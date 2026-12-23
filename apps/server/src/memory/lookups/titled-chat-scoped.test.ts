import { Database } from "bun:sqlite";
import { describe, expect, it, setSystemTime } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { SourceEvent } from "../../records/source";
import { openBridged, openWhatsapp } from "../../sources/archive/archive-store";
import { bridgedMessaging } from "../../sources/bridges/bridged-chats";
import { handleKey } from "../../sources/contacts/contacts";
import { readImessage, toAppleNs } from "../../sources/imessage/imessage";
import { imessageMessaging } from "../../sources/imessage/imessage-chats";
import type { Descriptor } from "../../sources/shared/contract";
import { networkNamed } from "../../sources/shared/networks";
import { whatsappMessaging } from "../../sources/whatsapp/whatsapp-chats";
import { fakeMessaging, TAKES_ALL } from "../../test-data/messaging-fake";
import { explainedOf } from "../../test-data/query-plan-fixture";
import {
  IMESSAGE_STORE_SCHEMA,
  imessageFixture,
} from "../../test-data/store-fixtures";
import {
  readStyleWants,
  STYLE_WANTS,
} from "../communication-styles/style-wants";
import { readPeople } from "../people/read-people";
import { reindex } from "../search/index-writer";
import { CORRECTIONS, INDEX, UNITS } from "../store/memory-paths";
import { messageUnits } from "../units/build-units";
import { tablesOf } from "../units/sources";
import { PAGE } from "./chat-events";
import { readChatsPage } from "./words";

const NOW_ISO = "2026-12-10T12:00:00.000Z";
const MINUTE_MS = 60_000;
const EXTRA = 5;
const BULK_ROWS = 400;
const NOISE_OLD_ID = 999;
const NOISE_NEW_ID = 1000;
const MAX_LAZY_ROWS = 5;
const CURSOR_RE =
  /`chat` (?<chat>[^\s]+) with `before` (?<cursor>[^\s)]+)(?: and `from` (?<from>[^\s)]+))?/u;
const MATCHED_CHAT_RE = /\(matched chat:/gu;

const scopedDesc = (
  name: "messenger" | "whatsapp",
  held: readonly string[],
  messaging: Descriptor["messaging"]
): Descriptor => ({
  kind: "chat",
  label: name === "messenger" ? "Messenger" : "WhatsApp",
  messaging,
  name,
  read: (): SourceEvent[] => {
    throw new Error(`source-wide ${name} read must not run`);
  },
  send: {
    block: (): Promise<undefined> => Promise.resolve(undefined),
    holds: (ids: readonly string[]): string[] =>
      ids.filter((id) => held.includes(id)),
    limitMs: (): number => MINUTE_MS,
    refusal: (): Promise<undefined> => Promise.resolve(undefined),
    send: (): Promise<string[]> => Promise.resolve(["sent_scoped"]),
    takes: (): typeof TAKES_ALL => TAKES_ALL,
  },
  onMap: false,
  silentAfter: 0,
});

const clearStore = async (): Promise<void> => {
  await Promise.all([
    rm(UNITS, { force: true, recursive: true }),
    rm(INDEX, { force: true }),
    rm(CORRECTIONS, { force: true }),
    rm(STYLE_WANTS, { force: true }),
  ]);
};

const withCleanStore = async (run: () => Promise<void>): Promise<void> => {
  await clearStore();
  await reindex();
  try {
    setSystemTime(new Date(NOW_ISO));
    await run();
  } finally {
    setSystemTime();
    await clearStore();
  }
};

const writeWhatsappContacts = async (waDir: string): Promise<void> => {
  await mkdir(waDir, { recursive: true });
  const contacts = new Database(join(waDir, "ContactsV2.sqlite"));
  contacts.run(
    "create table ZWAADDRESSBOOKCONTACT (ZLID text, ZPHONENUMBER text)"
  );
  contacts.run(
    "insert into ZWAADDRESSBOOKCONTACT values ('99001@lid', '+33600000001')"
  );
  contacts.close();
};

const makeWhatsappAliasFixture = async (
  dir: string
): Promise<{
  desc: Descriptor;
  sources: ReturnType<typeof tablesOf>["CHATS"];
}> => {
  const waDir = join(dir, "wa");
  await writeWhatsappContacts(waDir);
  const db = openWhatsapp(dir);
  db.run(
    `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
     values ('w-lid-1', '99001@lid', 'Alias Harbor', '99001@lid', 'Sam', 0, '2026-05-14T08:30:00.000Z', 0, 'Message stored under lid', '', '2026-05-14T08:30:00.000Z'),
            ('w-phone-2', '33600000001@s.whatsapp.net', 'Alias Harbor', '33600000001@s.whatsapp.net', 'Sam', 0, '2026-05-14T08:35:00.000Z', 0, 'Message stored under phone', '', '2026-05-14T08:35:00.000Z')`
  );
  db.close();
  const messaging = whatsappMessaging({
    archive: dir,
    bridges: join(dir, "missing-bridges"),
    whatsapp: waDir,
  });
  const desc = scopedDesc(
    "whatsapp",
    ["33600000001@s.whatsapp.net"],
    messaging
  );
  return { desc, sources: tablesOf([desc]).CHATS };
};

const insertContinuationNoise = (
  db: ReturnType<typeof openBridged>,
  insert: ReturnType<ReturnType<typeof openBridged>["query"]>
): void => {
  insert.run(
    NOISE_OLD_ID,
    "$ev-noise",
    "!msgr-noise",
    "Unrelated Noise",
    "2019-01-01T00:00:00.000Z",
    "Noise",
    "2019-01-01T00:00:00.000Z"
  );
  insert.run(
    NOISE_NEW_ID,
    "$ev-noise-new",
    "!msgr-noise",
    "Unrelated Noise",
    "2026-05-14T09:00:00.000Z",
    "Noise newer",
    "2026-05-14T09:00:00.000Z"
  );
  db.run(
    "insert into files (chat, eventId, files) values ('!msgr-noise', '$ev-noise', 'not-valid-json')"
  );
};

const insertContinuationArchive = (dir: string): void => {
  const db = openBridged("messenger", dir);
  const baseMs = Date.parse("2026-05-14T08:00:00.000Z");
  const insert = db.query(
    `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, ?, 'u1', 'Sam', 0, ?, 'm.room.message', ?, 0, ?)`
  );
  insert.run(
    1,
    "$ev-1",
    "!msgr-cont",
    "Continue Harbor",
    "2026-05-13T08:00:00.000Z",
    "Line 1",
    "2026-05-13T08:00:00.000Z"
  );
  for (let i = 0; i < PAGE + EXTRA; i += 1) {
    const at = new Date(baseMs + i * MINUTE_MS).toISOString();
    insert.run(
      i + 2,
      `$ev-${i + 2}`,
      "!msgr-cont",
      "Continue Harbor",
      at,
      `Line ${i + 2}`,
      at
    );
  }
  insertContinuationNoise(db, insert);
  db.close();
};

const insertBulkArchive = (dir: string): void => {
  const db = openBridged("messenger", dir);
  const baseMs = Date.parse("2025-01-01T00:00:00.000Z");
  const insert = db.query(
    `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, ?, 'u1', 'Sam', 0, ?, 'm.room.message', 'bulk', 0, ?)`
  );
  const chats = ["!bulk-1", "!bulk-2", "!bulk-3"];
  for (const chat of chats) {
    for (let i = 0; i < BULK_ROWS; i += 1) {
      const at = new Date(baseMs + i * MINUTE_MS).toISOString();
      insert.run(i + 1, `$ev-${chat}-${i + 1}`, chat, `Noise ${chat}`, at, at);
    }
  }
  insert.run(
    1,
    "$ev-target",
    "!target",
    "Target Harbor",
    "2026-05-14T08:30:00.000Z",
    "2026-05-14T08:30:00.000Z"
  );
  db.close();
};

const indexUnitEvents = async (events: SourceEvent[]): Promise<void> => {
  const units = messageUnits(events, (await readPeople()).resolve).map(
    (b) => b.unit
  );
  await mkdir(UNITS, { recursive: true });
  await mkdir(dirname(INDEX), { recursive: true });
  const grouped = Map.groupBy(units, (u) => u.date);
  await Promise.all(
    [...grouped].map(([day, list]) =>
      writeFile(
        join(UNITS, `${day}.jsonl`),
        list.map((u) => `${JSON.stringify(u)}\n`).join("")
      )
    )
  );
  await reindex();
};

describe("titled chat WhatsApp alias normalization (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("keeps @lid archived messages when discovery returns the canonical phone JID and preserves original ids", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-wa-alias-"));
    try {
      const { desc, sources } = await makeWhatsappAliasFixture(dir);
      await withCleanStore(async () => {
        const byWho =
          (await readChatsPage({ who: "Alias Harbor" }, sources, [desc])) ?? "";
        expect(byWho).toContain("[id whatsapp:99001@lid/w-lid-1]");
        expect(byWho).toContain("Message stored under lid");
        expect(byWho).toContain("Message stored under phone");
        const byChat =
          (await readChatsPage(
            {
              before: "2026-12-10T00:00:00.000Z",
              chat: "33600000001@s.whatsapp.net",
            },
            sources,
            [desc]
          )) ?? "";
        expect(byChat).toContain("[id whatsapp:99001@lid/w-lid-1]");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("titled chat WhatsApp alias rename dedupe (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("deduplicates an indexed @lid unit against its canonical live phone JID and never restores a stale renamed title", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-wa-alias-rename-"));
    try {
      const { desc, sources } = await makeWhatsappAliasFixture(dir);
      await withCleanStore(async () => {
        await indexUnitEvents([
          {
            at: "2026-05-14T08:30:00.000Z",
            chat: "99001@lid",
            chatName: "Old Alias Harbor",
            fromMe: false,
            id: "whatsapp:99001@lid/w-lid-1",
            sender: "+33600000001",
            source: "whatsapp",
            text: "Message stored under lid",
          },
        ]);
        const current =
          (await readChatsPage({ who: "Alias Harbor" }, sources, [desc])) ?? "";
        expect(current.match(MATCHED_CHAT_RE)?.length).toBe(1);
        expect(current).toContain("[id whatsapp:99001@lid/w-lid-1]");
        const stale =
          (await readChatsPage({ who: "Old Alias Harbor" }, sources, [desc])) ??
          "";
        expect(stale).not.toContain("matched chat:");
        expect(stale).not.toContain("99001@lid");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

const runOfflineIndexedAliasProbe = async (
  dir: string,
  newerAt: string
): Promise<{ current: string; stale: string }> => {
  const { desc, sources } = await makeWhatsappAliasFixture(dir);
  const offlineDesc: Descriptor = {
    ...desc,
    messaging:
      desc.messaging === undefined
        ? undefined
        : {
            ...desc.messaging,
            chatList: (): ReturnType<
              NonNullable<Descriptor["messaging"]>["chatList"]
            > => {
              throw new Error("live chatList offline");
            },
          },
  };
  let current = "";
  let stale = "";
  await withCleanStore(async () => {
    await indexUnitEvents([
      {
        at: "2026-05-14T08:30:00.000Z",
        chat: "99001@lid",
        chatName: "Old Alias Harbor",
        fromMe: false,
        id: "whatsapp:99001@lid/w-lid-1",
        sender: "+33600000001",
        source: "whatsapp",
        text: "Message stored under lid",
      },
      {
        at: newerAt,
        chat: "33600000001@s.whatsapp.net",
        chatName: "New Alias Harbor",
        fromMe: false,
        id: "whatsapp:33600000001@s.whatsapp.net/w-phone-2",
        sender: "+33600000001",
        source: "whatsapp",
        text: "Message stored under phone",
      },
    ]);
    current =
      (await readChatsPage({ who: "New Alias Harbor" }, sources, [
        offlineDesc,
      ])) ?? "";
    stale =
      (await readChatsPage({ who: "Old Alias Harbor" }, sources, [
        offlineDesc,
      ])) ?? "";
  });
  return { current, stale };
};

describe("titled chat indexed alias dedupe when live fails (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("keeps only the newest canonical indexed title across days when live chatList throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-wa-indexed-cross-"));
    try {
      const crossDay = await runOfflineIndexedAliasProbe(
        dir,
        "2026-05-15T08:35:00.000Z"
      );
      expect(crossDay.current.match(MATCHED_CHAT_RE)?.length).toBe(1);
      expect(crossDay.stale).toContain("(could not read: whatsapp)");
      expect(crossDay.stale).not.toContain("matched chat:");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("breaks same-day indexed alias ties by unit timestamp when live chatList throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-wa-indexed-same-"));
    try {
      const sameDay = await runOfflineIndexedAliasProbe(
        dir,
        "2026-05-14T08:35:00.000Z"
      );
      expect(sameDay.current.match(MATCHED_CHAT_RE)?.length).toBe(1);
      expect(sameDay.current).toContain(
        'whatsapp 33600000001@s.whatsapp.net "New Alias Harbor"'
      );
      expect(sameDay.stale).not.toContain("matched chat:");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

describe("empty scoped chat ids (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("rejects empty scoped chat keys like phone: without reading or returning unrelated calls", async () => {
    let phoneCalls = 0;
    const sources = {
      phone: (): SourceEvent[] => {
        phoneCalls += 1;
        return [
          {
            at: "2026-12-09T10:00:00.000Z",
            chat: "+33600000009",
            fromMe: false,
            id: "phone:+33600000009/c1",
            sender: "+33600000009",
            source: "phone",
            text: "",
          },
        ];
      },
    };
    await withCleanStore(async () => {
      const page = (await readChatsPage({ chat: "phone:" }, sources, [])) ?? "";
      expect(phoneCalls).toBe(0);
      expect(page).not.toContain("+33600000009");
      expect(page).not.toContain("phone:+33600000009/c1");
    });
  });
});

describe("source-scoped metadata isolation (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("keeps source-scoped chat metadata isolated when Phone and iMessage share a handle", async () => {
    const shared = "+15550001111";
    const imLive = fakeMessaging([
      { chat: shared, members: [shared], name: "Sam Shared" },
    ]);
    imLive.add(shared, { at: "2026-12-09T10:00:00.000Z", id: "imessage:g1" });
    let imChatListCalls = 0;
    const imDesc: Descriptor = {
      ...scopedDesc("messenger", [shared], {
        ...imLive.reads,
        chatList: (...args): ReturnType<typeof imLive.reads.chatList> => {
          imChatListCalls += 1;
          return imLive.reads.chatList(...args);
        },
      }),
      label: "iMessage",
      name: "imessage",
    };
    const sources = { phone: (): SourceEvent[] => [] };
    await withCleanStore(async () => {
      const page =
        (await readChatsPage({ chat: `phone:${shared}` }, sources, [imDesc])) ??
        "";
      expect(page).not.toContain("iMessage:");
      expect(page).not.toContain("communication style");
      expect(imChatListCalls).toBe(0);
      expect(readStyleWants()).toHaveLength(0);
    });
  });
});

describe("style lookup failure isolation (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("preserves readable continuation history when chatList throws during style discovery", async () => {
    const chat = "!sample:example.invalid";
    const base = fakeMessaging([{ chat, members: ["m1"], name: "Sample" }]);
    const desc = scopedDesc("messenger", [chat], {
      ...base.reads,
      chatList: (): never => {
        throw new Error("synapse offline");
      },
      readEvents: (): SourceEvent[] => [
        {
          at: "2026-12-09T09:00:00.000Z",
          chat,
          chatName: "Sample",
          fromMe: false,
          id: `messenger:${chat}/m1`,
          sender: "m1",
          source: "messenger",
          text: "Continuation survived despite offline chatList",
        },
      ],
    });
    const sources = tablesOf([desc]).CHATS;
    await withCleanStore(async () => {
      const page =
        (await readChatsPage(
          {
            before: "2026-12-09T10:00:00.000Z",
            chat: `messenger:${chat}`,
          },
          sources,
          [desc]
        )) ?? "";
      expect(page).toContain("Continuation survived despite offline chatList");
    });
  });
});

const runContinuationCase = async (
  dir: string,
  from?: string
): Promise<{
  match: Record<string, string | undefined> | undefined;
  phoneCalls: number;
  second: string;
}> => {
  const messaging = bridgedMessaging(networkNamed("messenger"), {
    archive: dir,
    synapse: join(dir, "missing-synapse.db"),
  });
  const desc = scopedDesc("messenger", ["!msgr-cont"], messaging);
  let phoneCalls = 0;
  const sources = {
    ...tablesOf([desc]).CHATS,
    phone: (): SourceEvent[] => {
      phoneCalls += 1;
      return [];
    },
  };
  const first =
    (await readChatsPage({ from, who: "Continue Harbor" }, sources, [desc])) ??
    "";
  const match = CURSOR_RE.exec(first)?.groups;
  phoneCalls = 0;
  const second =
    (await readChatsPage(
      { before: match?.cursor, chat: match?.chat, from: match?.from },
      sources,
      [desc]
    )) ?? "";
  return { match, phoneCalls, second };
};

describe("titled chat continuation avoids source-wide 1970 reads (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("follows the suggested source-scoped chat + before cursor with zero Phone calls and preserves from bounds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-cont-scoped-"));
    try {
      insertContinuationArchive(dir);
      await withCleanStore(async () => {
        const full = await runContinuationCase(dir);
        expect(full.match?.chat).toBe("messenger:!msgr-cont");
        expect(full.phoneCalls).toBe(0);
        expect(full.second).toContain("[id messenger:!msgr-cont/1]");
        expect(full.second).not.toContain("Unrelated Noise");
        const bounded = await runContinuationCase(dir, "2026-05-14");
        expect(bounded.match?.from).toBe("2026-05-14");
        expect(bounded.second).toContain("[id messenger:!msgr-cont/2]");
        expect(bounded.second).not.toContain("[id messenger:!msgr-cont/1]");
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

const runLazyTitleProbe = async (
  dir: string
): Promise<{
  page: string;
  plans: string[];
  rowsChecked: number;
  singleRows: number;
}> => {
  insertBulkArchive(dir);
  const base = bridgedMessaging(networkNamed("messenger"), {
    archive: dir,
    synapse: join(dir, "missing-synapse.db"),
  });
  let singleRows = 0;
  const plans = explainedOf(() =>
    base.titleBefore?.("!bulk-1", new Date("2026-12-09T00:00:00.000Z"), () => {
      singleRows += 1;
      return false;
    })
  ).flatMap((q) => q.plan);
  let rowsChecked = 0;
  const messaging: NonNullable<Descriptor["messaging"]> = {
    ...base,
    titleBefore: (
      chat: string,
      before: Date,
      isHidden: (id: string) => boolean
    ): string | undefined =>
      base.titleBefore?.(chat, before, (id: string): boolean => {
        rowsChecked += 1;
        return isHidden(id);
      }),
  };
  const desc = scopedDesc("messenger", ["!target"], messaging);
  let page = "";
  await withCleanStore(async () => {
    page =
      (await readChatsPage(
        { before: "2026-12-09T00:00:00.000Z", who: "Target Harbor" },
        tablesOf([desc]).CHATS,
        [desc]
      )) ?? "";
  });
  return { page, plans, rowsChecked, singleRows };
};

describe("titled chat lazy historical titleBefore (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("stops on the first surviving row per chat without a temp B-tree across large unrelated chats", async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-lazy-title-"));
    try {
      const { page, plans, rowsChecked, singleRows } =
        await runLazyTitleProbe(dir);
      expect(page).toContain('messenger !target "Target Harbor"');
      expect(singleRows).toBe(1);
      expect(rowsChecked).toBeLessThanOrEqual(MAX_LAZY_ROWS);
      expect(plans.some((l) => l.includes("messages_by_chat_at"))).toBe(true);
      expect(plans.every((l) => !l.includes("TEMP B-TREE"))).toBe(true);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});

const readImessageJoinDateParity = (
  path: string
): {
  nullJoin: SourceEvent[];
  unrestricted: SourceEvent[];
  zero: SourceEvent[];
  zeroFromEpoch: SourceEvent[];
} => {
  const since = new Date("2026-12-10T11:00:00.000Z");
  const before = new Date("2026-12-10T12:05:00.000Z");
  const im = imessageMessaging({ path });
  const unrestricted = readImessage(since, before, { names: new Map(), path });
  const nullJoin = im.readEvents?.("+33611111111", since, before) ?? [];
  const db = new Database(path);
  db.run("update chat_message_join set message_date = 0");
  db.close();
  return {
    nullJoin,
    unrestricted,
    zero: im.readEvents?.("+33611111111", since, before) ?? [],
    zeroFromEpoch: im.readEvents?.("+33611111111", new Date(0), before) ?? [],
  };
};

const imessageDescOf = (
  path: string,
  names?: Map<string, string>
): Descriptor => ({
  kind: "chat",
  label: "iMessage",
  messaging: {
    ...imessageMessaging({ names, path }),
    hasLiveOnlyChatName: true,
  },
  name: "imessage",
  read: (since: Date, before?: Date): SourceEvent[] =>
    readImessage(since, before, { names: names ?? new Map(), path }),
  onMap: false,
  silentAfter: 1,
});

const createContactsDirectImessageDb = (path: string): void => {
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  db.run("insert into handle (ROWID, id) values (1, '+33611111111')");
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, '+33611111111', '')"
  );
  db.run("insert into chat_handle_join (chat_id, handle_id) values (1, 1)");
  const ns = toAppleNs(new Date("2026-12-09T10:00:00.000Z"));
  db.run(
    "insert into message (ROWID, guid, date, is_from_me, text, handle_id, item_type, associated_message_type) values (1, 'g-dm', ?, 0, 'Direct berth confirmed', 1, 0, 0)",
    [ns]
  );
  db.run(
    "insert into chat_message_join (chat_id, message_id, message_date) values (1, 1, ?)",
    [ns]
  );
  db.close();
};

const readContactsDirectImessage = async (
  path: string
): Promise<{
  currentPage: string;
  historicalPage: string;
}> => {
  createContactsDirectImessageDb(path);
  const names = new Map([[handleKey("+33611111111"), "Cobalt Harbor"]]);
  const desc = imessageDescOf(path, names);
  await indexUnitEvents([
    {
      at: "2026-12-09T10:00:00.000Z",
      chat: "+33611111111",
      chatName: "Cobalt Harbor",
      fromMe: false,
      id: "imessage:g-dm",
      sender: "+33611111111",
      source: "imessage",
      text: "Direct berth confirmed",
    },
  ]);
  const sources = tablesOf([desc]).CHATS;
  return {
    currentPage:
      (await readChatsPage({ who: "Cobalt Harbor" }, sources, [desc])) ?? "",
    historicalPage:
      (await readChatsPage(
        { before: "2026-12-09T12:00:00.000Z", who: "Cobalt Harbor" },
        sources,
        [desc]
      )) ?? "",
  };
};

const runSql = (path: string, sql: string): void => {
  const db = new Database(path);
  db.run(sql);
  db.close();
};

const createCobaltHarborDb = (path: string): void => {
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  db.run("insert into handle (ROWID, id) values (1, '+33611111111')");
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, 'chat-cobalt', 'Cobalt Harbor')"
  );
  db.run("insert into chat_handle_join (chat_id, handle_id) values (1, 1)");
  db.run(
    "insert into message (ROWID, guid, date, is_from_me, text, handle_id, item_type, associated_message_type) values (1, 'g-cobalt', ?, 0, 'Cobalt berth confirmed', 1, 0, 0)",
    [toAppleNs(new Date("2026-11-10T12:00:00.000Z"))]
  );
  db.run("insert into chat_message_join (chat_id, message_id) values (1, 1)");
  db.close();
};

const readCobaltHarborPages = async (
  path: string
): Promise<{
  nullPage: string;
  zeroPage: string;
  zeroBeforePage: string;
}> => {
  createCobaltHarborDb(path);
  const desc = imessageDescOf(path);
  const read = (before?: string): Promise<string | null> =>
    readChatsPage({ before, who: "Cobalt Harbor" }, tablesOf([desc]).CHATS, [
      desc,
    ]);
  const nullPage = (await read()) ?? "";
  runSql(path, "update chat_message_join set message_date = 0");
  return {
    nullPage,
    zeroBeforePage: (await read("2026-11-01T00:00:00.000Z")) ?? "",
    zeroPage: (await read()) ?? "",
  };
};

describe("scoped iMessage parity with null and zero join timestamps (babysit-2026-12-09-titled-chat-live-discovery)", () => {
  it("matches unrestricted readImessage when chat_message_join.message_date is null or zero", async () => {
    setSystemTime(new Date(NOW_ISO));
    const path = imessageFixture("salut");
    try {
      const res = readImessageJoinDateParity(path);
      expect(res.unrestricted.map((e) => e.id)).toStrictEqual(["imessage:g1"]);
      expect(res.nullJoin).toStrictEqual(res.unrestricted);
      expect(res.zero).toStrictEqual(res.unrestricted);
      expect(res.zeroFromEpoch).toStrictEqual(res.unrestricted);
    } finally {
      setSystemTime();
      await rm(dirname(path), { force: true, recursive: true });
    }
  });

  it("discovers and reads an unindexed titled iMessage chat through readChatsPage with null or zero join dates", async () => {
    setSystemTime(new Date(NOW_ISO));
    const dir = await mkdtemp(join(tmpdir(), "life-cobalt-im-"));
    try {
      await withCleanStore(async () => {
        const res = await readCobaltHarborPages(join(dir, "chat.db"));
        expect(res.nullPage).toContain('imessage chat-cobalt "Cobalt Harbor"');
        expect(res.nullPage).toContain("Cobalt berth confirmed");
        expect(res.zeroPage).toContain('imessage chat-cobalt "Cobalt Harbor"');
        expect(res.zeroPage).toContain("Cobalt berth confirmed");
        expect(res.zeroBeforePage).not.toContain("Cobalt berth confirmed");
      });
    } finally {
      setSystemTime();
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("preserves Contacts-derived titles on unnamed direct iMessage chats during live discovery while suppressing historical live-only titles", async () => {
    setSystemTime(new Date(NOW_ISO));
    const dir = await mkdtemp(join(tmpdir(), "life-contacts-im-"));
    try {
      await withCleanStore(async () => {
        const res = await readContactsDirectImessage(join(dir, "chat.db"));
        expect(res.currentPage).toContain(
          'imessage +33611111111 "Cobalt Harbor"'
        );
        expect(res.currentPage).toContain("Direct berth confirmed");
        expect(res.historicalPage).toContain("(No one goes by Cobalt Harbor)");
        expect(res.historicalPage).not.toContain("(matched chat:");
        expect(res.historicalPage).not.toContain("Direct berth confirmed");
      });
    } finally {
      setSystemTime();
      await rm(dir, { force: true, recursive: true });
    }
  });
});
