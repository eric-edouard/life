import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bridgedSource, portalOf } from "../bridges/bridged";
import { imessageSource } from "../imessage/imessage-source";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { whatsappSource } from "../whatsapp/whatsapp-source";
import type { ChatOpenFacts, Network } from "./networks";
import { NETWORKS, networkNamed, telegramCallOf } from "./networks";

test("every network says how it signs in on the Mac: its bridge's login flow", () => {
  for (const n of NETWORKS) {
    expect(n.loginFlow.trim()).not.toBe("");
  }
  expect(new Set(NETWORKS.map((n) => n.name)).size).toBe(NETWORKS.length);
});

test("telegramCallOf reads the pinned Telegram bridge's call notices, made up", () => {
  expect(telegramCallOf("Call missed")).toEqual({
    missed: true,
    seconds: 0,
    video: false,
  });
  expect(telegramCallOf("Video call rejected")).toEqual({
    missed: true,
    seconds: 0,
    video: true,
  });
  expect(telegramCallOf("Call ended (1 minute and 5 seconds)")).toEqual({
    seconds: 65,
    video: false,
  });
  expect(
    telegramCallOf("Video call disconnected (1 hour, 2 minutes and 3 seconds)")
  ).toEqual({ seconds: 3723, video: true });
  // Ended without duration is 0 s, distinct from missed/rejected.
  expect(telegramCallOf("Call ended")).toEqual({ seconds: 0, video: false });
  expect(telegramCallOf("Call me later")).toBeUndefined();
  expect(telegramCallOf("Started a video chat")).toBeUndefined();
});

const APP_ROOT = /^[a-z-]+:\/\//;

// chat-open-link-exact-or-root (spec §9.2): one row per network; none means the app's root (`appOpenUrl`).
test("chat-open-link-exact-or-root: each network's exact thread link, else none (its app's root)", () => {
  const facts = (more: Partial<ChatOpenFacts> = {}): ChatOpenFacts => ({
    chat: "!room:life.local",
    handles: [],
    isGroup: false,
    ...more,
  });
  const open = (n: Network["name"], c: ChatOpenFacts) =>
    networkNamed(n).chatOpenOf?.(c);
  const wa = whatsappSource.chatOpenOf;
  expect(wa?.(facts({ chat: "33600000009@s.whatsapp.net" }))).toBe(
    "whatsapp://send?phone=33600000009"
  );
  expect(wa?.(facts({ chat: "123456789@lid" }))).toBeUndefined();
  expect(
    wa?.(facts({ chat: "12036300000@g.us", isGroup: true }))
  ).toBeUndefined();
  const im = imessageSource.chatOpenOf;
  expect(
    im?.(facts({ chat: "+33600000009", handles: ["+33 6 00 00 00 09"] }))
  ).toBe("sms:+33600000009");
  // Single-member fallback when chat identifier itself isn't a bare handle.
  expect(
    im?.(facts({ chat: "opaque-1to1", handles: ["+33 6 00 00 00 09"] }))
  ).toBe("sms:+33600000009");
  // Ambiguous 1:1 handles or unlinkable identifiers return undefined (never guess or open blank recipient).
  expect(
    im?.(
      facts({
        chat: "opaque-1to1",
        handles: ["+33600000009", "mai@example.com"],
      })
    )
  ).toBeUndefined();
  // Group iMessage falls back to messages:// instead of emitting broken sms:/open?addresses=...
  expect(
    im?.(
      facts({
        chat: "chat123",
        handles: ["+33600000009", "mai@example.com"],
        isGroup: true,
      })
    )
  ).toBeUndefined();
  expect(open("telegram", facts({ handles: ["@mai_t"] }))).toBe(
    "tg://resolve?domain=mai_t"
  );
  expect(open("telegram", facts({ handles: ["123456789"] }))).toBeUndefined();
  expect(
    open("telegram", facts({ handles: ["@mai_t", "@ben_c"], isGroup: true }))
  ).toBeUndefined();
  const portal = (
    id: string,
    other: string | null,
    identifiers: string[] = []
  ) => ({ id, identifiers, other });
  expect(open("messenger", facts({ portal: portal("1", "100001") }))).toBe(
    "fb-messenger://user-thread/100001"
  );
  expect(
    open("messenger", facts({ isGroup: true, portal: portal("2", null) }))
  ).toBeUndefined();
  expect(
    open(
      "instagram",
      facts({ portal: portal("340282", "17841", ["instagram:mai.t"]) })
    )
  ).toBe("https://ig.me/m/mai.t");
  expect(open("instagram", facts({ portal: portal("340282", "17841") }))).toBe(
    "https://www.instagram.com/direct/t/340282/"
  );
  expect(
    open(
      "instagram",
      facts({ isGroup: true, portal: portal("340283", null, ["instagram:x"]) })
    )
  ).toBe("https://www.instagram.com/direct/t/340283/");
  expect(open("line", facts({ handles: ["u1"] }))).toBeUndefined();
  expect(
    open(
      "linkedin",
      facts({
        portal: portal(
          "urn:li:msg_conversation:(urn:li:fsd_profile:ACoAAB1,2-ZmJkMQ==)",
          null
        ),
      })
    )
  ).toBe("https://www.linkedin.com/messaging/thread/2-ZmJkMQ==/");
  // Every messaging network has a root to fall back to.
  for (const n of NETWORKS) {
    expect(networkNamed(n.name).appOpenUrl).toMatch(APP_ROOT);
  }
  expect(imessageSource.appOpenUrl).toBe("messages://");
  // `chatLinkOf` is a different thing and stays as it was.
  expect(whatsappSource.chatLinkOf?.("+33 6 00 00 00 09")).toBe(
    "https://wa.me/33600000009"
  );
});

