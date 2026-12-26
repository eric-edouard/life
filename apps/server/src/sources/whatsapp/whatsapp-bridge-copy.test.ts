import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { DAY } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { whatsappFixture } from "../../test-data/store-fixtures";
import {
  edit,
  NOW,
  PEER,
  PN,
  SELF,
  textMessageOf,
  whatsappBridgeFixture as fixture,
} from "../../test-data/whatsapp-bridge-fixture";
import { archiveCheckpointPath } from "../archive/archived";
import { mediaOf, OWNER } from "../matrix/matrix-homeserver";
import { toAppleS } from "../shared/normalize";
import {
  incomingWhatsapp,
  readWhatsappCaptureIssue,
  whatsappEventOf,
  whatsappNewChatHandleOf,
  whatsappRoomOf,
} from "./whatsapp-bridge";
import { whatsappMessaging } from "./whatsapp-chats";
import {
  whatsappHistory,
  copyRequestedWhatsappHistory,
} from "./whatsapp-history";

test("a missing owner send cannot hold new traffic, pending originals precede edits and get a final lookup after sleep", () => {
  const f = fixture();
  f.event("$failed", textMessageOf("unsent"), OWNER);
  f.event("$late", textMessageOf("A"));
  f.event("$edit", edit("$late", "B"));
  f.event("$again", edit("$late", "A"));
  f.event("$old", textMessageOf("old"));
  f.map("$old", "OLD", false, NOW - 2000);
  f.event("$own", textMessageOf("echo"), SELF);
  f.map("$own", "ECHO", true);
  f.event("$group", textMessageOf("https://example.test"), PEER, "!group");
  f.map("$group", "GROUP", false, NOW, true);
  expect(f.copy()).toBe(3);
  expect(f.rows().map((r) => r.fromMe)).toEqual([0, 1, 0]);
  expect(f.state().pending.length).toBe(4);
  f.map("$late", "LATE");
  expect(f.copy(NOW + 90_000)).toBe(3);
  expect(
    f
      .rows()
      .slice(-3)
      .map((r) => r.text)
  ).toEqual(["A", "B", "A"]);
  expect(f.state()).toMatchObject({
    pending: [],
    skipped: 1,
    linkedAt: NOW - 1000,
  });
  expect(f.copy()).toBe(0);
  f.db.run("delete from message");
  f.remove("$redact", "$late");
  expect(f.copy()).toBe(1);
  expect(f.rows().at(-1)?.id).toBe("bridge-delete:LATE");
  const arrivals = incomingWhatsapp(1, f.dir, 1);
  expect(arrivals.rows.map((r) => r.id)).toEqual(["whatsapp:22@lid/ECHO"]);
  expect(incomingWhatsapp(4, f.dir)).toMatchObject({
    end: 8,
    rows: [{ row: 4 }],
  });
});

test("wrong author, room, bot, malformed events, fake calls and reactions cannot supply a message or an edit", () => {
  const f = fixture();
  f.event("$ok", textMessageOf("A"));
  f.map("$ok", "A");
  f.event("$bad", edit("$ok", "wrong"), SELF);
  f.event("$other", edit("$ok", "wrong"), PEER, "!group");
  f.event("$misplaced", textMessageOf("wrong portal"));
  f.map("$misplaced", "MISPLACED", false, NOW, true);
  f.remove("$redacted", "$misplaced");
  f.event("$bot", textMessageOf("bot"), "@whatsapp_bot:life.local");
  f.map("$bot", "BOT");
  f.event("$wrong", textMessageOf("wrong sender"), PEER);
  f.map("$wrong", "WRONG", true);
  f.event("$malformed", textMessageOf("bad"));
  f.hs.run("update event_json set json='{' where event_id='$malformed'");
  f.event("$call", {
    ...textMessageOf("call"),
    "com.beeper.action_message": { type: "call" },
  });
  f.map("$call", "CALL");
  f.event("$fake", textMessageOf("fake"));
  f.map("$fake", "FAKE::call");
  f.event("$reaction", textMessageOf("bad"), PEER, "!dm", NOW, "m.reaction");
  f.event("$else", textMessageOf("bad"), PEER, "!else");
  f.map("$else", "ELSE");
  expect(f.copy()).toBe(1);
  expect(f.rows()[0]?.text).toBe("A");
  expect(whatsappEventOf(PN, `whatsapp:${PN}/call`, f.root)).toBeUndefined();
  expect(whatsappRoomOf(PN, f.root)).toBe("!dm");
  f.db
    .exec(`insert into portal values ('2@s.whatsapp.net','1','!conflict','Other');
 insert into user_portal values ('2@s.whatsapp.net','1','1','@owner:life.local')`);
  expect(whatsappRoomOf(PN, f.root)).toBeUndefined();
  expect(whatsappNewChatHandleOf(PN, f.root)).toBeUndefined();
  expect(whatsappNewChatHandleOf("3@lid", f.root)).toBe("3@lid");
  f.db.run("update user_login set id='9'");
  expect(whatsappNewChatHandleOf("3@lid", f.root)).toBeUndefined();
});

