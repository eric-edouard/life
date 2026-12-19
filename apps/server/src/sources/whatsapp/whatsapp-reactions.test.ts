import { expect, test } from "bun:test";

import { clock, DAY } from "../../core/clock";
import { proto, whatsappFixture } from "../../test-data/store-fixtures";
import {
  readWhatsappReactions,
  whatsappReactionsSqlOf,
} from "./whatsapp-reactions";

const SCAN_RECEIPTS = /\bSCAN i\b/;
const SEARCH_RECEIPTS = /SEARCH i .*receipt_message/;

// Regression: whatsapp-reaction-window. An excluded receipt must not even evaluate its payload expression.
test("whatsapp-reaction-window: only target rows in the requested window have their receipts read", () => {
  const f = whatsappFixture();
  const now = clock().getTime();
  f.add(1, "RECENT", 0, "Lunch", 60);
  f.add(2, "OLD", 0, "Old lunch", (100 * DAY) / 1000);
  f.add(3, "FUTURE", 0, "Later lunch", -DAY / 1000);
  f.wa.run("create table receipt_inputs (ZMESSAGE integer, payload blob)");
  f.wa.run("insert into receipt_inputs values (1, ?), (2, null), (3, null)", [
    proto([
      7,
      proto([1, proto([1, "REACTION"], [2, "777@lid"], [3, "👍"], [4, now])]),
    ]),
  ]);
  // Selecting either excluded payload throws in SQLite, before protobuf decoding can start.
  f.wa.run(
    "create view ZWAMESSAGEINFO as select ZMESSAGE, case when ZMESSAGE = 1 then payload else json_extract('invalid json', '$') end as ZRECEIPTINFO from receipt_inputs"
  );
  const rows = readWhatsappReactions(f.source, {
    before: new Date(now + 1),
    since: new Date(now - DAY),
  });
  expect(rows.map((r) => r.onId)).toEqual(["RECENT"]);
  expect(rows[0]?.reactions.map((r) => r.key)).toEqual(["👍"]);
  expect(() =>
    readWhatsappReactions(f.source, {
      wanted: [{ chat: "120@g.us", id: "OLD" }],
    })
  ).toThrow("malformed JSON");
});

test("whatsapp-reaction-page-index: a wanted-message read never scans the receipt table", () => {
  const f = whatsappFixture();
  f.wa.run("create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)");
  f.wa.run("create index message_stanza on ZWAMESSAGE (ZSTANZAID)");
  f.wa.run("create index receipt_message on ZWAMESSAGEINFO (ZMESSAGE)");
  const plan = f.wa
    .query<{ detail: string }, [string]>(
      `explain query plan ${whatsappReactionsSqlOf(true)}`
    )
    .all(JSON.stringify([{ chat: "120@g.us", id: "RECENT" }]))
    .map((r) => r.detail);
  expect(plan.some((line) => SCAN_RECEIPTS.test(line))).toBe(false);
  expect(plan.some((line) => SEARCH_RECEIPTS.test(line))).toBe(true);
});
