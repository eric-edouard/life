import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { SourceEvent } from "../../records/source";
import { buildIndex } from "../../test-data/build-index";
import { unit as unitFixture } from "../../test-data/record-fixtures";
import { INDEX, UNITS } from "../store/memory-paths";
import * as sources from "../units/sources";
import type { NetworkIdentified, NetworkIdentity } from "./network-identity";
import {
  groupIdentityOf,
  networkIdentityOf,
  readNetworkIdentities,
  withNetworkIdentity,
} from "./network-identity";
import { holdersIn } from "./who";

// Made-up people, phones and chats only.

const KIT_CHAT = "33600000001@s.whatsapp.net";

const message = (over: Partial<SourceEvent>): SourceEvent => ({
  at: "2026-11-02T09:00:00.000Z",
  chat: KIT_CHAT,
  chatName: "Kit Shop",
  fromMe: false,
  id: `whatsapp:${KIT_CHAT}/1`,
  sender: "+33600000001",
  source: "whatsapp",
  text: "Kit here, from the shop",
  ...over,
});

const unit = (over = {}) => ({
  date: "2026-11-02",
  end: "2026-11-02T10:00:00.000Z",
  id: "unit_000000000001",
  key: KIT_CHAT,
  source: "whatsapp" as const,
  start: "2026-11-02T09:00:00.000Z",
  title: "Kit Shop",
  ...over,
});

test("a WhatsApp chat gives its network, phone, shown name, newest message on one line and its wa.me link", () => {
  const events = [
    message({}),
    message({
      at: "2026-11-02T10:00:00.000Z",
      fromMe: true,
      id: `whatsapp:${KIT_CHAT}/2`,
      sender: "me",
      text: "Great,\n\nsee you   Friday",
    }),
  ];
  expect(networkIdentityOf(unit(), events, "Dana")).toEqual({
    chat: KIT_CHAT,
    handle: "+33600000001",
    network: "WhatsApp",
    newest: {
      at: "2026-11-02T10:00:00.000Z",
      by: "Dana",
      text: "Great, see you Friday",
    },
    openUrl: "https://wa.me/33600000001",
    shownName: "Kit Shop",
  });
});

test("Messages opens a 1:1 chat by sms:, and a long message is cut to one line", () => {
  const chat = "+33600000002";
  const long = "word ".repeat(60);
  const identity = networkIdentityOf(
    unit({ key: chat, source: "imessage", title: chat }),
    [
      message({
        chat,
        chatName: undefined,
        id: "imessage:1",
        sender: chat,
        source: "imessage",
        text: long,
      }),
    ],
    "Dana"
  );
  expect(identity).toMatchObject({
    handle: chat,
    network: "iMessage",
    openUrl: "sms:+33600000002",
    // A chat-day titled by its key shows no name.
    shownName: null,
  });
  expect(identity.newest?.by).toBe(chat);
  expect(identity.newest?.text.length).toBeLessThanOrEqual(120);
  expect(identity.newest?.text.endsWith("…")).toBe(true);
});

test("a WhatsApp chat whose key holds no phone takes the sender's, and a @lid alone opens nothing", () => {
  const lid = "123456@lid";
  const byPhone = networkIdentityOf(
    unit({ key: lid }),
    [message({ chat: lid, sender: "+33 6 00 00 00 03" })],
    "Dana"
  );
  expect(byPhone.openUrl).toBe("https://wa.me/33600000003");
  const none = networkIdentityOf(
    unit({ key: lid }),
    [message({ chat: lid, sender: lid })],
    "Dana"
  );
  expect(none.openUrl).toBeNull();
  // Nothing read of the span: no newest, the unit's title still names it.
  expect(networkIdentityOf(unit(), [], "Dana")).toMatchObject({
    newest: null,
    shownName: "Kit Shop",
  });
});

test("in a group, their newest message names the group as the chat, their handle and how to open them; a @lid alone opens nothing", () => {
  const group = "120000000000000002@g.us";
  const lid = "654321@lid";
  const said = [
    message({ chat: group, sender: lid, text: "First from Ari" }),
    message({ chat: group, sender: "+33600000005", text: "Someone else" }),
    message({ chat: group, sender: lid, text: "Ari again" }),
    message({ chat: group, fromMe: true, sender: lid, text: "Mine" }),
  ];
  const isAri = (s: string) => s === lid;
  expect(groupIdentityOf(unit({ key: group }), said, isAri)).toEqual({
    chat: group,
    handle: lid,
    network: "WhatsApp",
    newest: { at: "2026-11-02T09:00:00.000Z", by: lid, text: "Ari again" },
    openUrl: null,
    shownName: null,
  });
  expect(groupIdentityOf(unit({ key: group }), said, () => false)).toBeNull();
});