test("adoption proves an outgoing DM, keeps exact stored aliases, quiets catch-up and holds the cursor on account change", () => {
  const f = fixture();
  const at = new Date(NOW - 5000).toISOString();
  f.archive.run(
    "insert into messages values ('S',?,null,null,null,1,?,0,'native','','seen'), ('A',?,null,null,null,0,?,0,'original','','seen')",
    [PN, at, PN, at]
  );
  f.event("$s", textMessageOf("sent"), OWNER);
  f.map("$s", "S", true, NOW - 1000);
  f.event("$a", textMessageOf("wrong"));
  f.map("$a", "A", false, NOW - 5000);
  f.event("$oldEdit", edit("$a", "before"), PEER, "!dm", NOW - 2000);
  f.event("$history", textMessageOf("history"));
  f.map("$history", "H", false, NOW - 500);
  f.event("$oldGone", textMessageOf("gone"), PEER, "!dm", NOW - 5000);
  f.remove("$r1", "$oldGone");
  expect(f.copy()).toBe(0);
  expect(readWhatsappCaptureIssue(f.dir)).toContain("sent");
  f.db.run("update message set timestamp=?*1000000 where mxid='$s'", [
    NOW - 5000,
  ]);
  expect(f.copy(NOW + 1000)).toBe(1);
  expect(readWhatsappCaptureIssue(f.dir)).toBeUndefined();
  expect(f.state()).toMatchObject({ baseline: 2, cutover: NOW });
  f.db.run("update user_login set id='9'");
  f.event("$edit", edit("$a", "after"));
  f.remove("$r2", "$a");
  f.event("$gone", textMessageOf("missing"));
  f.remove("$r3", "$gone");
  expect(f.copy()).toBe(0);
  expect(f.state().after).toBe(6);
  expect(readWhatsappCaptureIssue(f.dir)).toContain("account");
  f.db.run(
    "update user_login set id='1',metadata='{\"logged_in_at\":1800000001}'"
  );
  expect(f.copy(NOW + 5000)).toBe(2);
  expect(f.copy(NOW + 65_000)).toBe(2);
  expect(
    f
      .rows()
      .slice(3, 5)
      .map((r) => [r.chat, r.id])
  ).toEqual([
    [PN, "A"],
    [PN, "bridge-delete:A"],
  ]);
  expect(f.rows()[5]?.id).toStartWith("bridge-redacted:");
  expect(f.state().linkedAt).toBe(NOW - 1000);
  expect(incomingWhatsapp(1, f.dir).rows.map((r) => r.row)).toEqual([6]);
});

test("export-only archives admit a fresh link and already redacted incoming originals have no send target", () => {
  const f = fixture();
  f.archive.run(
    "insert into messages values ('export:x','export:x',null,null,null,1,'old',0,'export','','seen')"
  );
  f.event("$in", textMessageOf("received"));
  f.remove("$gone", "$in");
  f.event("$out", textMessageOf("failed"), OWNER);
  f.event(
    "$redact",
    { redacts: "$out" },
    OWNER,
    "!dm",
    NOW,
    "m.room.redaction"
  );
  expect(f.copy()).toBe(0);
  expect(f.copy(NOW + 61_000)).toBe(2);
  expect(f.rows()[1]?.id).toStartWith("bridge-redacted:");
  expect(
    whatsappEventOf(PN, `whatsapp:${PN}/${f.rows()[1]?.id}`, f.root)
  ).toBeUndefined();
  expect(f.copy(NOW + 61_000)).toBe(0);
});

