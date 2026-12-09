import { expect, test } from "bun:test";
import { clock, DAY } from "../core/clock";
import { proto, whatsappFixture } from "../test-data/store-fixtures";
import { readWhatsappReactions } from "./whatsapp-reactions";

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
