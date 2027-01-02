import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { copyBridged } from "../../sources/bridges/bridged-copy";
import { readBridged } from "../../sources/bridges/bridged-reads";
import { readImessage, toAppleNs } from "../../sources/imessage/imessage";
import { networkNamed } from "../../sources/shared/networks";
import { readWhatsapp } from "../../sources/whatsapp/whatsapp";
import { copyWhatsapp } from "../../sources/whatsapp/whatsapp-copy";
import { whatsappReactionIdOf } from "../../sources/whatsapp/whatsapp-reactions";
import { ANA, lineHomeserver } from "../../test-data/matrix-homeserver-fixture";
import {
  imessageFixture,
  proto,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { styleSampleOf } from "../communication-styles/style-samples";
import { cutOf, deletedEventsOf, NO_DELETIONS } from "../corrections/deletions";
import { messageUnits } from "./build-units";
import { chatLines } from "./unit-words";

const dbs: Database[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close();
  }
});

const reactionOf = (events: SourceEvent[]) =>
  events.filter((e) => e.isReaction);

test("reaction-units-all-sources: all three readers emit structured reactions, no removals; units own the line", () => {
  const now = clock().getTime();
  const since = new Date(now - DAY);
  const path = imessageFixture("Lunch");
  const im = new Database(path);
  dbs.push(im);
  im.run("alter table message add column associated_message_guid text");
  im.run("alter table message add column associated_message_emoji text");
  for (const [row, type] of [
    [2, 2001],
    [3, 3001],
  ]) {
    im.run(
      "insert into message (ROWID,guid,date,is_from_me,text,handle_id,item_type,associated_message_type,associated_message_guid) values (?, ?, ?, 0, 'Liked “Lunch”', 1, 0, ?, 'p:0/g1')",
      [row ?? 0, `tap-${row}`, toAppleNs(new Date(now)), type ?? 0]
    );
    im.run(
      "insert into chat_message_join (chat_id, message_id) values (1, ?)",
      [row ?? 0]
    );
  }
  const readTapbacks = (before?: Date) =>
    reactionOf(readImessage(since, before, { names: new Map(), path }));
  expect(readTapbacks()).toHaveLength(0);
  // A later removal cancels even while re-reading a window ending before it.
  im.run("update message set date = ? where guid = 'tap-3'", [
    toAppleNs(new Date(now + 1000)),
  ]);
  expect(readTapbacks(new Date(now + 500))).toHaveLength(0);
  im.run("delete from message where guid = 'tap-3'");
  const imessage = readTapbacks();
  expect(imessage).toHaveLength(1);
  expect(imessage[0]?.text).toBe("");
  expect(imessage[0]?.reaction).toEqual({
    key: "👍",
    onId: "imessage:g1",
    onSender: "+33611111111",
    onText: "Lunch",
  });

  const f = whatsappFixture();
  dbs.push(f.wa);
  f.add(1, "PARENT", 0, "Lunch", 60);
  f.wa.run("update ZWAMESSAGE set ZISFROMME = 1 where Z_PK = 1");
  f.wa.run("create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)");
  f.wa.run("insert into ZWAMESSAGEINFO values (1, ?)", [
    proto([
      7,
      proto(
        [1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, now])],
        [2, proto([1, "REMOVED"], [2, ""], [3, now])]
      ),
    ]),
  ]);
  copyWhatsapp(f.source, f.dir, now);
  const whatsapp = reactionOf(
    readWhatsapp(since, undefined, { archive: f.dir, whatsapp: f.source })
  );
  expect(whatsapp).toHaveLength(1);
  expect(whatsapp[0]?.sender).toBe("+66600000001");
  expect(whatsapp[0]?.reaction?.onText).toBe("Lunch");
  expect(whatsapp[0]?.reaction?.onSender).toBe("me");

  // Compound: every source cancels an add followed by removal of that same reaction.
  f.wa.run("update ZWAMESSAGEINFO set ZRECEIPTINFO = ?", [
    proto([
      7,
      proto(
        [1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, now])],
        [1, proto([1, "REMOVAL"], [2, "777@lid"], [3, ""], [4, now + 1])]
      ),
    ]),
  ]);
  expect(
    reactionOf(
      readWhatsapp(since, undefined, { archive: f.dir, whatsapp: f.source })
    )
  ).toHaveLength(0);

  const { event, synapse } = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "reaction-units-"));
  const parent = event(
    "m.room.message",
    ANA,
    { body: "Lunch", msgtype: "m.text" },
    {},
    now - 2 * DAY
  );
  const added = event(
    "m.reaction",
    ANA,
    {
      "m.relates_to": { event_id: parent, key: "👍", rel_type: "m.annotation" },
    },
    {},
    now
  );
  const removed = event(
    "m.reaction",
    ANA,
    {
      "m.relates_to": { event_id: parent, key: "❤️", rel_type: "m.annotation" },
    },
    {},
    now
  );
  event("m.room.redaction", ANA, {}, { redacts: removed }, now);
  copyBridged("line", archive, now, synapse);
  const line = reactionOf(
    readBridged(networkNamed("line"), since, undefined, { archive, synapse })
  );
  expect(line).toHaveLength(1);
  expect(line[0]?.reaction?.onText).toBe("Lunch");

  event("m.room.redaction", ANA, {}, { redacts: added }, now + 1);
  copyBridged("line", archive, now + 1, synapse);
  expect(
    reactionOf(
      readBridged(networkNamed("line"), since, undefined, { archive, synapse })
    )
  ).toHaveLength(0);

  for (const events of [imessage, whatsapp, line]) {
    const units = messageUnits(events, () => null);
    expect(units).toHaveLength(1);
    expect(units[0]?.text).toContain("Reacted 👍 to ");
    expect(units[0]?.text).toContain(": “Lunch”");
    expect(units[0]?.messages[0]?.text).not.toContain("unknown:");
    expect(events[0]?.reaction?.onSender).toBeTruthy();
    expect(
      styleSampleOf(events.map((e) => ({ ...e, text: "Liked Lunch" }))).chat
    ).toEqual([]);
  }
});

