import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { Imported } from "../../records/imported";
import type { Person } from "../../records/people-file";
import type { SourceEvent } from "../../records/source";
import { readAssistant } from "../../sources/assistants/assistants";
import {
  chatEvent as msg,
  unitPeople as people,
} from "../../test-data/record-fixtures";
import { claudeExport } from "../../test-data/store-fixtures";
import { foldsOf } from "../people/who";
import { IMPORTED } from "../store/memory-paths";
import { messageUnits } from "./build-units";
import { LIFE_MAIL } from "./life-mail";
import { readKeptConversations } from "./read-units";
import { applyRules, isOneTimeCodeOf } from "./unit-rules";
import { lifeChat, reactionQuoteOf } from "./units";

// The code rules on built units (`applyRules`), names, mail filtering, imports and device-days, apart from `units.test.ts`.

test("names: aliases resolve, parentheses are ignored, a shared name resolves to nobody", () => {
  const base = people[1];
  if (!base) {
    throw new Error("expected person fixture");
  }
  const other: Person = { ...base, aliases: [], id: "other", name: "Pops" };
  const { resolve } = foldsOf([...people, other], [], [], []);
  expect(resolve("Jean (Me)")).toBe("person:me");
  expect(resolve("Jean Senior")).toBe("person:dad");
  expect(resolve("Pops")).toBeNull();
});

test("the code rules drop login codes, newsletters and near-empty days, and keeps real messages", () => {
  const mail = (over: Partial<SourceEvent>, bulk: boolean) => ({
    ...msg({
      chat: "mail:7",
      chatName: "Weekly deals",
      id: "mail:x",
      sender: "news@shop.test",
      source: "mail",
      text: "Weekly deals\nBig sale on everything this week, up to 50% off.",
      ...over,
    }),
    bulk,
  });
  const built = applyRules([
    ...messageUnits(
      [
        msg({
          chat: "otp",
          id: "b:1",
          text: "Your verification code is 482913",
        }),
      ],
      () => null
    ),
    ...messageUnits([mail({}, true)], () => null),
    ...messageUnits(
      [
        mail(
          {
            chat: "mail:8",
            fromMe: true,
            id: "mail:y",
            text: "Re: Weekly deals\nPlease remove me.",
          },
          true
        ),
      ],
      () => null
    ),
    ...messageUnits(
      [
        mail(
          {
            chat: "mail:9",
            id: "mail:z",
            sender: "alerts@agents.example.test",
            text: "Bakery Ads report: approve 3 changes",
          },
          true
        ),
      ],
      () => null
    ),
    ...messageUnits(
      [msg({ chat: "short", id: "b:2", text: "ok" })],
      () => null
    ),
    ...messageUnits([msg({ chat: "real", id: "b:3" })], () => null),
    ...messageUnits([msg({ chat: lifeChat(), id: "b:4" })], () => null),
  ]);
  expect(built.map((b) => b.unit.drop ?? null)).toEqual([
    "one-time-code",
    "newsletter",
    null,
    null,
    "too-short",
    null,
    "life-output",
  ]);
});

test("mail reaches memory unless automated (a no-reply sender, a bulk header, a login code) with no transaction in it, whoever sent it; Life's own mail never; his agents' reports always", () => {
  const mail = (
    id: string,
    sender: string,
    title: string,
    text: string,
    over: Partial<SourceEvent> = {}
  ) =>
    msg({
      chat: id,
      chatName: title,
      id,
      sender,
      source: "mail",
      text: `${title}\n${text}`,
      ...over,
    });
  const built = applyRules(
    messageUnits(
      [
        mail(
          "m1",
          "no-reply@togo.test",
          "Code de vérification - TOGO",
          "Saisissez ce code pour vous identifier\n7 4 7 3 0 0\nCe code est personnel."
        ),
        mail(
          "m2",
          "no-reply@vendor.test",
          "Your receipt",
          "Thanks for your purchase, see your receipt in the app."
        ),
        mail(
          "m3",
          "no-reply@vendor.test",
          "Payment failed",
          "We could not charge your card; your service will be suspended."
        ),
        mail(
          "m4",
          LIFE_MAIL.from ?? "",
          "Bakery · 18 oct. — the shop slips again",
          "Two forward bookings are inactive."
        ),
        mail(
          "m6",
          LIFE_MAIL.from ?? "",
          "Life · 17 Oct · 108 new observations, 20 pages",
          "Facts: Jean must pay the cladding deposit."
        ),
        mail(
          "m5",
          "marie@example.test",
          "Dinner",
          "Are you free on Friday evening?"
        ),
        mail("m7", "paul@example.test", "Boat", "The boat is ready."),
        mail("m8", "sales@shop.test", "Your quote", "Here is the quote."),
        mail("m8", "jean@mine.test", "Re: Your quote", "Deal.", {
          fromMe: true,
        }),
        mail("m9", "stranger@example.test", "Hello", "Want to buy my boat?"),
        mail("m10", "booking@airline.test", "Your flight", "Seat 12A.", {
          transaction: true,
        }),
        mail("m11", "ci@forge.test", "Build passed", "All green.", {
          bulk: true,
          transaction: true,
        }),
      ],
      (s) => (s === "marie@example.test" ? "person:marie" : null)
    )
  );
  expect(built.map((b) => b.unit.drop ?? null)).toEqual([
    "one-time-code",
    "automated",
    "automated",
    null,
    "life-output",
    null,
    null,
    null,
    null,
    null,
    "newsletter",
  ]);
});

