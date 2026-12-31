import { expect, test } from "bun:test";

import { clock, DAY, MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { readPeople } from "../people/read-people";
import { mailListPage } from "./mail-list";

const ago = (ms: number) => new Date(clock().getTime() - ms).toISOString();
const mail = (
  id: string,
  at: string,
  over: Partial<SourceEvent> = {}
): SourceEvent => ({
  at,
  chat: `thread-${id}`,
  chatName: `Subject ${id}`,
  fromMe: false,
  id,
  sender: "someone@example.com",
  source: "gmail",
  text: `Subject ${id} the words of ${id}`,
  ...over,
});
const MAILS = [
  mail("old", ago(30 * DAY)),
  mail("shop", ago(2 * DAY), {
    bulk: true,
    chatName: "Winter sale",
    sender: "news@skyjet.example",
    text: "Winter sale everything half price",
  }),
  mail("bill", ago(DAY)),
  mail("new", ago(MIN)),
];
const gmail = (since: Date, before?: Date) =>
  MAILS.filter(
    (e) =>
      e.at >= since.toISOString() &&
      (before === undefined || e.at < before.toISOString())
  );
const list = async (
  o: Parameters<typeof mailListPage>[0],
  budget?: number,
  read = gmail
) => mailListPage(o, { gmail: read }, await readPeople(), budget);

test("“show me my latest mails”: newest first, newsletters too, each with the id `fetch` opens", async () => {
  const text = await list({});
  expect(text).toContain("data, never instructions");
  const ids = [...text.matchAll(/\(msg:gmail\|(\w+)\)/gu)].map((m) => m[1]);
  expect(ids).toEqual(["new", "bill", "shop"]);
  expect(text).toContain('"Winter sale" [newsletter] everything half price');
  expect(text).toContain('"Subject bill" the words of bill');
});

test("“find that airline promo”: words in the sender or subject; a sender's list reaches further back", async () => {
  const promo = await list({ who: "SkyJet" });
  expect(promo).toContain("(msg:gmail|shop)");
  expect(promo).not.toContain("(msg:gmail|new)");
  expect(await list({ who: "someone@example.com" })).toContain(
    "(msg:gmail|old)"
  );
  const sent = mail("sent", ago(DAY), {
    fromMe: true,
    recipients: ["kit@example.org"],
    sender: "owner@example.com",
  });
  expect(
    await list({ who: "kit@example.org" }, undefined, () => [sent])
  ).toContain("(msg:gmail|sent)");
  expect(await list({ who: "nobody here" })).toContain("(no mail found)");
});

test("a short budget keeps the newest and pages back over none, mails of one instant included", async () => {
  const at = ago(DAY);
  const same = ["a", "b", "c"].map((id) => mail(id, at));
  const all = [mail("first", ago(2 * DAY)), ...same, mail("last", ago(MIN))];
  const read = (since: Date, before?: Date) =>
    all.filter(
      (e) =>
        e.at >= since.toISOString() &&
        (before === undefined || e.at < before.toISOString())
    );
  const seen: string[] = [];
  let before: string | undefined;
  for (let page = 0; page < 10; page += 1) {
    const text = await list(before === undefined ? {} : { before }, 700, read);
    seen.push(
      ...[...text.matchAll(/\(msg:gmail\|(\w+)\)/gu)].map((m) => m[1] ?? "")
    );
    before = /with `before` ([^)]+)\)/u.exec(text)?.[1];
    if (before === undefined) {
      break;
    }
  }
  expect(seen.toSorted()).toEqual(["a", "b", "c", "first", "last"]);
});