test("chat-open-link-exact-or-root: a bridged room's portal is read from the bridge's own database, with its ghost's identifiers", () => {
  const bridges = mkdtempSync(join(tmpdir(), "bridges-"));
  mkdirSync(join(bridges, "instagram"));
  const db = new Database(join(bridges, "instagram", "instagram.db"));
  db.run(
    "create table portal (bridge_id text, id text, receiver text, mxid text, other_user_id text)"
  );
  db.run("create table ghost (bridge_id text, id text, identifiers text)");
  db.run(
    "insert into portal values ('instagram', '340282', '', '!a:life.local', '17841'), ('instagram', '340283', '', '!g:life.local', null)"
  );
  db.run(
    `insert into ghost values ('instagram', '17841', '[null,"instagram:mai.t"]')`
  );
  // Missing or malformed optional identifiers must not hide this portal or its neighbors.
  const cases = [
    ["null", "340284"],
    ["{}", "340285"],
    ["bad JSON", "340286"],
  ] as const;
  for (const [raw, id] of cases) {
    db.run("insert into portal values ('instagram', ?, '', ?, ?)", [
      id,
      `!${id}:life.local`,
      id,
    ]);
    db.run("insert into ghost values ('instagram', ?, ?)", [id, raw]);
  }
  db.close();
  try {
    for (const [, id] of cases) {
      const chat = `!${id}:life.local`;
      const portal = portalOf("instagram", chat, bridges);
      expect(portal).toEqual({ id, identifiers: [], other: id });
      expect(
        networkNamed("instagram").chatOpenOf?.({
          chat,
          handles: [],
          isGroup: false,
          portal,
        })
      ).toBe(`https://www.instagram.com/direct/t/${id}/`);
    }
    expect(portalOf("instagram", "!a:life.local", bridges)).toEqual({
      id: "340282",
      identifiers: ["instagram:mai.t"],
      other: "17841",
    });
    expect(portalOf("instagram", "!g:life.local", bridges)).toEqual({
      id: "340283",
      identifiers: [],
      other: null,
    });
    expect(portalOf("instagram", "!none:life.local", bridges)).toBeUndefined();
    // The source reads Life's own bridges folder: a 1:1 names the other person, a group no one.
    cpSync(join(bridges, "instagram"), join(BRIDGES, "instagram"), {
      recursive: true,
    });
    const { portalHandleOf } = bridgedSource(networkNamed("instagram"));
    expect(
      ["!a:life.local", "!g:life.local", "!none:life.local"].map((room) =>
        portalHandleOf?.(room)
      )
    ).toEqual(["17841", undefined, undefined]);
    // A damaged store names no one, and throws nothing.
    mkdirSync(join(bridges, "line"));
    writeFileSync(
      join(bridges, "line", "line.db"),
      "not a database".repeat(99)
    );
    expect(portalOf("line", "!a:life.local", bridges)).toBeUndefined();
  } finally {
    rmSync(bridges, { force: true, recursive: true });
  }
});