/** Who the identities name: Kit, by his WhatsApp number; Dana is the owner. */
const kitPeople = {
  holdersOf: (): string[] => [],
  isGuess: (ref: string) => ref.startsWith("person:inf_"),
  nameOf: () => "Dana",
  partyOf: (ref: string) => ({ kind: "person" as const, name: "Kit", ref }),
  resolve: (h: string) => (h === "+33600000001" ? "person:inf_kit" : null),
};

test("a request's guess beside it gets its identity too; a check none was found for gets null", () => {
  const identity = networkIdentityOf(unit(), [message({})], "Dana");
  interface Shown extends NetworkIdentified {
    confirm: Shown[];
    ref: string;
  }
  const guess: Shown = { confirm: [], ref: "person:inf_kit" };
  const ownerRequest: Shown = { confirm: [guess], ref: "dec_000000000001" };
  const shown = withNetworkIdentity(
    ownerRequest,
    new Map([["person:inf_kit", identity]]),
    kitPeople
  );
  expect(shown.networkIdentity).toBeNull();
  expect(shown.confirm[0]?.networkIdentity).toEqual(identity);
});

// Regression case network-identity-readable-handle (life#2339): a WhatsApp `@lid` is never sent as their handle; the
// phone draws the handle as sent.
test("network-identity-readable-handle: a handle no one can read leaves the card as null", () => {
  const identity = {
    ...networkIdentityOf(unit(), [message({})], "Dana"),
    handle: "123456@lid",
  };
  interface Shown extends NetworkIdentified {
    confirm: Shown[];
    ref: string;
  }
  const check: Shown = { confirm: [], ref: "person:inf_kit" };
  const shown = withNetworkIdentity(
    check,
    new Map([["person:inf_kit", identity]]),
    kitPeople
  );
  expect(shown.networkIdentity).toEqual({ ...identity, handle: null });
});