test("reaction-units-all-sources: a deleted target loses its quote and cut target words never enter the reaction line", () => {
  for (const source of ["imessage", "whatsapp", "line"] as const) {
    const event: SourceEvent = {
      at: clock().toISOString(),
      chat: "room",
      fromMe: false,
      id: "react",
      isReaction: true,
      reaction: { key: "👍", onId: "parent", onText: "secret lunch" },
      sender: "someone",
      source,
      text: "",
    };
    const gone = deletedEventsOf(source, [event], {
      ...NO_DELETIONS,
      refs: new Set([`msg:${source}|parent`]),
    });
    expect(messageUnits(gone, () => null)[0]?.text).not.toContain(
      "secret lunch"
    );
    expect(gone[0]?.reaction?.onText).toBe("");
    const cut = cutOf(`msg:${source}|parent`, "secret lunch", 0, 6);
    const shown = deletedEventsOf(source, [event], {
      ...NO_DELETIONS,
      cuts: new Map([[`msg:${source}|parent`, [cut]]]),
    });
    expect(messageUnits(shown, () => null)[0]?.text).not.toContain("secret");
    expect(messageUnits(shown, () => null)[0]?.text).toContain("lunch");
    const allCut = cutOf(
      `msg:${source}|parent`,
      "secret lunch",
      0,
      "secret lunch".length
    );
    const empty = deletedEventsOf(source, [event], {
      ...NO_DELETIONS,
      cuts: new Map([[`msg:${source}|parent`, [allCut]]]),
    });
    const [built] = messageUnits(empty, () => null);
    if (!built) {
      throw new Error("missing reaction unit");
    }
    expect(built.messages[0]?.text).toBe("Reacted 👍");
    expect(built.text).not.toContain("“”");
    expect(chatLines(built, () => null)[0]?.quoted).toBeUndefined();
  }
});

// Regression: whatsapp-reaction-lid-unit. Stored ids stay raw; the stored @lid unit key stays raw for prose and reactions.
test("whatsapp-reaction-lid-unit: an @lid-only chat puts ordinary messages and reactions in one unit", () => {
  const f = whatsappFixture();
  dbs.push(f.wa);
  const now = clock().getTime();
  f.wa.run("update ZWACHATSESSION set ZCONTACTJID = '777@lid'");
  f.add(1, "PARENT", 0, "The workshop opens tomorrow");
  f.wa.run("create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)");
  f.wa.run("insert into ZWAMESSAGEINFO values (1, ?)", [
    proto([
      7,
      proto([1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, now])]),
    ]),
  ]);
  copyWhatsapp(f.source, f.dir, now);
  const events = readWhatsapp(new Date(now - DAY), undefined, {
    archive: f.dir,
    bridges: f.source,
    whatsapp: f.source,
  });
  expect(events).toHaveLength(2);
  expect(events.map((e) => e.chat)).toEqual(["777@lid", "777@lid"]);
  expect(events.map((e) => e.id)).toEqual([
    "whatsapp:777@lid/PARENT",
    whatsappReactionIdOf("777@lid", "PARENT", {
      at: new Date(now).toISOString(),
      id: "REACTION",
    }),
  ]);
  const built = messageUnits(events, () => null);
  expect(built).toHaveLength(1);
  expect(built[0]?.unit.stats.items).toBe(2);
});