test("local files only, voice, file names, captions and HD replacements", () => {
  const f = fixture();
  const url = "mxc://life.local/abcdefgh";
  const localFile = (id: string) => {
    const path = mediaOf(id, f.synapse);
    if (path === undefined) throw new Error("missing media path");
    return path;
  };
  const file = localFile(url);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "media");
  const link = "mxc://life.local/abcdlink";
  symlinkSync(file, localFile(link));
  const folded = "mxc://life.local/ABCDfolded";
  const foldedFile = localFile(folded);
  mkdirSync(dirname(foldedFile), { recursive: true });
  writeFileSync(foldedFile, "folded");
  const doc = {
    msgtype: "m.file",
    body: "a.pdf",
    url,
    info: { mimetype: "application/pdf" },
  };
  const contents = [
    doc,
    { ...doc, filename: "a.pdf", body: "caption" },
    {
      ...doc,
      msgtype: "m.audio",
      info: { mimetype: "audio/ogg; codecs=opus" },
    },
    { ...doc, url: link },
    { ...doc, url: "mxc://evil/abcdefgh" },
    { ...doc, url: "mxc://life.local/../../unsafe" },
    { ...doc, url: "mxc://life.local/missing" },
    { ...doc, msgtype: "m.image", info: { mimetype: "../../bad" } },
    { ...doc, url: folded },
  ];
  for (const [i, c] of contents.entries()) {
    f.event(`$${i}`, c);
    f.map(`$${i}`, `M${i}`);
  }
  f.event("$hd", {
    ...edit("$7", "HD"),
    "m.new_content": {
      ...doc,
      msgtype: "m.image",
      info: { mimetype: "image/jpeg" },
      filename: "photo.jpg",
      body: "HD",
    },
  });
  expect(f.copy()).toBe(10);
  const rows = f.rows();
  expect(rows[0]).toMatchObject({ type: 8, text: "a.pdf" });
  expect(rows[1]).toMatchObject({ type: 0, text: "caption" });
  expect(rows[2]?.media).toEndWith(".ogg");
  expect(rows.slice(3, 7).every((r) => !r.media)).toBeTrue();
  expect(rows[7]?.media).toEndWith(".bin");
  expect(rows[8]?.media).toEndWith(".pdf");
  expect(rows[9]?.media).toEndWith(".jpg");
  expect(readFileSync(join(f.dir, "media", rows[9]?.media ?? ""), "utf8")).toBe(
    "media"
  );
});

test("a failed slice rolls back and resumes without replaying edits after a committed slice", () => {
  const f = fixture();
  f.event("$a", textMessageOf("A"));
  f.map("$a", "A", false, NOW - 2000);
  f.event("$edit", edit("$a", "B"));
  f.event("$again", edit("$a", "A"));
  f.archive.exec(
    "create trigger fail before insert on messages when new.text='B' begin select raise(abort,'failed'); end"
  );
  expect(() => f.copy()).toThrow("failed");
  expect(f.rows()).toHaveLength(0);
  const start = f.state();
  expect(start.after).toBe(0);
  const next = readFileSync(`${f.path}.next`);
  f.archive.exec("drop trigger fail");
  expect(f.copy()).toBe(3);
  writeFileSync(f.path, JSON.stringify(start));
  writeFileSync(`${f.path}.next`, next);
  expect(f.copy()).toBe(0);
  expect(f.rows()).toHaveLength(3);
  expect(incomingWhatsapp(1, f.dir).rows).toHaveLength(0);
});

test("a redaction waits for its pending original and uses a real mapping that arrived while asleep", () => {
  const f = fixture();
  f.event("$a", textMessageOf("first"));
  f.remove("$r", "$a");
  f.event("$b", textMessageOf("second"));
  f.map("$b", "B");
  expect(f.copy()).toBe(1);
  f.map("$a", "A");
  expect(f.copy(NOW + 61_000)).toBe(2);
  expect(f.rows().map((r) => r.id)).toEqual(["B", "A", "bridge-delete:A"]);
  expect(f.state().skipped).toBe(0);
});

test("slow-own-file: his own file is waited for a day and its upload, however slow the line, holds nothing else back, survives a restart, and keeps a deletion made meanwhile", () => {
  const f = fixture();
  const file = (name: string, size?: number) => ({
    body: name,
    info: { mimetype: "video/mp4", size },
    msgtype: "m.video",
    url: "mxc://life.local/made-up",
  });
  f.event("$film", file("film.mp4", 100_000_000), OWNER);
  f.event("$gone", file("gone.mp4", 100_000_000), OWNER);
  f.event("$never", file("never.mp4", 100_000_000), OWNER);
  f.event("$small", file("small.mp4", 1000), OWNER);
  f.event("$theirs", file("theirs.mp4", 100_000_000));
  f.event("$unsaid", file("unsaid.mp4"), OWNER);
  expect(f.copy()).toBe(0);
  f.event("$text", textMessageOf("meanwhile"));
  f.map("$text", "TEXT");
  f.event("$r", { redacts: "$gone" }, OWNER, "!dm", NOW, "m.room.redaction");
  expect(f.copy(NOW + 1000)).toBe(1);
  // The pass reads its pending events back from disk each time, as a restarted process does.
  expect(f.copy(NOW + 200_000)).toBe(0);
  expect(f.state().pending).toHaveLength(6);
  expect(f.state().skipped).toBe(1);
  f.map("$film", "FILM", true);
  f.map("$gone", "GONE", true);
  // 100 MB takes 400 s at 2 Mbit/s: this line is slower.
  expect(f.copy(NOW + 600_000)).toBe(3);
  expect(f.rows().map((r) => r.id)).toEqual([
    "TEXT",
    "FILM",
    "GONE",
    "bridge-delete:GONE",
  ]);
  // A file that never went is let go after a day and its 400 s.
  expect(f.copy(NOW + DAY + 399_000)).toBe(0);
  expect(f.state().pending).toHaveLength(1);
  expect(f.copy(NOW + DAY + 400_000)).toBe(0);
  expect(f.state()).toMatchObject({ pending: [], skipped: 4 });
});

