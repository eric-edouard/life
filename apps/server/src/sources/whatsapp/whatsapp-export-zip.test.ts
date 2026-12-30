import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

import { ExportRefused, openZipArchive } from "../assistants/assistants-unpack";
import { copyWhatsappExport } from "./whatsapp-export-copy";
import {
  extractWhatsappZip,
  sanitizeWhatsappChatName,
} from "./whatsapp-export-zip";

interface Part {
  data: string;
  mode?: number;
  name: string;
  states?: number;
}

/** Builds a minimal deflated zip, including hostile entries (traversal, symlinks, lying sizes). */
function zipOf(parts: Part[]) {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const { data, mode = 0o100600, name, states } of parts) {
    const raw = Buffer.from(data);
    const packed = deflateRawSync(raw);
    const path = Buffer.from(name);
    const sizes = Buffer.alloc(12);
    sizes.writeUInt32LE(crc32(raw), 0);
    sizes.writeUInt32LE(packed.length, 4);
    sizes.writeUInt32LE(states ?? raw.length, 8);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    sizes.copy(local, 14);
    local.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(0x0314, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(8, 10);
    sizes.copy(entry, 16);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(mode * 0x10000, 38);
    entry.writeUInt32LE(at, 42);
    locals.push(local, path, packed);
    central.push(entry, path);
    at += local.length + path.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}

const CHAT = "[10/03/2025, 09:05:03] Example Person: Hello from zip\n";

let temp = "";
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "life-wa-zip-test-"));
});
afterEach(() => {
  rmSync(temp, { force: true, recursive: true });
});

const writeZip = (name: string, bytes: Uint8Array) => {
  const path = join(temp, name);
  writeFileSync(path, bytes);
  return path;
};

const extract = (
  zipPath: string,
  intoDir: string,
  opts?: { maxBytes?: number }
) => extractWhatsappZip(zipPath, intoDir, { ...opts, openZip: openZipArchive });

describe("extractWhatsappZip (allowed inputs)", () => {
  test("extracts iPhone root _chat.txt, Android named txt, and one-level nested export while ignoring __MACOSX, media, and nested zips", async () => {
    // 1. iPhone export: WhatsApp Chat - Example Person.zip holding _chat.txt
    const iphoneZip = writeZip(
      "WhatsApp Chat - Example Person.zip",
      zipOf([
        { data: CHAT, name: "_chat.txt" },
        { data: "fake-image-bytes", name: "00000001-PHOTO.jpg" },
        { data: "junk", name: "__MACOSX/._chat.txt" },
        { data: "nested", name: "inner.zip" },
      ])
    );
    const out1 = mkdtempSync(join(temp, "out1-"));
    const file1 = await extract(iphoneZip, out1);
    if (file1 === null) {
      throw new Error("expected extracted file1");
    }
    expect(basename(file1)).toBe("WhatsApp Chat with Example Person.txt");
    expect(readFileSync(file1, "utf8")).toBe(CHAT);
    // Only the single chat .txt is extracted — no media or nested zip.
    expect(readdirSync(out1)).toEqual([
      "WhatsApp Chat with Example Person.txt",
    ]);

    // Kept copy in imports/whatsapp/ preserves chat name and stays untouched on replay.
    const copies = join(temp, "imports", "whatsapp");
    const first = copyWhatsappExport(file1, copies);
    expect(first.isNew).toBe(true);
    expect(basename(first.path)).toMatch(/^[0-9a-f]{12} Example Person\.txt$/);
    const second = copyWhatsappExport(file1, copies);
    expect(second.isNew).toBe(false);
    expect(readdirSync(copies)).toEqual([basename(first.path)]);

    // 2. Android export: WhatsApp Chat with Test Contact.txt at root
    const androidZip = writeZip(
      "export.zip",
      zipOf([{ data: CHAT, name: "WhatsApp Chat with Test Contact.txt" }])
    );
    const out2 = mkdtempSync(join(temp, "out2-"));
    const file2 = await extract(androidZip, out2);
    if (file2 === null) {
      throw new Error("expected extracted file2");
    }
    expect(basename(file2)).toBe("WhatsApp Chat with Test Contact.txt");

    // 3. One-level nested folder: WhatsApp Chat - Demo Friend/_chat.txt
    const nestedZip = writeZip(
      "download.zip",
      zipOf([{ data: CHAT, name: "WhatsApp Chat - Demo Friend/_chat.txt" }])
    );
    const out3 = mkdtempSync(join(temp, "out3-"));
    const file3 = await extract(nestedZip, out3);
    if (file3 === null) {
      throw new Error("expected extracted file3");
    }
    expect(basename(file3)).toBe("WhatsApp Chat with Demo Friend.txt");
  });

  test("returns null for non-WhatsApp zips (e.g. ChatGPT/Claude assistant exports)", async () => {
    const assistantZip = writeZip(
      "claude.zip",
      zipOf([{ data: "[]", name: "conversations.json" }])
    );
    const out = mkdtempSync(join(temp, "out-"));
    expect(await extract(assistantZip, out)).toBeNull();
    expect(readdirSync(out)).toEqual([]);
  });

  test("sanitizes Windows-unsafe and reserved device chat names cleanly", async () => {
    expect(sanitizeWhatsappChatName("CON")).toBeUndefined();
    expect(sanitizeWhatsappChatName("NUL.txt")).toBeUndefined();
    expect(sanitizeWhatsappChatName("a:b*c?d. ")).toBe("abcd");

    const reservedZip = writeZip(
      "WhatsApp Chat - CON.zip",
      zipOf([{ data: CHAT, name: "_chat.txt" }])
    );
    const out = mkdtempSync(join(temp, "out-"));
    const file = await extract(reservedZip, out);
    if (file === null) {
      throw new Error("expected extracted file");
    }
    expect(basename(file)).toBe("_chat.txt");
  });
});

