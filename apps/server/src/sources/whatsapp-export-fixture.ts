import { onTestFinished } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWhatsapp, readWhatsapp } from "./whatsapp";
import type { AtWall } from "./whatsapp-copy";
import { copyWhatsappExport, importWhatsappExports } from "./whatsapp-export";
export const ME = "Sam Rivera";
export const OTHER = "Jane Doe";
export const ownerNames = [ME];
/** A wall clock as an instant, with no zone to read: the day he was in is the one the export says. */
export const atWall = (day: string, hm: string) => `${day}T${hm}:00.000Z`;
/** The importer's wall clock for a copy: UTC, whenever it was copied. */
const atWallOf = () => atWall;
/** Each fixture drives normal copy/import against a fresh archive. */
export function exportFixture(chatName?: string) {
  const dir = mkdtempSync(join(tmpdir(), "wa-review-"));
  const archive = join(dir, "archive");
  const copies = join(dir, "copies");
  const file = join(
    dir,
    chatName ? `WhatsApp Chat with ${chatName}.txt` : "_chat.txt"
  );
  const db = openWhatsapp(archive);
  onTestFinished(() => db.close());
  const insert = db.prepare(
    "insert into messages values (?, ?, 'Chat', null, ?, ?, ?, ?, ?, '', 'original')"
  );
  const archived = (
    id: string,
    chat: string,
    time: string,
    text: string,
    name: string | null = ME,
    type = 0
  ) =>
    insert.run(
      id,
      chat,
      name,
      Number(name === ME),
      `2025-03-13T${time}Z`,
      type,
      text
    );
  const legacy = (chat: string, number: number, time: string, text = time) =>
    archived(
      `${chat}/${Date.parse(`2025-03-13T${time}Z`)}/${number}`,
      chat,
      `${time}.000`,
      text
    );
  const copy = (lines: string[]) => {
    writeFileSync(file, `${lines.join("\n")}\n`);
    return copyWhatsappExport(file, copies);
  };
  const run = (
    tried = new Set<string>(),
    wall: (at: string) => AtWall = atWallOf
  ) =>
    importWhatsappExports(tried, {
      archive,
      atWallOf: wall,
      copies,
      ownerNames,
    });
  const load = (tried?: Set<string>) => run(tried).added;
  const read = (since: Date, before?: Date, requestedId?: string) =>
    readWhatsapp(since, archive, join(dir, "wa"), before, copies, requestedId);
  const events = () => read(new Date(0));
  const ids = (text: string) =>
    events()
      .filter((m) => m.text === text)
      .map((m) => m.id);
  const seed = (room: string) => {
    for (const time of anchors) {
      archived(time, room, `${time}.000`, time);
    }
  };
  const values = (sql: string) => db.query(sql).values();
  return {
    archive,
    archived,
    copies,
    copy,
    db,
    events,
    ids,
    legacy,
    load,
    read,
    run,
    seed,
    values,
  };
}

export const line = (time: string, words: string, name = ME) =>
  `[13/03/2025, ${time}] ${name}: ${words}`;

export const anchors = ["09:01:00", "09:02:00", "09:03:00"];
export const shared = anchors.map((time) => line(time, time));
