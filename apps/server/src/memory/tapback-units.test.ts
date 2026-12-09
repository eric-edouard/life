import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY } from "../core/clock";
import type { SourceEvent } from "../records/source";
import { copyBridged } from "../sources/bridged";
import { readBridged } from "../sources/bridged-reads";
import { readImessage, toAppleNs } from "../sources/imessage";
import { networkNamed } from "../sources/networks";
import { copyWhatsapp, readWhatsapp } from "../sources/whatsapp";
import { ANA, lineHomeserver } from "../test-data/matrix-homeserver-fixture";
import {
  imessageFixture,
  proto,
  whatsappFixture,
} from "../test-data/store-fixtures";
import { styleSampleOf } from "./communication-style-read";
import { cutOf, deletedEventsOf, NO_DELETIONS } from "./deletions";
import { messageUnits } from "./units";

const reactionOf = (events: SourceEvent[]) =>
  events.filter((e) => e.isReaction);

test("reaction-units-all-sources: all three readers emit structured reactions, no removals; units own the line", () => {
  const now = clock().getTime();
  const since = new Date(now - DAY);
  const path = imessageFixture("Lunch");
  const im = new Database(path);
  im.run("alter table message add column associated_message_guid text");
  im.run("alter table message add column associated_message_emoji text");
  for (const [row, type] of [
    [2, 2001],
    [3, 3001],
  ]) {
    im.run(
      "insert into message (ROWID,guid,date,is_from_me,text,handle_id,item_type,associated_message_type,associated_message_guid) values (?, ?, ?, 0, '', 1, 0, ?, 'p:0/g1')",
      [row ?? 0, `tap-${row}`, toAppleNs(new Date(now)), type ?? 0]
    );
    im.run("insert into chat_message_join values (1, ?)", [row ?? 0]);
  }
  const imessage = reactionOf(
    readImessage(since, undefined, { names: new Map(), path })
  );
  expect(imessage).toHaveLength(1);
  expect(imessage[0]?.reaction).toEqual({
    key: "👍",
    onId: "imessage:g1",
    onSender: "+33611111111",
    onText: "Lunch",
  });

  const f = whatsappFixture();
  f.add(1, "PARENT", 0, "Lunch", (2 * DAY) / 1000);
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

  const { event, synapse } = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "reaction-units-"));
  const parent = event(
    "m.room.message",
    ANA,
    { body: "Lunch", msgtype: "m.text" },
    {},
    now - 2 * DAY
  );
  event(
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

  for (const events of [imessage, whatsapp, line]) {
    const units = messageUnits(events, () => null);
    expect(units).toHaveLength(1);
    expect(units[0]?.text).toContain("Reacted 👍 to ");
    expect(units[0]?.text).toContain(": “Lunch”");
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
  }
});