test("slower-than-slow-line: his 100 MB file recorded after 600 s still reaches the archive", () => {
  const f = fixture();
  f.event(
    "$film",
    {
      body: "film.mp4",
      info: { mimetype: "video/mp4", size: 100_000_000 },
      msgtype: "m.video",
      url: "mxc://life.local/made-up",
    },
    OWNER
  );
  expect(f.copy()).toBe(0);
  expect(f.copy(NOW + 590_000)).toBe(0);
  f.map("$film", "FILM", true);
  expect(f.copy(NOW + 600_000)).toBe(1);
  expect(f.state()).toMatchObject({ pending: [], skipped: 0 });
});

test("capture reads one bounded fresh slice per tick", () => {
  const f = fixture();
  f.hs.transaction(() => {
    for (let i = 0; i < 500; i++)
      f.event(`$${i}`, textMessageOf("bot"), "@bot:life.local");
  })();
  f.event("$next", textMessageOf("next"));
  f.map("$next", "NEXT");
  expect(f.copy()).toBe(0);
  expect(f.state().after).toBe(500);
  expect(f.copy()).toBe(1);
  expect(f.copy()).toBe(0);
});

test("an explicit Desktop import verifies disjoint history only with both independent outgoing matches", () => {
  const f = fixture();
  const desktop = whatsappFixture();
  const at = new Date(NOW - 120000).toISOString();
  f.archive.run(
    "insert into messages values ('old',?,null,null,null,1,?,0,'before','','seen')",
    [PN, at]
  );
  f.event("$recent", textMessageOf("after"), SELF);
  f.map("$recent", "recent", true, NOW - 500);
  expect(f.copy()).toBe(0);
  expect(readWhatsappCaptureIssue(f.dir)).toContain(
    "WhatsApp, then Import older chats"
  );
  expect(existsSync(f.path)).toBe(false);
  expect(whatsappRoomOf(PN, f.root)).toBeUndefined();
  desktop.wa.run("insert into ZWACHATSESSION values (2,'22@lid','Test')");
  desktop.add(1, "recent", 0, "after");
  desktop.add(2, "old", 0, "before");
  desktop.add(3, "gap", 0, "missed");
  desktop.wa.run(
    "update ZWAMESSAGE set ZCHATSESSION=2,ZISFROMME=1,ZMESSAGEDATE=? where Z_PK=1",
    [toAppleS(NOW - 500)]
  );
  desktop.wa.run(
    "update ZWAMESSAGE set ZCHATSESSION=2,ZMESSAGEDATE=? where Z_PK=2",
    [toAppleS(NOW - 120000)]
  );
  desktop.wa.run("update ZWAMESSAGE set ZMESSAGEDATE=? where Z_PK=3", [
    toAppleS(NOW - 90000),
  ]);
  const run = () => {
    expect(whatsappHistory("start", f.dir, f.root).phase).toBe("copying");
    copyRequestedWhatsappHistory(f.dir, f.root, desktop.source);
    return whatsappHistory("status", f.dir, f.root).phase;
  };
  // The current account matches, but the only older message was received.
  expect(run()).toBe("unverified");
  expect(existsSync(f.path)).toBe(false);
  expect(f.rows()).toHaveLength(1);
  desktop.wa.run("update ZWAMESSAGE set ZISFROMME=1 where Z_PK=2");
  desktop.wa.run("update ZWAMESSAGE set ZISFROMME=0 where Z_PK=1");
  expect(run()).toBe("unverified");
  expect(existsSync(f.path)).toBe(false);
  desktop.wa.run("update ZWAMESSAGE set ZISFROMME=1 where Z_PK=1");
  expect(run()).toBe("done");
  expect(f.state().baseline).toBe(1);
  f.event("$new", textMessageOf("live"));
  f.map("$new", "new");
  expect(f.copy()).toBe(2);
  expect(readWhatsappCaptureIssue(f.dir)).toBeUndefined();
  expect(f.rows().map((r) => r.id)).toEqual(["old", "gap", "recent", "new"]);
  expect(incomingWhatsapp(1, f.dir).rows.map((r) => r.id)).toEqual([
    "whatsapp:22@lid/new",
  ]);
  expect(whatsappRoomOf(PN, f.root)).toBe("!dm");
  desktop.wa.close();
});