test("his pruned messages are read; only the conversations the import kept become memory", () => {
  const dir = mkdtempSync(join(tmpdir(), "assistants-"));
  writeFileSync(join(dir, "conversations.json"), JSON.stringify(claudeExport));
  const read = (since: Date) =>
    readAssistant("claude")(since, undefined, { dir });
  const events = read(new Date(0));
  // c2 was all code: pruned before anything judged it.
  expect(
    events.map((e) => [e.id, e.chat, e.chatName, e.fromMe, e.sender])
  ).toEqual([
    ["claude:c1/m1", "claude:c1", "Chat with Claude: Ada's move", true, "me"],
    ["claude:c1/m3", "claude:c1", "Chat with Claude: Ada's move", true, "me"],
  ]);
  expect(read(new Date("2026-03-02T09:16:00.000Z")).length).toBe(1);
  // One unit per conversation and local day, dropped until the import keeps it.
  const unit = () =>
    applyRules(
      messageUnits(events, () => null),
      readKeptConversations()
    )[0]?.unit;
  expect([unit()?.source, unit()?.key, unit()?.drop]).toEqual([
    "claude",
    "claude:c1",
    "not-kept",
  ]);
  appendJsonl(IMPORTED, Imported, [
    {
      at: "2026-10-21T00:00:00.000Z",
      conversation: "claude:c1",
      keep: true,
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "import-keep.v1",
        run: "r",
      },
      schemaVersion: 1,
      why: "His sister's move.",
    },
  ]);
  expect(unit()?.drop).toBeUndefined();
});

test("a device-day: its time by app and website (a minute or more), its stints of 5 minutes or more as lines", () => {
  const stint = (from: number, until: number, text: string) =>
    msg({
      at: new Date(
        Date.parse("2026-10-09T10:00:00.000Z") + from * MIN
      ).toISOString(),
      chat: "PHONE-1",
      chatName: "iPhone",
      fromMe: true,
      id: `screen:PHONE-1/${text}/${from}`,
      sender: "me",
      source: "screen",
      text,
      until: new Date(
        Date.parse("2026-10-09T10:00:00.000Z") + until * MIN
      ).toISOString(),
    });
  const [day, ...more] = messageUnits(
    [
      stint(0, 40, "com.example.chat"),
      stint(45, 47, "com.example.chat"),
      stint(50, 50.5, "com.example.maps"),
      stint(60, 75, "web: example.org"),
    ],
    () => null
  );
  expect(more).toEqual([]);
  const lines = (day?.text ?? "").split("\n");
  expect(lines[0]).toBe("iPhone: 42 min in apps, most com.example.chat 42 min");
  expect(lines[1]).toBe(
    "Time: com.example.chat 42 min, web: example.org 15 min"
  );
  expect(lines.slice(2).map((l) => l.slice(12))).toEqual([
    "com.example.chat",
    "web: example.org",
  ]);
  expect(day?.unit.end).toBe("2026-10-09T11:15:00.000Z");
});

test("local rules see the original mail subject while model text and titles hide codes", () => {
  const title = "Your verification code: 789234";
  const [code, report] = applyRules(
    messageUnits(
      [
        msg({
          source: "mail",
          chat: "otp-mail",
          chatName: title,
          text: `${title}\n${"Instructions ".repeat(24)}\n789234\nExpires soon`,
        }),
        msg({
          source: "mail",
          chat: "report",
          chatName: "Life · Door code: 7654",
          sender: LIFE_MAIL.from,
          text: "A private report",
        }),
      ],
      () => null
    )
  );
  expect(code?.unit.drop).toBe("one-time-code");
  expect(code?.unit.title).toBe("Verification code");
  expect(code && isOneTimeCodeOf({ text: "x".repeat(300) }, code.unit)).toBe(
    true
  );
  expect(code?.text).toContain("Expires soon");
  expect(code?.text).not.toContain("789234");
  expect(report?.unit.drop).toBe("life-output");
  expect(report?.unit.title).not.toContain("7654");
  expect(report?.text).not.toContain("7654");
});

test("quotes mask a credential before clipping its identifying suffix", () => {
  const quote = reactionQuoteOf(`${"a ".repeat(50)}ghp_1234567890abcdefghij`);
  expect(quote).toContain("a a a");
  expect(quote).not.toContain("ghp_");
});
