import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoreShapeError } from "../core/sqlite";
import { safely } from "../memory/sources";
import { readContactPictures, readContactRecords } from "./contacts";
import { gmailCopier } from "./gmail-copy";
import { readImessage } from "./imessage";
import { readMail } from "./mail";
import { readHomeserverRooms } from "./matrix-homeserver";
import { copyNotes } from "./notes-copy";
import { copyPhone } from "./phone";
import { readPhotos } from "./photos";
import { copyScreen } from "./screen";
import { readCallHistory } from "./whatsapp";
import { copyWhatsapp } from "./whatsapp-copy";

const makeDriftedDb = (
  file: string,
  sql = "create table other (id integer)"
) => {
  const db = new Database(file);
  db.run(sql);
  db.close();
};

test("capture-shape-drift-isolated: every external native SQLite store raises StoreShapeError on schema drift", () => {
  const root = mkdtempSync(join(tmpdir(), "shape-drift-"));
  const archive = join(root, "archive");
  try {
    // WhatsApp ChatStorage.sqlite
    const waDir = join(root, "wa");
    mkdirSync(waDir, { recursive: true });
    makeDriftedDb(join(waDir, "ChatStorage.sqlite"));
    expect(() => copyWhatsapp(waDir, archive)).toThrow(StoreShapeError);

    // WhatsApp CallHistory.sqlite: missing file returns empty, drifted schema throws StoreShapeError.
    const waEmptyDir = join(root, "wa-empty");
    mkdirSync(waEmptyDir, { recursive: true });
    expect(readCallHistory(waEmptyDir, ["c1"]).size).toBe(0);
    makeDriftedDb(
      join(waEmptyDir, "CallHistory.sqlite"),
      "create table ZWACDCALLEVENT (ZCALLIDSTRING text)"
    );
    expect(() => readCallHistory(waEmptyDir, ["c1"])).toThrow(StoreShapeError);

    // iMessage chat.db
    const chatDb = join(root, "chat.db");
    makeDriftedDb(chatDb);
    expect(() =>
      readImessage(new Date(0), undefined, { path: chatDb })
    ).toThrow(StoreShapeError);

    // Apple Mail Envelope Index
    const mailDir = join(root, "mail");
    mkdirSync(join(mailDir, "MailData"), { recursive: true });
    makeDriftedDb(join(mailDir, "MailData", "Envelope Index"));
    expect(() => readMail(new Date(0), undefined, { root: mailDir })).toThrow(
      StoreShapeError
    );

    // Apple Notes NoteStore.sqlite
    const notesDir = join(root, "notes");
    mkdirSync(notesDir, { recursive: true });
    makeDriftedDb(join(notesDir, "NoteStore.sqlite"));
    expect(() => copyNotes(notesDir, archive)).toThrow(StoreShapeError);

    // Apple Phone CallHistory.storedata
    const phoneDb = join(root, "CallHistory.storedata");
    makeDriftedDb(phoneDb);
    expect(() => copyPhone(phoneDb, archive)).toThrow(StoreShapeError);

    // Apple Photos Photos.sqlite
    const photosDir = join(root, "photos");
    mkdirSync(photosDir, { recursive: true });
    makeDriftedDb(join(photosDir, "Photos.sqlite"));
    expect(() =>
      readPhotos(new Date(0), undefined, { contacts: [], library: photosDir })
    ).toThrow(StoreShapeError);

    // Apple Contacts AddressBook-v22.abcddb
    const contactsDir = join(root, "contacts");
    mkdirSync(contactsDir, { recursive: true });
    makeDriftedDb(join(contactsDir, "AddressBook-v22.abcddb"));
    // readContactRecords isolates a broken AddressBook store (logs & returns []); pictures throws StoreShapeError.
    expect(readContactRecords(contactsDir)).toEqual([]);
    expect(() => readContactPictures(contactsDir)).toThrow(StoreShapeError);

    // Screen Time Biome sync.db
    const biomeDir = join(root, "biome");
    mkdirSync(join(biomeDir, "sync"), { recursive: true });
    makeDriftedDb(join(biomeDir, "sync/sync.db"));
    expect(() => copyScreen(biomeDir, archive)).toThrow(StoreShapeError);

    // Bridged Synapse DB
    const synapseDb = join(root, "homeserver.db");
    makeDriftedDb(synapseDb);
    expect(() => readHomeserverRooms(synapseDb)).toThrow(StoreShapeError);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("capture-shape-drift-isolated: Gmail copier validates gog JSON payloads via Zod", async () => {
  const archive = mkdtempSync(join(tmpdir(), "gmail-drift-"));
  try {
    const copy = gmailCopier({
      accounts: () => ["me@example.com"],
      archive,
      run: async () => ({
        code: 0,
        killed: null,
        stderr: "",
        stdout: JSON.stringify({ messages: [{ id: 12_345 }] }),
      }),
    });
    await expect(copy()).rejects.toThrow();
  } finally {
    rmSync(archive, { force: true, recursive: true });
  }
});

test("capture-shape-drift-isolated: safely() isolates one source throwing StoreShapeError while healthy sources still return events", async () => {
  const healthyEvent = {
    at: "2026-12-01T10:00:00.000Z",
    chat: "c1",
    fromMe: true,
    id: "notes:1",
    sender: "me",
    source: "notes" as const,
    text: "still readable",
  };
  const failed: string[] = [];
  const broken = await safely(
    "imessage",
    () => {
      throw new StoreShapeError("imessage", "missing table message");
    },
    failed,
    false
  );
  const healthy = await safely("notes", () => [healthyEvent], failed, false);
  expect(broken).toEqual([]);
  expect(healthy).toEqual([healthyEvent]);
  expect(failed).toEqual(["imessage"]);
});