test("a later visible event cannot advance past a still uncommitted WhatsApp message", () => {
  const f = fixture();
  f.event("$other", textMessageOf("other"), OWNER, "!other");
  f.hs.run("update events set stream_ordering=2");
  f.hs.run("update stream_positions set stream_id=0");
  expect(f.copy()).toBe(0);
  expect(f.state().after).toBe(0);
  f.event("$late", textMessageOf("sent earlier"));
  f.hs.run("update events set stream_ordering=1 where event_id='$late'");
  f.hs.run("update stream_positions set stream_id=2");
  f.map("$late", "LATE");
  expect(f.copy()).toBe(1);
  expect(f.state().after).toBe(2);
  expect(f.copy()).toBe(0);
  expect(f.rows().map((r) => r.id)).toEqual(["LATE"]);
});

test("other networks' backlogs and owner echoes stay out of WhatsApp pages and retries", () => {
  const f = fixture();
  f.hs.transaction(() => {
    for (let i = 0; i < 550; i++)
      f.event(`$other${i}`, textMessageOf("other"), OWNER, "!other");
  })();
  f.event("$dm", textMessageOf("now"));
  f.map("$dm", "NOW");
  expect(f.copy()).toBe(1);
  expect(f.state()).toMatchObject({ pending: [], skipped: 0, after: 551 });
  f.event("$before", textMessageOf("race"), PEER, "!new");
  expect(f.copy()).toBe(0);
  expect(f.state().pending).toHaveLength(1);
  f.db.run("update portal set mxid='!new' where id='22@lid'");
  f.map("$before", "RACE");
  expect(f.copy()).toBe(1);
});

const VIEW_ONCE =
  "You received a view once message. For added privacy, you can only open it on the WhatsApp app.";
const notice = (body: string, extra: object = {}) => ({
  body,
  msgtype: "m.notice",
  ...extra,
});
// No bridge beside the archive: its own state (reactions, read marks) is another test's.
const readsOf = (f: ReturnType<typeof fixture>) =>
  whatsappMessaging({ archive: f.dir, bridges: join(f.dir, "none") });
const pageOf = (f: ReturnType<typeof fixture>) =>
  new Map(
    readsOf(f)
      .page("22@lid", {}, 50)
      .map((m) => [m.id.split("/")[1], m])
  );
/** A file of the homeserver the bridge uploaded. */
function upload(f: ReturnType<typeof fixture>, name: string) {
  const url = `mxc://life.local/${name}`;
  const file = mediaOf(url, f.synapse) ?? "";
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, name);
  return url;
}
/** One incoming message of each kind the bridge writes, as mautrix-whatsapp v0.2611.0 does. */
function everyKind(f: ReturnType<typeof fixture>) {
  const say = (name: string, content: object, type = "m.room.message") => {
    f.event(`$${name}`, content, PEER, "!dm", NOW, type);
    f.map(`$${name}`, name);
  };
  say("asked", textMessageOf("Lunch?"));
  say("reply", {
    ...textMessageOf("Yes"),
    "m.relates_to": { "m.in_reply_to": { event_id: "$asked" } },
  });
  say("link", {
    ...textMessageOf("https://example.test/a"),
    "com.beeper.linkpreviews": [
      {
        matched_url: "https://example.test/a",
        "og:image": upload(f, "previewpicture"),
        "og:image:type": "image/jpeg",
        "og:title": "A page",
      },
    ],
  });
  say("bare", {
    ...textMessageOf("no preview"),
    "com.beeper.linkpreviews": [],
  });
  say(
    "sticker",
    {
      body: "🎉",
      info: { mimetype: "image/webp" },
      url: upload(f, "stickerpicture"),
    },
    "m.sticker"
  );
  say("gif", {
    body: "a.mp4",
    info: { "fi.mau.gif": true, mimetype: "video/mp4" },
    msgtype: "m.video",
    url: upload(f, "loopedvideo"),
  });
  say("place", {
    body: "Location: Cafe\nA street\nhttps://maps.example.test/?q=1,2",
    geo_uri: "geo:1,2",
    msgtype: "m.location",
  });
  say("live", notice("Started sharing live location"));
  say("once", notice(VIEW_ONCE, { "fi.mau.whatsapp.undecryptable": true }));
  say(
    "locked",
    notice("Decrypting message from WhatsApp failed, waiting", {
      "fi.mau.whatsapp.undecryptable": true,
    })
  );
  say("code", notice("You received a one-time passcode. For added security"));
  say(
    "unknown",
    notice("Unknown message type, please view it on the WhatsApp app")
  );
  say(
    "failed",
    notice(
      "Failed to bridge photo, please view it on the WhatsApp app\n\nThe harbour"
    )
  );
  say("album", notice("Sent an album with 2 images:"));
  f.event("$ring", {
    ...textMessageOf("Incoming call. Use the WhatsApp app to answer."),
    "com.beeper.action_message": { type: "call" },
  });
  f.db.run(
    "insert into message values ('fake:22@lid:22@lid:call-RING','$ring','22@lid','1','lid-22',?*1000000)",
    [NOW]
  );
}

