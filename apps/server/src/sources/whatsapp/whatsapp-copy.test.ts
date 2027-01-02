import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { parseJsonWith } from "../../core/json";
import { openReadOnly } from "../../core/sqlite";
import { whatsappFixture } from "../../test-data/store-fixtures";
import { archiveCheckpointPath, archiveDb } from "../archive/archived";
import { toAppleS } from "../shared/normalize";
import { copyWhatsapp } from "./whatsapp-copy";

test("capture-bounded-ingest-whatsapp: paged copyWhatsapp matches unpaged row-for-row across null-chat, edit, delete, and cross-page shared keys and is idempotent", () => {
  const seed = (fixture: ReturnType<typeof whatsappFixture>) => {
    const { add, now, wa } = fixture;
    // 10 rows spanning multiple slice=3 pages: normal messages, edits, deletions, null-chat (#2671),
    // and two rows sharing (chat, id, type) split across page 1 (pk 1) and page 3 (pk 8).
    add(1, "shared-1", 0, "shared-a", 500);
    add(2, "m2", 0, "hello", 480);
    add(3, "m3", 1, "pic", 460, "Media/p3.jpg");
    add(4, "m4", 0, "edited", 440);
    add(5, "m5", 14, "", 420);
    // Null-chat row (ZCHATSESSION = null, #2671)
    wa.run(
      "insert into ZWAMESSAGE values (6, 'null-chat', 0, 0, ?, 'orphan', null, null, null, '120@g.us', null)",
      [toAppleS(now) - 400]
    );
    add(7, "m7", 0, "seventh", 380);
    // Second row with the same (chat, id, type) as pk 1, placed in a later page.
    add(8, "shared-1", 0, "shared-b", 360);
    add(9, "m9", 1, "pic9", 340, "Media/p9.jpg");
    add(10, "m10", 0, "tenth", 320);
  };
  const paged = whatsappFixture();
  const unpaged = whatsappFixture();
  try {
    seed(paged);
    seed(unpaged);
    // One slice a pass (F6): 10 rows in slices of 3 take 4 passes.
    let pagedFirst = 0;
    for (const pass of [0, 1, 2, 3]) {
      pagedFirst += copyWhatsapp(
        paged.source,
        paged.dir,
        paged.now + pass,
        false,
        archiveCheckpointPath("whatsapp", paged.dir),
        join(paged.source, "no-bridges"),
        3
      ).messages;
    }
    const unpagedFirst = copyWhatsapp(
      unpaged.source,
      unpaged.dir,
      unpaged.now,
      false,
      archiveCheckpointPath("whatsapp", unpaged.dir),
      join(unpaged.source, "no-bridges"),
      2000
    );
    expect(pagedFirst).toBe(unpagedFirst.messages);
    const rowsOf = (dir: string) => {
      const db = openReadOnly(archiveDb("whatsapp", dir));
      try {
        return db
          .query(
            "select id, chat, sender, fromMe, type, text, media from messages order by rowid"
          )
          .all();
      } finally {
        db.close();
      }
    };
    expect(rowsOf(paged.dir)).toEqual(rowsOf(unpaged.dir));
    // Second run adds 0 rows (including across cross-page shared keys and null-chat rows).
    expect(
      copyWhatsapp(
        paged.source,
        paged.dir,
        paged.now + 5000,
        false,
        archiveCheckpointPath("whatsapp", paged.dir),
        join(paged.source, "no-bridges"),
        3
      ).messages
    ).toBe(0);
    // Even if a force re-scan runs (e.g., after a harmless touch), shared keys still add 0.
    paged.wa.run(
      "update ZWACHATSESSION set ZPARTNERNAME = 'Team' where Z_PK = 1"
    );
    expect(
      copyWhatsapp(
        paged.source,
        paged.dir,
        paged.now + 10_000,
        false,
        archiveCheckpointPath("whatsapp", paged.dir),
        join(paged.source, "no-bridges"),
        3
      ).messages
    ).toBe(0);
  } finally {
    paged.wa.close();
    unpaged.wa.close();
  }
});

