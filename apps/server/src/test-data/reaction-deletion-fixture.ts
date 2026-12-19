import "./only-in-tests";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SourceEvent } from "../records/source";
import { readArchivedMessageAt } from "../sources/archive/archived";
import { copyBridged } from "../sources/bridges/bridged-copy";
import { readBridged } from "../sources/bridges/bridged-reads";
import { networkNamed } from "../sources/shared/networks";
import {
  readWhatsapp,
  readWhatsappMessageAt,
} from "../sources/whatsapp/whatsapp";
import { copyWhatsapp } from "../sources/whatsapp/whatsapp-copy";
import { ANA, lineHomeserver } from "./matrix-homeserver-fixture";
import { proto, whatsappFixture } from "./store-fixtures";

const TEXT = "Secret beacon rendezvous";
type Read = (since: Date, before?: Date) => SourceEvent[];

function reactionFixtureOf(
  source: "whatsapp" | "line",
  archive: string,
  read: Read,
  targetAt: string,
  reactionAt: string
) {
  const events = read(
    new Date(Date.parse(targetAt) - 1000),
    new Date(Date.parse(reactionAt) + 1)
  );
  const target = events.find((e) => !e.isReaction);
  const reaction = events.find((e) => e.isReaction);
  if (!(target && reaction)) {
    throw new Error("missing reaction fixture events");
  }
  return {
    messageAt: (id: string) => readArchivedMessageAt(source, id, archive),
    reaction,
    read,
    target,
  };
}

/** Real native reaction reads backed by made-up WhatsApp app stores and archive. */
export function whatsappReactionDeletionFixture(
  targetAt: string,
  reactionAt: string
) {
  const f = whatsappFixture();
  const at = Date.parse(reactionAt);
  f.add(1, "PARENT", 0, TEXT, (f.now - Date.parse(targetAt)) / 1000);
  f.wa.run("create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)");
  f.wa.run("insert into ZWAMESSAGEINFO values (1, ?)", [
    proto([
      7,
      proto([1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, at])]),
    ]),
  ]);
  copyWhatsapp(f.source, f.dir, at);
  const fixture = reactionFixtureOf(
    "whatsapp",
    f.dir,
    (since, before) =>
      readWhatsapp(since, before, {
        archive: f.dir,
        bridges: f.source,
        whatsapp: f.source,
      }),
    targetAt,
    reactionAt
  );
  return {
    ...fixture,
    messageAt: (id: string) => readWhatsappMessageAt(id, f.dir),
  };
}

/** Real bridged reaction reads backed by a made-up homeserver and archive. */
export function bridgedReactionDeletionFixture(
  targetAt: string,
  reactionAt: string
) {
  const { event, synapse } = lineHomeserver();
  const at = Date.parse(reactionAt);
  const parent = event(
    "m.room.message",
    ANA,
    { body: TEXT, msgtype: "m.text" },
    {},
    Date.parse(targetAt)
  );
  event(
    "m.reaction",
    ANA,
    {
      "m.relates_to": { event_id: parent, key: "👍", rel_type: "m.annotation" },
    },
    {},
    at
  );
  const archive = mkdtempSync(join(tmpdir(), "reaction-delete-"));
  copyBridged("line", archive, at, synapse);
  return reactionFixtureOf(
    "line",
    archive,
    (since, before) =>
      readBridged(networkNamed("line"), since, before, { archive, synapse }),
    targetAt,
    reactionAt
  );
}