describe("extractWhatsappZip (refused untrusted inputs)", () => {
  test("refuses path traversal, backslashes, absolute paths, drive prefixes, symlinks, deep nesting, multiple chats, size overflow, and corrupt zips", async () => {
    const hostile: Record<string, Uint8Array> = {
      absolute: zipOf([
        { data: CHAT, name: "_chat.txt" },
        { data: "x", name: "/etc/passwd" },
      ]),
      backslash: zipOf([{ data: CHAT, name: "folder\\_chat.txt" }]),
      corrupt: Buffer.from("not a zip archive at all"),
      deeplyNested: zipOf([{ data: CHAT, name: "a/b/_chat.txt" }]),
      drivePrefix: zipOf([{ data: CHAT, name: "C:_chat.txt" }]),
      multipleChats: zipOf([
        { data: CHAT, name: "_chat.txt" },
        { data: CHAT, name: "WhatsApp Chat with Demo Friend.txt" },
      ]),
      symlink: zipOf([
        { data: CHAT, name: "_chat.txt" },
        { data: "/etc/passwd", mode: 0o120777, name: "link.txt" },
      ]),
      traversal: zipOf([
        { data: CHAT, name: "_chat.txt" },
        { data: "x", name: "../escape.txt" },
      ]),
    };

    for (const [label, bytes] of Object.entries(hostile)) {
      const path = writeZip(`${label}.zip`, bytes);
      const out = mkdtempSync(join(temp, `out-${label}-`));
      await expect(extract(path, out)).rejects.toThrow(ExportRefused);
      expect(readdirSync(out)).toEqual([]);
    }

    // Header size exceeds maxBytes -> refused, nothing written.
    const bigZip = writeZip(
      "big.zip",
      zipOf([{ data: "a".repeat(2048), name: "_chat.txt" }])
    );
    const outBig = mkdtempSync(join(temp, "out-big-"));
    await expect(extract(bigZip, outBig, { maxBytes: 1024 })).rejects.toThrow(
      ExportRefused
    );
    expect(existsSync(join(outBig, "_chat.txt"))).toBe(false);

    // Lying header size (claims 10 bytes, streams 2048 bytes) -> refused mid-stream, partial file removed.
    const lyingZip = writeZip(
      "lying.zip",
      zipOf([{ data: "a".repeat(2048), name: "_chat.txt", states: 10 }])
    );
    const outLying = mkdtempSync(join(temp, "out-lying-"));
    await expect(
      extract(lyingZip, outLying, { maxBytes: 1024 })
    ).rejects.toThrow(ExportRefused);
    expect(readdirSync(outLying)).toEqual([]);
  });
});
