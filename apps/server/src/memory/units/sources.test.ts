import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";

import { LIFE_STATE_DIR } from "../../core/paths";
import { APP_DATA, HOME, MACHINE_DIR, WINDOWS } from "../../core/platform";
import { expand } from "../../core/settings";
import { SOURCE_NAMES } from "../../core/source-name";
import { ARCHIVE, archiveDb } from "../../sources/archive/archived";
import { DB } from "../../sources/imessage/imessage";
import { NOTES } from "../../sources/notes/notes-copy";
import { PHONE } from "../../sources/phone/phone-copy";
import type { Descriptor } from "../../sources/shared/contract";
import { NETWORKS } from "../../sources/shared/networks";
import { WHATSAPP } from "../../sources/whatsapp/whatsapp-lids";
import { chatDays } from "../../test-data/closeness-oracle";
import {
  enabledSources,
  isDirect,
  readySources,
  SOURCES,
  sourceOf,
  tablesOf,
} from "./sources";

test("every stored source name has one descriptor, in the cut order", () => {
  const names = SOURCES.map((s) => s.name);
  expect(names.toSorted()).toEqual(SOURCE_NAMES.toSorted());
});

test("a new source is one descriptor: every table picks it up", () => {
  const radio: Descriptor = {
    kind: "chat",
    label: "Radio",
    name: "radio",
    onMap: false,
    read: () => [],
    silentAfter: 1,
  };
  const t = tablesOf([...SOURCES, radio]);
  expect(Object.keys(t.CHATS)).toEqual([
    "imessage",
    "whatsapp",
    "phone",
    "line",
    "instagram",
    "messenger",
    "telegram",
    "linkedin",
    "github",
    "told-life",
    "radio",
  ]);
  expect(Object.keys(t.SEARCHED)).toContain("radio");
  expect(Object.keys(t.WITH_PEOPLE)).toEqual([
    "imessage",
    "whatsapp",
    "phone",
    "line",
    "instagram",
    "messenger",
    "telegram",
    "linkedin",
    "github",
    "mail",
    "gmail",
    "told-life",
    "radio",
  ]);
  expect(Object.keys(t.OWN_WRITING)).toEqual(["notes", "claude", "chatgpt"]);
  // A source with no search window is not searched (git); mail is searched in its own section; a photo is a passage of its own.
  expect(Object.keys(tablesOf(SOURCES).SEARCHED)).toEqual([
    "imessage",
    "whatsapp",
    "phone",
    "line",
    "instagram",
    "messenger",
    "telegram",
    "linkedin",
    "github",
    "notes",
    "claude",
    "chatgpt",
    "told-life",
    "photos",
  ]);
  expect(Object.keys(tablesOf(SOURCES).SEARCHED_MAIL)).toEqual([
    "mail",
    "gmail",
  ]);
});

test("a chat app's ids say which chats are groups: the closeness counts leave them out", () => {
  const ann = "+15550000001";
  const event = (
    source: "imessage" | "whatsapp",
    chat: string,
    at: string
  ) => ({
    at,
    chat,
    fromMe: false,
    id: `${source}:${chat}:${at}`,
    sender: ann,
    source,
    text: "hi",
  });
  const days = chatDays(
    [
      event("imessage", "chat123", "2026-10-01T10:00:00.000Z"),
      event("whatsapp", "120@g.us", "2026-10-02T10:00:00.000Z"),
      event("imessage", ann, "2026-10-03T10:00:00.000Z"),
    ],
    (s) => (s === ann ? "person:ann" : null)
  );
  expect([...(days.get("person:ann")?.keys() ?? [])]).toEqual(["2026-10-03"]);
});

test("only the sources he turned on are read, and one not set up yet is left out, never a failure", () => {
  const ready = {
    kind: "own_writing",
    label: "Ready",
    name: "notes",
    read: () => [],
    onMap: false,
    silentAfter: 1,
  } as Descriptor;
  const notYet = {
    ...ready,
    missing: () => "Full Disk Access for Life",
    name: "imessage",
  } as Descriptor;
  const on = enabledSources([ready, notYet], ["notes", "imessage"]);
  expect(readySources(on).map((s) => s.name)).toEqual(["notes"]);
  expect(enabledSources([ready, notYet], ["imessage"])).toEqual([notYet]);
  // A fresh install turns nothing on: nothing is read, and nothing fails.
  expect(enabledSources(SOURCES, [])).toEqual([]);
});

test("an archived source can't be read until the archive copied its store; others keep their own reason", () => {
  expect(existsSync(archiveDb("line"))).toBe(false);
  expect(sourceOf("line").missing?.()).toBe("LINE not archived yet");
  expect(sourceOf("mail").missing?.()).not.toBe("Mail not archived yet");
  // A Mac-only app's archived copy is read on any system; one with no copy says it is the Mac's.
  expect(sourceOf("notes").missing?.()).toBe("Notes not archived yet");
  for (const name of ["imessage", "mail"] as const) {
    expect(sourceOf(name).missing?.() === "macOS only").toBe(WINDOWS);
  }
});

test("a test run reads nothing of this computer: every store path is under its own state", () => {
  const paths = [
    HOME,
    APP_DATA,
    MACHINE_DIR,
    ARCHIVE,
    DB,
    NOTES,
    WHATSAPP,
    PHONE,
  ];
  for (const p of [...paths, expand("~/Work")]) {
    expect(p.startsWith(LIFE_STATE_DIR)).toBe(true);
  }
});

test("table readers forward the exclusive storage end", () => {
  const before = new Date("2023-01-02T00:00:00Z");
  let received: Date | undefined;
  const source: Descriptor = {
    kind: "chat",
    label: "iMessage",
    name: "imessage",
    onMap: false,
    read: (_since: Date, end?: Date) => {
      received = end;
      return [];
    },
    silentAfter: 1,
  };
  tablesOf([source]).CHATS.imessage?.(new Date(0), before);
  expect(received).toBe(before);
});

test("WhatsApp has its own bridge archive: one source, which can send and open a chat", () => {
  const named = SOURCES.filter((s) => s.name === "whatsapp");
  expect(named).toHaveLength(1);
  expect(named[0]?.bridge).toBe(NETWORKS.find((n) => n.name === "whatsapp"));
  expect(named[0]?.store?.app).toBeUndefined();
  expect(named[0]?.storeAbsent).toBeUndefined();
  expect(named[0]?.send?.opens).toBeDefined();
});

test("bridged-group-left-with-one: a room its bridge records as a group is never 1:1, whoever is left to write in it", () => {
  const record = spyOn(sourceOf("line"), "isPortalGroup").mockReturnValue(true);
  expect(isDirect("line", "!room", 1)).toBe(false);
  record.mockReturnValue(false);
  expect(isDirect("line", "!room", 1)).toBe(true);
  record.mockRestore();
});