test("whatsapp-bridge-keeps-every-kind: replies, previews, stickers, GIFs, calls, places and notices reach the chat page", () => {
  const f = fixture();
  everyKind(f);
  expect(f.copy()).toBe(14);
  const page = pageOf(f);
  expect(page.get("reply")?.replyTo).toBe("whatsapp:22@lid/asked");
  expect(page.get("link")).toMatchObject({
    kind: "link",
    link: {
      hasImage: true,
      title: "A page",
      url: "https://example.test/a",
    },
  });
  expect(page.get("bare")).toMatchObject({ kind: "text", link: null });
  const picture = readsOf(f).fileOf(
    "22@lid",
    "whatsapp:22@lid/link",
    "preview"
  );
  expect(readFileSync(picture?.path ?? "", "utf8")).toBe("previewpicture");
  expect(page.get("sticker")).toMatchObject({
    kind: "sticker",
    sticker: { format: "image" },
  });
  expect(page.get("sticker")?.unavailable).toBeUndefined();
  expect(page.get("gif")).toMatchObject({
    files: [{ kind: "gif", present: true }],
    kind: "gif",
  });
  expect(page.get("place")?.text).toContain("Cafe");
  expect(page.get("RING")).toMatchObject({
    call: { missed: false, seconds: null },
    fromMe: false,
    kind: "call",
  });
  expect(page.get("failed")).toMatchObject({
    files: [{ kind: "photo", present: false }],
    kind: "photo",
    text: "The harbour",
  });
  expect(
    ["live", "once", "locked", "code", "unknown"].map((n) => {
      const m = page.get(n);
      return [m?.unavailable?.kind, m?.unavailable?.reason, m?.text, m?.sender];
    })
  ).toEqual([
    ["location", "unsupported", "", "22@lid"],
    ["message", "view-once", "", "22@lid"],
    ["message", "undecryptable", "", "22@lid"],
    ["message", "withheld", "", "22@lid"],
    ["message", "unsupported", "", "22@lid"],
  ]);
  expect(page.has("album")).toBe(false);
  // A call is no arrival.
  expect(
    incomingWhatsapp(1, f.dir).rows.some((r) => r.id.endsWith("/RING"))
  ).toBe(false);
});

test("whatsapp-undecryptable-then-resent: the resent message takes the place of the one that could not be read", () => {
  const f = fixture();
  f.event(
    "$locked",
    notice("Decrypting message from WhatsApp failed, waiting", {
      "fi.mau.whatsapp.undecryptable": true,
    })
  );
  f.map("$locked", "LOCKED");
  f.copy();
  expect(pageOf(f).get("LOCKED")?.unavailable).toBeDefined();
  f.event("$resent", edit("$locked", "Here it is"));
  f.copy();
  expect(pageOf(f).get("LOCKED")).toMatchObject({
    edited: null,
    kind: "text",
    text: "Here it is",
  });
  expect(pageOf(f).get("LOCKED")?.unavailable).toBeUndefined();
});

const refillFile = (f: ReturnType<typeof fixture>) =>
  archiveCheckpointPath("whatsapp-bridge-details", f.dir);
