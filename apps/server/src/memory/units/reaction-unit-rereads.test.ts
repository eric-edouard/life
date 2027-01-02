import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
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
import { loadTruth } from "../identity/read-truth";
import { localDate } from "../time/zone-store";
import { readBuiltFor } from "./build-units";
import { gather } from "./gather";
import { hasReader, sourceOf } from "./sources";

async function expectReread(
  name: SourceName,
  read: (since: Date, before?: Date) => SourceEvent[]
) {
  const source = sourceOf(name);
  if (!hasReader(source)) {
    throw new Error("missing reader");
  }
  const oldRead = source.read;
  const oldMissing = source.missing;
  const settings = readSettings().sources;
  source.read = read;
  source.missing = () => undefined;
  try {
    setSettings({ sources: [name] });
    const day = localDate(clock().toISOString());
    const evidence = await gather(
      { from: day, to: day },
      { resolve: () => null, truth: await loadTruth() },
      { files: false, voice: false }
    );
    expect(evidence.events.filter((e) => e.isReaction)).toHaveLength(1);
    expect(evidence.built).toHaveLength(1);
    const [first] = evidence.built;
    if (!first) {
      throw new Error("missing unit");
    }
    const again = readBuiltFor(first.unit, () => null);
    expect(again?.messages.filter((m) => m.reaction)).toEqual(
      first.messages.filter((m) => m.reaction)
    );
    expect(again?.unit.hash).toBe(first.unit.hash);
    return again?.unit.hash;
  } finally {
    source.read = oldRead;
    source.missing = oldMissing;
    setSettings({ sources: settings });
  }
}

const dbs: Database[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close();
  }
});

// Compound: a gather's day window and a unit's narrow stored bounds must preserve the same reaction evidence.
test("reaction-unit-reread-imessage: an older target is present under both read windows", async () => {
  const path = imessageFixture("The workshop opens tomorrow");
  const db = new Database(path);
  dbs.push(db);
  db.run("alter table message add column associated_message_guid text");
  db.run("update message set date = ? where guid = 'g1'", [
    toAppleNs(new Date(clock().getTime() - 2 * DAY)),
  ]);
  db.run(
    "insert into message (ROWID,guid,date,is_from_me,text,handle_id,item_type,associated_message_type,associated_message_guid) values (2, 'reaction', ?, 0, '', 1, 0, 2001, 'p:0/g1')",
    // A nanosecond integer that rounds down to the previous millisecond if read as a JS number.
    [toAppleNs(new Date(Math.floor(clock().getTime() / 1000) * 1000 - 999))]
  );
  db.run("insert into chat_message_join (chat_id, message_id) values (1, 2)");
  expect(
    await expectReread("imessage", (since, before) =>
      readImessage(since, before, { names: new Map(), path })
    )
  ).toBeDefined();
});

test("reaction-unit-reread-whatsapp: a reaction today on a two-day-old target survives the unit's narrow bounds", async () => {
  const f = whatsappFixture();
  dbs.push(f.wa);
  const now = clock().getTime();
  f.add(1, "PARENT", 0, "The workshop opens tomorrow", (2 * DAY) / 1000);
  f.wa.run("create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)");
  f.wa.run("insert into ZWAMESSAGEINFO values (1, ?)", [
    proto([
      7,
      proto([1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, now])]),
    ]),
  ]);
  f.add(2, "TOO_OLD", 0, "Old workshop details", (32 * DAY) / 1000);
  f.wa.run("insert into ZWAMESSAGEINFO values (2, ?)", [
    proto([
      7,
      proto([
        1,
        proto([1, "OLD_REACTION"], [2, "777@lid"], [3, "👍"], [4, now]),
      ]),
    ]),
  ]);
  copyWhatsapp(f.source, f.dir, now);
  expect(
    readWhatsapp(new Date(now - 5 * DAY), new Date(now + 1), {
      archive: f.dir,
      bridges: f.source,
      whatsapp: f.source,
    })
      .filter((e) => e.isReaction)
      .map((e) => e.id)
  ).toEqual([
    whatsappReactionIdOf("120@g.us", "PARENT", {
      at: new Date(now).toISOString(),
      id: "REACTION",
    }),
  ]);
  await expectReread("whatsapp", (since, before) =>
    readWhatsapp(since, before, {
      archive: f.dir,
      bridges: f.source,
      whatsapp: f.source,
    })
  );
});

test("reaction-unit-reread-bridged: an older target is present under both read windows", async () => {
  const { event, synapse } = lineHomeserver();
  const now = clock().getTime();
  const parent = event(
    "m.room.message",
    ANA,
    { body: "The workshop opens tomorrow", msgtype: "m.text" },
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
  const archive = mkdtempSync(join(tmpdir(), "reaction-reread-"));
  copyBridged("line", archive, now, synapse);
  expect(
    await expectReread("line", (since, before) =>
      readBridged(networkNamed("line"), since, before, { archive, synapse })
    )
  ).toBeDefined();
});
