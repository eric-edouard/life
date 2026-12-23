import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

import {
  edit,
  NOW,
  PN,
  SELF,
  textMessageOf,
  whatsappBridgeFixture,
} from "../../test-data/whatsapp-bridge-fixture";
import { adoptWhatsappArchive, askedWhatsappLogin } from "./whatsapp-account";
import { incomingWhatsapp } from "./whatsapp-bridge";
import { copyWhatsappBridge } from "./whatsapp-bridge-copy";
import { appendLinkedWhatsapp } from "./whatsapp-linked";

// Moving from the old text-only link to the bridge: which of the two writes the archive, and on whose word.

/** A made-up archive the old link wrote before, and both programs hearing the same messages after. */
function moving() {
  const f = whatsappBridgeFixture();
  const old = (id: string, said: string, own = false, at = NOW, chat = PN) =>
    appendLinkedWhatsapp(
      {
        at: new Date(at).toISOString(),
        chat,
        fromMe: own,
        id,
        sender: own ? "1@s.whatsapp.net" : chat,
        text: said,
        type: "message",
      },
      f.dir
    );
  const bridge = (id: string, said: string, own = false, at = NOW) => {
    f.event(`$${id}`, textMessageOf(said), own ? SELF : undefined, "!dm", at);
    f.map(`$${id}`, id, own, at);
  };
  const copy = (now = NOW) =>
    copyWhatsappBridge(f.dir, now, f.synapse, f.root, true).messages;
  const said = () => f.rows().map((r) => r.text);
  old("BEFORE", "before", false, NOW - 86_400_000);
  return { ...f, bridge, copy, old, said };
}

test("the old link writes until a sent message proves the account, then only the bridge: nothing lost or doubled", () => {
  const f = moving();
  // The old link names the chat by phone number, the bridge by its hidden id.
  f.old("ONE", "one");
  f.bridge("ONE", "one");
  expect(f.copy()).toBe(0);
  expect(askedWhatsappLogin(f.dir, f.root)).toBe("1");
  expect(f.old("TWO", "two", false, NOW + 2000)).toBe(true);
  f.bridge("TWO", "two", false, NOW + 2000);
  f.event("$fix", edit("$TWO", "two, fixed"), undefined, "!dm", NOW + 3000);
  expect(f.copy(NOW + 4000)).toBe(0);
  f.bridge("MINE", "mine", true, NOW + 5000);
  expect(f.old("MINE", "mine", true, NOW + 5000)).toBe(true);
  // Heard by the bridge alone: the old link reads texts only, and may be behind.
  f.bridge("THREE", "three", false, NOW + 6000);
  expect(f.copy(NOW + 7000)).toBe(2);
  expect(existsSync(f.path)).toBe(true);
  expect(askedWhatsappLogin(f.dir, f.root)).toBeUndefined();
  // Still connected, its logout failing: whatever it hears, by either name, is stored by the bridge alone.
  expect(f.old("THREE", "three", false, NOW + 6000)).toBe(false);
  expect(f.old("THREE", "three", false, NOW + 6000, "22@lid")).toBe(false);
  expect(f.old("FOUR", "four", false, NOW + 8000)).toBe(false);
  f.bridge("FOUR", "four", false, NOW + 8000);
  expect(f.copy(NOW + 9000)).toBe(1);
  expect(f.copy(NOW + 10_000)).toBe(0);
  expect(f.said()).toEqual([
    "before",
    "one",
    "two",
    "mine",
    "two, fixed",
    "three",
    "four",
  ]);
  expect(new Set(f.rows().map((r) => r.chat))).toEqual(new Set([PN, "22@lid"]));
  // What arrived after the scan stays an arrival, whichever program wrote it.
  expect(
    incomingWhatsapp(1, f.dir).rows.map((r) => r.id.split("/")[1])
  ).toEqual(["TWO", "MINE", "THREE", "FOUR"]);
  // Some twenty openings of the archive: seconds on a hosted Windows disk.
}, 30_000);

test("an old link signed out long ago: Yes adopts the archive once, for the account shown", () => {
  const f = moving();
  f.bridge("NEW", "new");
  expect(f.copy()).toBe(0);
  expect(adoptWhatsappArchive("9", f.dir, f.root)).toBe(false);
  expect(existsSync(f.path)).toBe(false);
  expect(adoptWhatsappArchive("1", f.dir, f.root)).toBe(true);
  expect(adoptWhatsappArchive("1", f.dir, f.root)).toBe(false);
  expect(f.state()).toMatchObject({ baseline: 1, cutover: NOW, login: "1" });
  expect(f.copy(NOW + 5000)).toBe(1);
  expect(f.said()).toEqual(["before", "new"]);
});

test("No: with that account signed out nothing is written, and the right one is asked about in turn", () => {
  const f = moving();
  f.bridge("OTHERS", "someone else's");
  expect(f.copy()).toBe(0);
  const kept = f.rows();
  f.db.run("delete from user_login");
  // Asked no more at once, before the copier looks again.
  expect(askedWhatsappLogin(f.dir, f.root)).toBeUndefined();
  expect(adoptWhatsappArchive("1", f.dir, f.root)).toBe(false);
  expect(f.copy(NOW + 5000)).toBe(0);
  expect(f.rows()).toEqual(kept);
  expect(existsSync(f.path)).toBe(false);
  // The old link reads on meanwhile.
  expect(f.old("STILL", "still")).toBe(true);
  f.db.run(
    `insert into user_login values ('7','@owner:life.local','{"logged_in_at":1799999999}')`
  );
  expect(f.copy(NOW + 6000)).toBe(0);
  expect(askedWhatsappLogin(f.dir, f.root)).toBe("7");
});

test("with no saved chats the bridge starts by itself: nothing to ask", () => {
  const f = whatsappBridgeFixture();
  f.event("$a", textMessageOf("first"));
  f.map("$a", "A");
  expect(copyWhatsappBridge(f.dir, NOW, f.synapse, f.root, true).messages).toBe(
    1
  );
  expect(askedWhatsappLogin(f.dir, f.root)).toBeUndefined();
});