/** Leaves the archive as the earlier copier did: `dropped` stanzas have no row, edit, deletion or index entry; no message has details. */
function asEarlierCopierLeft(
  f: ReturnType<typeof fixture>,
  ...dropped: string[]
) {
  f.archive.run("delete from message_details");
  for (const id of dropped)
    f.archive.run("delete from messages where id in (?, ?)", [
      id,
      `bridge-delete:${id}`,
    ]);
  const page = `${f.path}.0`;
  const index = readJson<Record<string, { id: string }>>(page) ?? {};
  writeFileSync(
    page,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(index).filter(([, t]) => !dropped.includes(t.id))
      )
    )
  );
  rmSync(refillFile(f));
}
const DROPPED = [
  "sticker",
  "place",
  "live",
  "once",
  "locked",
  "code",
  "unknown",
  "failed",
  "RING",
];
/** What a person sees of the chat, but when Life saw it. */
const seenOf = (f: ReturnType<typeof fixture>) =>
  [...pageOf(f)]
    .map(([id, m]) => ({
      ...m,
      deleted: m.deleted !== null,
      edited: m.edited !== null,
      id,
    }))
    .sort((a, b) => (a.id ?? "").localeCompare(b.id ?? ""));

test("whatsapp-bridge-details-refill: what an earlier copier dropped comes back with its edits and deletions, once, as history", () => {
  const f = fixture();
  everyKind(f);
  f.event("$edited", edit("$asked", "Lunch today?"));
  f.event("$resent", edit("$locked", "Here it is"));
  f.event("$photo", {
    "m.new_content": {
      body: "The harbour",
      filename: "a.jpg",
      info: { mimetype: "image/jpeg" },
      msgtype: "m.image",
      url: upload(f, "harbourpicture"),
    },
    "m.relates_to": { event_id: "$failed", rel_type: "m.replace" },
  });
  f.remove("$gone1", "$sticker");
  f.remove("$gone2", "$place");
  f.copy();
  const live = seenOf(f);
  const liveRows = f.rows().length;
  expect(pageOf(f).get("failed")).toMatchObject({
    files: [{ kind: "photo", present: true }],
    text: "The harbour",
  });
  expect(pageOf(f).get("locked")?.text).toBe("Here it is");
  expect(pageOf(f).get("place")).toHaveProperty("deleted.at");
  expect(pageOf(f).get("sticker")).toHaveProperty("deleted.at");

  asEarlierCopierLeft(f, ...DROPPED);
  expect(seenOf(f)).not.toEqual(live);
  const kept = f.rows().length;
  expect(f.copy()).toBe(liveRows - kept);
  expect(seenOf(f)).toEqual(live);
  const details = () =>
    f.archive.query("select count(*) as n from message_details").get();
  const before = details();
  expect(f.copy()).toBe(0);
  // Run again from the start, it adds nothing.
  rmSync(refillFile(f));
  expect(f.copy()).toBe(0);
  expect(details()).toEqual(before);
  expect(seenOf(f)).toEqual(live);
});

test("whatsapp-refill-is-history: restored messages wake no agent, interrupted or not, while a waiting and a new one do", () => {
  const f = fixture();
  f.event("$place", { body: "Cafe", msgtype: "m.location" });
  f.map("$place", "PLACE");
  f.event("$moved", edit("$place", "Moved"));
  f.event("$waiting", textMessageOf("soon"));
  f.copy();
  asEarlierCopierLeft(f, "PLACE");
  const ids = () => incomingWhatsapp(1, f.dir).rows.map((r) => r.id);
  // Interrupted after its rows, before its range was written.
  f.map("$waiting", "WAITING");
  f.copy();
  expect(f.rows().map((r) => r.text)).toEqual(["Cafe", "Moved"]);
  writeJson(refillFile(f), {
    ...readJson<object>(refillFile(f)),
    after: 0,
    to: undefined,
  });
  expect(ids()).toEqual([]);
  expect(f.copy()).toBe(0);
  expect(ids()).toEqual([]);
  f.event("$new", { body: "Station", msgtype: "m.location" });
  f.map("$new", "NEW");
  expect(f.copy()).toBe(2);
  expect(ids()).toEqual(["whatsapp:22@lid/WAITING", "whatsapp:22@lid/NEW"]);
});

test("whatsapp-refill-across-slices: an edit and a deletion slices after their originals still find them, and stay older than a live edit", () => {
  const f = fixture();
  f.event("$locked", notice(VIEW_ONCE));
  f.map("$locked", "LOCKED");
  f.event("$place", { body: "Cafe", msgtype: "m.location" });
  f.map("$place", "PLACE");
  f.hs.transaction(() => {
    for (let i = 0; i < 510; i++) f.event(`$n${i}`, notice("Pinned a message"));
  })();
  f.event("$resent", edit("$locked", "First"));
  f.remove("$gone", "$place");
  f.copy();
  f.copy();
  asEarlierCopierLeft(f, "LOCKED", "PLACE");
  // The bridge forgets a message it removed.
  f.db.run("delete from message where mxid = '$place'");
  f.event("$later", edit("$locked", "Second"), PEER, "!dm", NOW + 1000);
  for (let i = 0; i < 4; i++) f.copy();
  expect(f.rows().filter((r) => r.id === "LOCKED")).toMatchObject([
    { type: 12 },
    { text: "First" },
    { text: "Second" },
  ]);
  expect(pageOf(f).get("LOCKED")?.text).toBe("Second");
  expect([...pageOf(f).values()].find((m) => m.text === "Cafe")).toHaveProperty(
    "deleted.at"
  );
  expect(f.rows()).toHaveLength(5);
  expect(f.state()).toMatchObject({ pending: [], skipped: 0 });
});

