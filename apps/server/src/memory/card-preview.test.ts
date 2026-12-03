import { beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import type { CardPreview } from "./card-preview";
import { DECISIONS } from "./decision-lines";
import { decisionsNow, requestDecision } from "./decisions";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its reader
import * as draftSend from "./draft-send";
import { readHisMailTo } from "./draft-send";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const card = {
  context: "Kit's quote came in at 400 euros.",
  deadline: new Date(NOW.getTime() + 2 * 86_400_000).toISOString(),
  draft: { channel: "whatsapp", text: "Can you come Friday?", to: "Kit" },
  onSilence: "wait",
  options: [
    { id: "send", label: "Send it", outgoing: true },
    { id: "wait", label: "Wait" },
  ],
  question: "Ask Kit to come Friday?",
  title: "Fix the boiler",
};
/** Life's reading of the draft's chat, made up: Kit's one WhatsApp chat, its last message `text`. */
const chatWith = (text: string) => () =>
  Promise.resolve({
    ...card.draft,
    chat: "155@s.whatsapp.net",
    recent: [
      {
        at: NOW.toISOString(),
        sender: {
          kind: "person" as const,
          name: "Kit Moreau",
          ref: "person:kit",
        },
        text,
      },
    ],
    to: "Kit Moreau",
  });
/** The preview the card comes back as, given the digest the asker saw; none once it is asked. */
const previewOf = (text: string, seen: string | null) =>
  requestDecision("planner", card, NOW, chatWith(text), { seen }).then(
    () => undefined,
    (e: CardPreview) => e
  );

beforeEach(() => rmSync(DECISIONS, { force: true }));

// His load (22 Nov 2026): a card the door previews shows its draft with the chat's last messages, and a new message
// in that chat previews it again, nothing asked meanwhile.
test("a previewed draft card shows its chat and draft; a new message in the chat previews it again", async () => {
  const first = await previewOf("Friday works?", null);
  expect(first?.preview).toContain("Draft to Kit Moreau on whatsapp:");
  expect(first?.preview).toContain(
    "Kit Moreau, 2026-11-18T09:00: Friday works?"
  );
  expect(first?.preview).toContain("> Can you come Friday?");
  const again = await previewOf("Or Monday?", first?.digest ?? "");
  expect(again?.digest).not.toBe(first?.digest);
  expect(decisionsNow(NOW)).toHaveLength(0);
  expect(await previewOf("Or Monday?", again?.digest ?? "")).toBeUndefined();
  expect(decisionsNow(NOW)).toHaveLength(1);
});

// Regression (3 Dec 2026): a draft to the accountant was asked a day after he had mailed them himself from another
// inbox. His own mail to a draft's recipients, from every inbox Life reads, comes before the card on its preview.
test("a mail draft's preview lists his own mail to its recipients first, and changes the digest", async () => {
  const mail = {
    at: "2026-11-17T16:00:00.000Z",
    id: "mail:m1@example.test",
    source: "mail",
    subject: "Sales figures",
  };
  const read = spyOn(draftSend, "readHisMailTo").mockReturnValue([mail]);
  try {
    const shown = await previewOf("Friday works?", null);
    expect(shown?.preview.split("\n")[0]).toContain(
      "He already wrote to them himself"
    );
    expect(shown?.preview).toContain(
      '2026-11-17T16:00: "Sales figures" (msg:mail|mail:m1@example.test)'
    );
    read.mockReturnValue([]);
    const without = await previewOf("Friday works?", null);
    expect(without?.digest).not.toBe(shown?.digest);
  } finally {
    read.mockRestore();
  }
});

test("his own mail to a draft: mail drafts only, from every mail source, one mail read by two sources once, newest first, three at most; a source that fails says nothing", () => {
  const sent = (at: string, id: string) => ({ at, id, subject: id });
  const sources = [
    {
      kind: "mail",
      name: "mail",
      readSentTo: (to: readonly string[]) =>
        to.includes("ana@example.test")
          ? [
              sent("2026-11-10T09:00:00.000Z", "mail:a@x.test"),
              sent("2026-11-12T09:00:00.000Z", "mail:b@x.test"),
            ]
          : [],
    },
    {
      kind: "mail",
      name: "gmail",
      readSentTo: () => [
        sent("2026-11-11T09:00:00.000Z", "gmail:t1/c@x.test"),
        sent("2026-11-13T09:00:00.000Z", "gmail:t2/d@x.test"),
        sent("2026-11-12T09:00:00.000Z", "gmail:t3/b@x.test"),
      ],
    },
    {
      kind: "mail",
      name: "broken",
      readSentTo: () => {
        throw new Error("test: no access");
      },
    },
    { kind: "chat", name: "whatsapp" },
  ] as never;
  const ids = (d: object) =>
    readHisMailTo([d as never], NOW, sources).map((m) => m.id);
  expect(
    ids({ cc: "bo@example.test", channel: "mail", to: "ana@example.test" })
  ).toEqual(["gmail:t2/d@x.test", "gmail:t3/b@x.test", "gmail:t1/c@x.test"]);
  expect(ids({ channel: "whatsapp", to: "Ana" })).toEqual([]);
  expect(ids({ channel: "mail", to: "Ana" })).toEqual([]);
});
