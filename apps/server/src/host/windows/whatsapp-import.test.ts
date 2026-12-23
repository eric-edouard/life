import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { registeredSourcesOf } from "../../memory/units/source-registry";
import { SOURCES } from "../../memory/units/sources";
import { whatsappExportDoor } from "../../sources/whatsapp/whatsapp-export";
import { whatsappCopiesDir } from "../../sources/whatsapp/whatsapp-export-files";
import * as gate from "../settings/settings-gate";
import { importWhatsappUpload } from "./whatsapp-import";

// Only Windows takes an upload: these run on any host, so its WhatsApp source gets Windows' door for their time.
const source = SOURCES.find(({ name: n }) => n === "whatsapp");
const doorHere = source?.linked;
beforeAll(() => {
  const onWindows = registeredSourcesOf(true).find(({ linked }) => linked);
  Object.assign(source ?? {}, { linked: onWindows?.linked });
});
afterAll(() => {
  Object.assign(source ?? {}, { linked: doorHere });
});

const before = readSettings();
const off = {
  ...before,
  sources: before.sources.filter((s) => s !== "whatsapp"),
};
afterEach(() => {
  writeSettings(SETTINGS, before);
});

const chat = "[10/03/2025, 09:05:03] Friend: private words\r\n";
const name = "WhatsApp Chat with Zoë.txt";
const upload = (body: BodyInit, filename = name, headers = {}) =>
  importWhatsappUpload(
    new Request("http://localhost/whatsapp/import", {
      body,
      headers: { "X-File-Name": encodeURIComponent(filename), ...headers },
      method: "POST",
    })
  );
const dir = whatsappCopiesDir();
const copies = () => (existsSync(dir) ? readdirSync(dir) : []);

test("invalid uploads neither keep a copy nor enable WhatsApp", async () => {
  writeSettings(SETTINGS, off);
  const initial = copies();
  for (const file of [
    "",
    "chat.zip",
    "../chat.txt",
    "..\\chat.txt",
    "C:chat.txt",
    "a.txt:b.txt",
    "con.txt",
    "PrN .more.txt",
    "aux.txt",
    "nul.txt",
    "COM1.txt",
    "lpt².txt",
    "a\0.txt",
    "a\n.txt",
  ]) {
    expect((await upload(chat, file)).status).toBe(400);
  }
  expect((await upload(chat, name, { "X-File-Name": "%XX.txt" })).status).toBe(
    400
  );
  for (const body of [
    "",
    "private words",
    `${chat}\0`,
    "[10/03/2025, 09:05:03] System only",
    Buffer.concat([Buffer.from(chat), Buffer.from([255])]),
  ]) {
    const response = await upload(body);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("private");
  }
  const limit = 8 * 1024 * 1024;
  expect(
    (await upload(chat, name, { "content-length": String(limit + 1) })).status
  ).toBe(413);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(chat));
      controller.enqueue(Buffer.alloc(limit, 65));
      controller.close();
    },
  });
  expect((await upload(stream)).status).toBe(413);
  expect(copies()).toEqual(initial);
  expect(readSettings().sources).toEqual(off.sources);
});

test("staging is removed even if keeping fails, without exposing the error", async () => {
  writeSettings(SETTINGS, off);
  let staged = "";
  const keep = spyOn(whatsappExportDoor, "keep").mockImplementation((path) => {
    staged = path;
    throw new Error(path + chat);
  });
  try {
    const response = await upload(chat);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Life couldn't save this chat. Try again.",
    });
    expect(staged).toBeTruthy();
    expect(existsSync(staged)).toBe(false);
    expect(readSettings().sources).toEqual(off.sources);
  } finally {
    keep.mockRestore();
  }
});

test("a failed setting change can be retried, with one unchanged copy and recognized counts on replay", async () => {
  writeSettings(SETTINGS, off);
  const initial = copies();
  const change = spyOn(gate, "changeSetting").mockRejectedValue(
    new Error(chat)
  );
  try {
    const response = await upload(chat);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private");
    expect(readSettings().sources).toEqual(off.sources);
  } finally {
    change.mockRestore();
  }
  for (const file of [name, "_chat.txt"]) {
    const response = await upload(chat, file);
    expect(await response.json()).toEqual({ imported: 1 });
    expect(readSettings().sources).toEqual([...off.sources, "whatsapp"]);
  }
  const kept = copies().filter((file) => !initial.includes(file));
  expect(kept).toHaveLength(1);
  expect(kept[0]).toEndWith(" Zoë.txt");
  expect(readFileSync(join(dir, kept[0] ?? ""), "utf-8")).toBe(chat);
});