test("capture-whatsapp-stamp-gate: skips when all 4 stores are unchanged, busts on CallHistory or lid-map change, never skips open details fill or media retry", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  const bridges = join(source, "bridges");
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const bridgeDb = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridgeDb.run("create table whatsmeow_lid_map (lid text, pn text)");
  const callHistory = new Database(join(source, "CallHistory.sqlite"));
  callHistory.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  const checkpoint = archiveCheckpointPath("whatsapp", dir);
  const detailsCheckpoint = archiveCheckpointPath("whatsapp-details", dir);
  try {
    // Seed an old call outside the 7-day window and two recent messages.
    add(1, "old-call", 59, "", 10 * 86_400);
    add(2, "hi", 0, "hello", 60);
    wa.run(
      "insert into ZWAMESSAGE values (3, 'lid-msg', 0, 0, ?, 'from lid', null, 1, 1, '888@lid', null)",
      [toAppleS(now) - 30]
    );
    expect(
      copyWhatsapp(source, dir, now, false, checkpoint, bridges).messages
    ).toBe(3);
    const completedCheckpoint = z.object({ completedAt: z.number() });
    const detailsProgress = z.object({
      after: z.number(),
      through: z.number(),
    });
    // 1. Unchanged stores: stamp gate skips without advancing checkpoint timestamp.
    expect(
      copyWhatsapp(source, dir, now + 5000, false, checkpoint, bridges)
    ).toEqual({ chatRows: 0, messages: 0 });
    expect(
      parseJsonWith(
        readFileSync(checkpoint, "utf8"),
        completedCheckpoint,
        "checkpoint"
      ).completedAt
    ).toBe(now);

    // 2. CallHistory.sqlite change busts the stamp gate and advances checkpoint.
    callHistory.run("insert into ZWACDCALLEVENT values ('old-call', ?, 45)", [
      toAppleS(now) - 20,
    ]);
    copyWhatsapp(source, dir, now + 10_000, false, checkpoint, bridges);
    expect(
      parseJsonWith(
        readFileSync(checkpoint, "utf8"),
        completedCheckpoint,
        "checkpoint"
      ).completedAt
    ).toBe(now + 10_000);

    // 3. Bridge lid-map change busts the stamp gate.
    bridgeDb.run(
      "insert into whatsmeow_lid_map (lid, pn) values ('888', '33600000099')"
    );
    copyWhatsapp(source, dir, now + 15_000, false, checkpoint, bridges);
    expect(
      parseJsonWith(
        readFileSync(checkpoint, "utf8"),
        completedCheckpoint,
        "checkpoint"
      ).completedAt
    ).toBe(now + 15_000);

    // 3b. ContactsV2.sqlite change busts the stamp gate.
    const contactsDb = new Database(join(source, "ContactsV2.sqlite"));
    contactsDb.run(
      "insert into ZWAADDRESSBOOKCONTACT values ('999@lid', '+66 60 000 0099')"
    );
    contactsDb.close();
    copyWhatsapp(source, dir, now + 17_000, false, checkpoint, bridges);
    expect(
      parseJsonWith(
        readFileSync(checkpoint, "utf8"),
        completedCheckpoint,
        "checkpoint"
      ).completedAt
    ).toBe(now + 17_000);

    // 4. Open fillWhatsappDetails range (after < through) is NEVER skipped by the stamp gate.
    writeFileSync(detailsCheckpoint, JSON.stringify({ after: 0, through: 3 }));
    copyWhatsapp(source, dir, now + 20_000, false, checkpoint, bridges);
    expect(
      parseJsonWith(
        readFileSync(detailsCheckpoint, "utf8"),
        detailsProgress,
        "details-checkpoint"
      ).after
    ).toBe(3);

    // 5. Failed media clone is NEVER skipped on retry even when all 4 SQLite stores stay unchanged.
    add(4, "pic4", 1, "photo", 10, "Media/retry.jpg");
    rmSync(join(source, "Message/Media/retry.jpg"), { force: true });
    mkdirSync(join(source, "Message/Media/retry.jpg"), { recursive: true });
    expect(() =>
      copyWhatsapp(source, dir, now + 25_000, false, checkpoint, bridges)
    ).toThrow();
    rmSync(join(source, "Message/Media/retry.jpg"), { recursive: true });
    writeFileSync(join(source, "Message/Media/retry.jpg"), "recovered");
    // SQLite stores did not change after the throw; retry must still run and clone the file.
    copyWhatsapp(source, dir, now + 30_000, false, checkpoint, bridges);
    expect(readFileSync(join(dir, "media/Media/retry.jpg"), "utf8")).toBe(
      "recovered"
    );
  } finally {
    wa.close();
    bridgeDb.close();
    callHistory.close();
  }
});
