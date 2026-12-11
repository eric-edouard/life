import { describe, expect, it } from "bun:test";
import { mailWordsOf } from "./mail-mime";

const CSS_REPEATS = 500;

describe("gmail html stripping (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("strips html comments, style blocks and markup from html-only mail bodies", () => {
    const css = ".big { color: red; } ".repeat(CSS_REPEATS);
    const raw = [
      "Flight confirmation",
      `<!DOCTYPE html><html><head><style>${css}</style><!--[if mso]>hidden<![endif]--></head>`,
      "<body><!-- note --><p>Booking&nbsp;code: <b>AB12CD</b></p><div>Departs 23:30</div></body></html>",
    ].join("\n");

    expect(mailWordsOf(raw)).toStrictEqual(
      "Flight confirmation\nBooking code: AB12CD\nDeparts 23:30"
    );
  });

  it("keeps plain-text mail with angle brackets untouched", () => {
    const raw = "Quick note\nHi <ana@example.com>, 2 < 3.";

    expect(mailWordsOf(raw)).toStrictEqual(raw);
  });
});
