import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeJson } from "../../core/files";
import { openReadOnly } from "../../core/sqlite";
import { whatsappFixture } from "../../test-data/store-fixtures";
import { withWhatsappArchive } from "../archive/archive-store";
import { archiveCheckpointPath, archiveDb } from "../archive/archived";
import { bridgeDbFile } from "../matrix/matrix-homeserver";
import {
  copyRequestedWhatsappHistory,
  whatsappHistory,
} from "./whatsapp-history";

function fixture() {
  const { add, dir, now, source, wa } = whatsappFixture();
  const bridges = join(source, "bridges");
  const file = bridgeDbFile("whatsapp", bridges);
  mkdirSync(dirname(file), { recursive: true });
  const bridge = new Database(file);
  bridge.run("create table user_login(id text,user_mxid text,metadata text)");
  bridge.run(
    "insert into user_login values ('55501','@owner:life.local','{}')"
  );
  bridge.run("create table portal(id text,receiver text,mxid text,name text)");
  bridge.run("insert into portal values ('234@lid','55501','!peer','Peer')");
  bridge.run("create table whatsmeow_lid_map(pn text,lid text)");
  bridge.run(
    "insert into whatsmeow_lid_map values ('55501','123'),('55502','234')"
  );
  bridge.run(
    "create table user_portal(login_id text,portal_id text,portal_receiver text,user_mxid text)"
  );
  bridge.run(
    "insert into user_portal values ('55501','234@lid','55501','@owner:life.local')"
  );
  bridge.run(
    "create table message(id text,room_id text,room_receiver text,sender_id text,timestamp integer,mxid text)"
  );
  bridge.run(
    "insert into message values ('234@lid:123@lid:proof','234@lid','55501','lid-123',? * 1000000,'$proof')",
    [now - 10_000]
  );
  wa.run(
    "insert into ZWACHATSESSION values (2,'55502@s.whatsapp.net','Peer'),(3,'200@g.us','Unseen')"
  );
  add(1, "proof", 0, "Sent", 10);
  wa.run("update ZWAMESSAGE set ZISFROMME=1, ZCHATSESSION=2 where Z_PK=1");
  writeJson(archiveCheckpointPath("whatsapp-bridge", dir), {
    login: "55501",
    linkedAt: now - 60_000,
  });
  return {
    add,
    wa,
    bridge,
    dir,
    source,
    now,
    request: () => whatsappHistory("start", dir, bridges),
    status: () => whatsappHistory("status", dir, bridges),
    copy: (from = source) =>
      copyRequestedWhatsappHistory(dir, bridges, from, 2),
    close: () => {
      bridge.close();
      wa.close();
      rmSync(dir, { recursive: true });
      rmSync(source, { recursive: true });
    },
  };
}

test("Desktop is opt in, scoped to the same linked account on every slice and strictly before link across all chats", () => {
  const f = fixture();
  try {
    f.add(2, "busy", 0, "Older", 300);
    f.add(3, "untouched", 0, "Before", 120);
    f.wa.run("update ZWAMESSAGE set ZCHATSESSION=3 where Z_PK=3");
    f.add(4, "duplicate", 0, "Different encoding", 90);
    f.wa.run("update ZWAMESSAGE set ZCHATSESSION=2 where Z_PK=4");
    f.add(5, "at-link", 0, "Boundary", 60);
    f.add(6, "after", 0, "Recent", 20);
    const at = new Date(f.now - 100_000_000).toISOString();
    withWhatsappArchive(f.dir, (archive) =>
      archive.appendMessages(
        [
          { id: "quiet", chat: "300@g.us" },
          { id: "duplicate", chat: "234@lid" },
        ].map((row) => ({
          ...row,
          at,
          chatName: null,
          sender: null,
          senderName: null,
          seenAt: at,
          text: "stored",
          media: "",
          type: 0,
          fromMe: 0,
          shared: 0,
        })),
        true
      )
    );
    expect(f.copy()).toBe(0);
    expect(f.status().phase).toBe("ready");
    expect(f.request().phase).toBe("copying");
    expect(f.copy()).toBe(2);
    expect(f.request().added).toBe(2);
    f.add(7, "late", 0, "outside frozen range", 360);
    expect(f.copy()).toBe(0);
    expect(f.status()).toEqual({ added: 2, phase: "done" });
    const db = openReadOnly(archiveDb("whatsapp", f.dir));
    try {
      expect(
        db
          .query<{ id: string }, []>("select id from messages order by rowid")
          .all()
          .map((row) => row.id)
      ).toEqual(["quiet", "duplicate", "busy", "untouched"]);
    } finally {
      db.close();
    }
    f.request();
    f.copy();
    f.bridge.run("update user_login set id='55503'");
    expect(f.copy()).toBe(0);
    expect(f.status().phase).toBe("disconnected");
    expect(existsSync(archiveCheckpointPath("whatsapp", f.dir))).toBe(false);
  } finally {
    f.close();
  }
});

test("Desktop import refuses missing store, wrong direction, peer, time or missing overlap without opening an archive", () => {
  const f = fixture();
  try {
    f.request();
    f.copy(join(f.source, "absent"));
    expect(f.status().phase).toBe("missing");
    f.bridge.run("update message set id='234@lid:999@lid:proof'");
    f.request();
    expect(f.copy()).toBe(0);
    expect(f.status().phase).toBe("unverified");
    f.bridge.run("update message set id='234@lid:123@lid:proof'");
    for (const change of [
      "ZISFROMME=0",
      "ZISFROMME=1,ZCHATSESSION=1",
      "ZCHATSESSION=2,ZMESSAGEDATE=1",
      "ZSTANZAID='different'",
    ]) {
      f.wa.run(`update ZWAMESSAGE set ${change}`);
      f.request();
      expect(f.copy()).toBe(0);
      expect(f.status().phase).toBe("unverified");
      expect(existsSync(archiveDb("whatsapp", f.dir))).toBe(false);
    }
  } finally {
    f.close();
  }
});