test("read from the index, the unit files and one span of the source: a card's handle finds its newest 1:1 chat, not a group", async () => {
  const handle = "+33600000004";
  const chat = "33600000004@s.whatsapp.net";
  const direct = unitFixture({
    date: "2026-11-03",
    end: "2026-11-03T18:00:00.000Z",
    id: "unit_00000000000d",
    key: chat,
    people: [`unknown:${handle}`, "person:me"],
    refs: ["whatsapp:1"],
    source: "whatsapp",
    start: "2026-11-03T17:00:00.000Z",
    title: "Lou B",
  });
  // A newer group day only Lou wrote in: the index can't tell it is a group, its key can.
  const group = unitFixture({
    ...direct,
    date: "2026-11-04",
    end: "2026-11-04T18:00:00.000Z",
    id: "unit_00000000000e",
    key: "120000000000000001@g.us",
    start: "2026-11-04T17:00:00.000Z",
    title: "Climbing",
  });
  const asked: [Date, Date | undefined][] = [];
  const real = sources.sourceOf;
  const spy = spyOn(sources, "sourceOf").mockImplementation(
    (name) =>
      ({
        ...real(name),
        read: (since: Date, before?: Date) => {
          asked.push([since, before]);
          return [
            message({
              at: "2026-11-03T17:30:00.000Z",
              chat,
              chatName: "Lou B",
              sender: handle,
              text: "Sunday works",
            }),
          ];
        },
      }) as never
  );
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    for (const u of [direct, group]) {
      writeFileSync(join(UNITS, `${u.date}.jsonl`), `${JSON.stringify(u)}\n`);
    }
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      [{ unit: direct }, { unit: group }]
    );
    const card = {
      about: [handle],
      confirm: [],
      kind: "person",
      ref: "person:con_lou",
    };
    const found = await readNetworkIdentities([card], {
      nameOf: () => "Dana",
      partyOf: (ref: string) => ({ kind: "person", name: "Lou", ref }),
      refOf: (r: string) => r,
      resolve: () => null,
      truth: {
        people: [{ handles: {}, id: "me", name: "Dana" }],
        projects: [],
      },
    } as never);
    expect(found.get("person:con_lou")).toEqual({
      chat,
      handle,
      network: "WhatsApp",
      newest: {
        at: "2026-11-03T17:30:00.000Z",
        by: "Lou B",
        text: "Sunday works",
      },
      openUrl: "https://wa.me/33600000004",
      party: { kind: "person", name: "Lou", ref: "person:con_lou" },
      shownName: "Lou B",
    });
    // One read of the source, over the chat-day's span only.
    expect(asked).toEqual([
      [new Date(direct.start), new Date(Date.parse(direct.end) + 1)],
    ]);
  } finally {
    spy.mockRestore();
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("with no 1:1 chat, a card's handle finds its newest message across its group days, a group only it wrote in too", async () => {
  const handle = "+33600000006";
  const evening = "120000000000000003@g.us";
  const morning = "120000000000000004@g.us";
  const groupDay = (
    id: string,
    key: string,
    hours: [string, string],
    people: string[]
  ) =>
    unitFixture({
      date: "2026-11-05",
      end: `2026-11-05T${hours[1]}:00.000Z`,
      id,
      key,
      people,
      refs: ["whatsapp:1"],
      source: "whatsapp",
      start: `2026-11-05T${hours[0]}:00.000Z`,
      title: "Climbing",
    });
  // The evening group only Ari wrote in (the index files it as 1:1, its key says group), with the later id.
  const days = [
    groupDay(
      "unit_000000000010",
      evening,
      ["17:00", "18:00"],
      [`unknown:${handle}`, "person:me"]
    ),
    groupDay(
      "unit_00000000000f",
      morning,
      ["08:00", "10:00"],
      [`unknown:${handle}`, "person:inf_sam", "person:me"]
    ),
  ];
  const spy = spyOn(sources, "sourceOf").mockImplementation(
    (name) =>
      ({
        ...sources.SOURCES.find((s) => s.name === name),
        read: () => [
          message({
            at: "2026-11-05T09:00:00.000Z",
            chat: morning,
            sender: handle,
            text: "Morning rope",
          }),
          message({
            at: "2026-11-05T09:10:00.000Z",
            chat: morning,
            sender: "+33600000007",
            text: "Sam here",
          }),
          message({
            at: "2026-11-05T17:10:00.000Z",
            chat: evening,
            sender: handle,
            text: "Evening rope",
          }),
        ],
      }) as never
  );
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    writeFileSync(
      join(UNITS, "2026-11-05.jsonl"),
      days.map((d) => `${JSON.stringify(d)}\n`).join("")
    );
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      days.map((d) => ({ unit: d }))
    );
    const card = {
      about: [handle],
      confirm: [],
      kind: "person",
      ref: "person:con_ari",
    };
    const found = await readNetworkIdentities([card], {
      nameOf: () => "Dana",
      partyOf: (ref: string) => ({ kind: "person", name: "Ari", ref }),
      refOf: (r: string) => r,
      resolve: () => null,
      truth: {
        people: [{ handles: {}, id: "me", name: "Dana" }],
        projects: [],
      },
    } as never);
    expect(found.get("person:con_ari")).toMatchObject({
      chat: evening,
      handle,
      newest: { at: "2026-11-05T17:10:00.000Z", text: "Evening rope" },
      openUrl: "https://wa.me/33600000006",
    });
  } finally {
    spy.mockRestore();
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("a request's draft gets its chat as its network shows it, reading nothing; mail and a draft with no chat get null", () => {
  const draft = {
    channel: "whatsapp",
    chat: "33600000001@s.whatsapp.net",
    to: "Kit Moreau",
  };
  const shown = (d: typeof draft | { channel: string; to: string }) => {
    const card: {
      confirm: never[];
      draft: typeof d;
      networkIdentity?: NetworkIdentity | null;
      ref: string;
    } = { confirm: [], draft: d, ref: "dec_1" };
    return withNetworkIdentity(card, new Map(), kitPeople).networkIdentity;
  };
  expect(shown(draft)).toMatchObject({
    chat: draft.chat,
    network: "WhatsApp",
    newest: null,
    party: { name: "Kit", ref: "person:inf_kit" },
    shownName: "Kit Moreau",
  });
  // A chat whose handle no one goes by has no party.
  expect(
    shown({ ...draft, chat: "33600000002@s.whatsapp.net" })?.party
  ).toBeUndefined();
  expect(shown({ channel: "gmail", to: "kit@example.com" })).toBeNull();
});

test("chat-header-known-name: a draft whose stored recipient is a phone number or chat key shows the known person's name in head, keeping unknown phones formatted", () => {
  const card = (d: { channel: string; chat: string; to: string }) => {
    const input: {
      confirm: never[];
      draft: typeof d;
      head?: { name: string; network: string } | null;
      networkIdentity?: NetworkIdentity | null;
      ref: string;
    } = { confirm: [], draft: d, ref: "dec_phone" };
    return withNetworkIdentity(input, new Map(), kitPeople);
  };
  expect(
    card({
      channel: "whatsapp",
      chat: "33600000001@s.whatsapp.net",
      to: "+33 60 000 0001",
    }).head
  ).toEqual({ name: "Kit", network: "WhatsApp" });
  expect(
    card({
      channel: "whatsapp",
      chat: "33600000001@s.whatsapp.net",
      to: "33600000001@s.whatsapp.net",
    }).head
  ).toEqual({ name: "Kit", network: "WhatsApp" });
  // An unknown contact keeps their formatted phone number.
  expect(
    card({
      channel: "whatsapp",
      chat: "33600000002@s.whatsapp.net",
      to: "+33600000002",
    }).head
  ).toEqual({ name: "+33 60 000 0002", network: "WhatsApp" });
  // An explicit display name is kept as written.
  expect(
    card({
      channel: "whatsapp",
      chat: "33600000001@s.whatsapp.net",
      to: "Kit Moreau",
    }).head
  ).toEqual({ name: "Kit Moreau", network: "WhatsApp" });
});

test("a draft to someone Life only guesses says so with no guess asked beside it, whichever way its chat names them", () => {
  const isGuessedIn = (chat: string, to: string, resolved: string) => {
    const card: NetworkIdentified & {
      confirm: never[];
      draft: { channel: string; chat: string; to: string };
      ref: string;
    } = {
      confirm: [],
      draft: { channel: "whatsapp", chat, to },
      ref: "dec_guess",
    };
    const { networkIdentity } = withNetworkIdentity(card, new Map(), {
      ...kitPeople,
      // As the real one: a number however it is spaced.
      resolve: (h: string) =>
        h.replaceAll(" ", "") === "+33600000001" ? resolved : null,
    });
    expect(networkIdentity?.party?.ref).toBe(resolved);
    return networkIdentity?.isPartyGuessed;
  };
  expect(isGuessedIn(KIT_CHAT, "Kit", "person:inf_kit")).toBe(true);
  // A chat known by an id alone, its guess found by the number it is named by.
  expect(isGuessedIn("123456@lid", "+33600000001", "person:inf_kit")).toBe(
    true
  );
  expect(isGuessedIn(KIT_CHAT, "Kit", "person:kit")).toBeUndefined();
});

test("a mail draft names who holds its one address, beside `networkIdentity`, and no one when unsure", () => {
  interface Card {
    confirm: Card[];
    draft?: { cc?: string; channel: string; to: string };
    mailParty?: { ref: string };
    networkIdentity?: NetworkIdentity | null;
    ref: string;
  }
  const holders: Record<string, string[]> = {
    "guess@example.com": ["person:inf_kit"],
    "kit@example.com": ["person:kit"],
    "me@example.com": ["person:me"],
    "office@example.com": ["person:kit", "person:noor"],
    "ruled-out@example.com": ["person:kit"],
  };
  const people = {
    ...kitPeople,
    holdersOf: (h: string) => holders[h] ?? [],
    // As the real one: the first of several holders, a guess for one no one holds.
    resolve: (h: string) =>
      h === "ruled-out@example.com"
        ? null
        : (holders[h]?.[0] ?? "person:inf_kit"),
  };
  const shown = (to: string, cc?: string, confirm: Card[] = []) => {
    const card: Card = {
      confirm,
      draft: { channel: "gmail", to, ...(cc === undefined ? {} : { cc }) },
      ref: "dec_mail",
    };
    const read = withNetworkIdentity(card, new Map(), people);
    // Never a chat: what reads `networkIdentity` as one stays right.
    expect(read.networkIdentity).toBeNull();
    return read.mailParty?.ref;
  };
  expect(shown("kit@example.com")).toBe("person:kit");
  expect(shown("stranger@example.com")).toBeUndefined();
  expect(shown("guess@example.com")).toBeUndefined();
  expect(shown("office@example.com")).toBeUndefined();
  expect(shown("ruled-out@example.com")).toBeUndefined();
  expect(shown("me@example.com")).toBeUndefined();
  expect(shown("kit@example.com", "noor@example.com")).toBeUndefined();
  expect(shown("kit@example.com, noor@example.com")).toBeUndefined();
  expect(
    shown("kit@example.com", undefined, [
      { confirm: [], ref: "person:inf_kit" },
    ])
  ).toBeUndefined();
});

test("an address's holders are counted across the directory and Contacts, one person's two records as one", () => {
  const party = (id: string, email: string[]) => ({
    handles: { email, phone: [], whatsapp: [] },
    id,
  });
  const holdersOf = holdersIn(
    [
      party("kit", ["Kit@Example.com", "office@example.com"]),
      party("noor", ["noor@example.com"]),
    ],
    [
      { handles: ["kit@example.com"], id: "con_kit" },
      { handles: ["office@example.com"], id: "con_ari" },
    ],
    (ref) => (ref === "person:con_kit" ? "person:kit" : ref)
  );
  expect(holdersOf("kit@example.com")).toEqual(["person:kit"]);
  expect(holdersOf("office@example.com")).toEqual([
    "person:kit",
    "person:con_ari",
  ]);
  expect(holdersOf("stranger@example.com")).toEqual([]);
});