test("whatsapp-homeserver-generation: fresh homeserver resets after/pending and avoids duplicates; same-gen regression throws", () => {
  const f = fixture();
  for (let i = 1; i <= 5; i++) {
    f.event(`$old${i}`, textMessageOf(`msg ${i}`), PEER, "!dm", NOW + i * 1000);
    f.map(`$old${i}`, `M${i}`, false, NOW + i * 1000);
  }
  // Leave a stale pending event on the old homeserver too.
  f.event("$stale", textMessageOf("unmapped"), PEER, "!dm", NOW + 6000);
  expect(f.copy(NOW + 6000)).toBe(5);
  const oldState = f.state();
  expect(oldState.after).toBe(6);
  expect(oldState.pending).toHaveLength(1);
  expect(oldState.homeserverId).toBeDefined();

  // Swap in a fresh post-move homeserver with lower stream_ordering (top = 2 < after = 6).
  f.hs.close();
  rmSync(f.synapse, { force: true });
  const freshHs = new Database(f.synapse);
  freshHs.run(`create table events(stream_ordering integer primary key,event_id text,room_id text,type text,sender text,origin_server_ts integer,rejection_reason text,outlier integer default 0);
   create table stream_positions(stream_name text,instance_name text,stream_id integer);
   insert into stream_positions values ('events','master',0);
   create table event_json(event_id text,json text);
   create table current_state_events(room_id,type,event_id);
   create table room_memberships(room_id,user_id,membership,display_name,event_stream_ordering);`);
  const addFresh = (id: string, body: string, ts: number) => {
    freshHs.run(
      "insert into events(event_id,room_id,sender,origin_server_ts,type) values (?,?,?,?,?)",
      [id, "!dm", PEER, ts, "m.room.message"]
    );
    freshHs.run("insert into event_json values (?,?)", [
      id,
      JSON.stringify({ content: textMessageOf(body) }),
    ]);
    freshHs.run(
      "update stream_positions set stream_id=(select max(stream_ordering) from events)"
    );
  };
  // Replayed message with existing native ID M5 (must NOT duplicate) + genuinely new message M6.
  addFresh("$fresh1", "msg 5", NOW + 5000);
  f.map("$fresh1", "M5", false, NOW + 5000);
  addFresh("$fresh2", "after move", NOW + 10_000);
  f.map("$fresh2", "M6", false, NOW + 10_000);

  expect(f.copy(NOW + 10_000)).toBe(1);
  expect(f.rows().map((r) => r.id)).toEqual([
    "M1",
    "M2",
    "M3",
    "M4",
    "M5",
    "M6",
  ]);
  const afterMove = f.state();
  expect(afterMove.after).toBe(2);
  expect(afterMove.pending).toEqual([]);
  expect(afterMove.login).toBe(oldState.login);
  expect(afterMove.homeserverId).not.toBe(oldState.homeserverId);
  // Second pass is a zero-row no-op.
  expect(f.copy(NOW + 11_000)).toBe(0);

  // Legacy upgrade case: pre-B3 checkpoint without homeserverId meeting a lower top resets cleanly.
  const { homeserverId: _, ...legacy } = afterMove;
  writeJson(f.path, { ...legacy, after: 50, pending: [[49, NOW]] });
  addFresh("$fresh3", "legacy catchup", NOW + 12_000);
  f.map("$fresh3", "M7", false, NOW + 12_000);
  expect(f.copy(NOW + 12_000)).toBe(1);
  expect(f.rows().map((r) => r.id)).toEqual([
    "M1",
    "M2",
    "M3",
    "M4",
    "M5",
    "M6",
    "M7",
  ]);
  expect(f.state()).toMatchObject({
    after: 3,
    homeserverId: afterMove.homeserverId,
    pending: [],
  });

  // Same-generation regression when homeserverId ALREADY matches must NOT silently reset.
  writeJson(f.path, { ...f.state(), after: 99 });
  expect(() => f.copy(NOW + 13_000)).toThrow(
    "copied past the homeserver's newest event"
  );
  expect(f.state().after).toBe(99);
  freshHs.close();
});
