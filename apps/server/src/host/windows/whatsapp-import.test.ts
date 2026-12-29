import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { sourceOf } from "../../memory/units/sources";
import { whatsappCopiesDir } from "../../sources/whatsapp/whatsapp-export-files";
import * as gate from "../settings/settings-gate";
import { importWhatsappUpload } from "./whatsapp-import";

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
function zipSingle(entryName: string, data: string) {
  const raw = Buffer.from(data);
  const packed = deflateRawSync(raw);
  const path = Buffer.from(entryName);
  const sizes = Buffer.alloc(12);
  sizes.writeUInt32LE(crc32(raw), 0);
  sizes.writeUInt32LE(packed.length, 4);
  sizes.writeUInt32LE(raw.length, 8);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  sizes.copy(local, 14);
  local.writeUInt16LE(path.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x0314, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  sizes.copy(central, 16);
  central.writeUInt16LE(path.length, 28);
  central.writeUInt32LE(0o100600 * 0x10000, 38);
  central.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + path.length, 12);
  end.writeUInt32LE(local.length + path.length + packed.length, 16);
  return Buffer.concat([local, path, packed, central, path, end]);
}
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

test("valid WhatsApp .zip upload extracts _chat.txt, saves copy, and enables WhatsApp", async () => {
  writeSettings(SETTINGS, off);
  const zipBytes = zipSingle(
    "_chat.txt",
    "[11/03/2025, 10:15:00] Friend: zipped words\r\n"
  );
  const response = await upload(zipBytes, "WhatsApp Chat - Zoë.zip");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ imported: 1 });
  expect(readSettings().sources).toContain("whatsapp");
});

test("staging is removed even if keeping fails, without exposing the error", async () => {
  writeSettings(SETTINGS, off);
  let staged = "";
  const door = sourceOf("whatsapp").exports;
  if (door === undefined) {
    throw new Error("WhatsApp takes no export");
  }
  const keep = spyOn(door, "keep").mockImplementation((path) => {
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
