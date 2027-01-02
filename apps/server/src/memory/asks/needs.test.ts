import { describe, expect, it } from "bun:test";

import { z } from "zod";

import {
  isPaymentCard,
  MAX_CHECKOUT_URL_CHARS,
  needsShownOf,
  parseAmount,
  RequestNeed,
} from "./needs";

describe("owner request needs", (): void => {
  it("a place need takes only https links, and its line names it with its address", (): void => {
    const place = { kind: "place", name: "Paint shop" };
    expect(
      RequestNeed.safeParse({ ...place, boltUrl: "http://x.test" }).success
    ).toBe(false);
    expect(
      needsShownOf([
        RequestNeed.parse({
          ...place,
          address: "1 Main Rd",
          boltUrl: "https://ride.example.com/r",
        }),
      ])[0]?.line
    ).toBe("Paint shop, 1 Main Rd");
  });

  it("a call need takes a full international number only, grouped for reading in its line", (): void => {
    const call = (number: string) =>
      RequestNeed.safeParse({
        kind: "call",
        name: "Kit Rowan",
        number,
        source: "Kit's mail of 20 Nov",
      });
    for (const refused of [
      "0199001234",
      "33199001234",
      "+0199001234",
      "112",
      "+112",
      "15",
      "3639",
      "*21#",
      "+33199001234#",
      "+33*199001234",
      "+33199001234,12",
      "+33199001234;ext=2",
      "+33 1 99 00 12 34",
      "+33199001234\n",
      "+1800FLOWERS",
      "tel:+33199001234",
      "+1234567890123456",
    ]) {
      expect(call(refused).success, refused).toBe(false);
    }
    const lineOf = (number: string) =>
      needsShownOf([RequestNeed.parse(call(number).data)])[0]?.line;
    expect(lineOf("+33199001234")).toBe("Call Kit Rowan, +33 1 99 00 12 34");
    expect(lineOf("+12025550123")).toBe("Call Kit Rowan, +1 202 555 0123");
    expect(lineOf("+35315550123")).toBe("Call Kit Rowan, +353 155 501 23");
    // The least and the most digits the pattern takes: every digit is still shown.
    for (const number of ["+3312345", "+1234567", "+331234567890123"]) {
      expect(lineOf(number)?.split(", ")[1]?.replaceAll(" ", "")).toBe(number);
    }
  });

  it("an app need takes an https link only, and its line names the app", (): void => {
    expect(
      RequestNeed.safeParse({ kind: "app", name: "Grab", url: "grab://x" })
        .success
    ).toBe(false);
    expect(
      needsShownOf([
        RequestNeed.parse({
          kind: "app",
          name: "Grab",
          url: "https://g.example.com/a",
        }),
      ])[0]?.line
    ).toBe("In Grab");
  });

  it("an event's line names the calendar it goes to, and no other need does", (): void => {
    const needs = [
      RequestNeed.parse({
        end: "2036-12-01T12:00:00+07:00",
        kind: "event",
        reminders: [60],
        start: "2036-12-01T08:00:00+07:00",
        title: "Dive course",
      }),
      RequestNeed.parse({ kind: "place", name: "Paint shop" }),
    ];
    const linesOf = (
      target?: { account: string; calendar: string } | null
    ): string[] =>
      needsShownOf(needs, undefined, undefined, "Office Mac", target).map(
        (n) => n.line
      );
    const plain = "Dive course · Busy 1 Dec 2036, 08:00 to 12:00 UTC+07:00";
    const account = "ana@example.com";
    expect(linesOf()).toEqual([plain, "Paint shop"]);
    expect(linesOf({ account, calendar: "primary" })).toEqual([
      `${plain} · Calendar: ana@example.com`,
      "Paint shop",
    ]);
    expect(linesOf({ account, calendar: "Family" })).toEqual([
      `${plain} · Calendar: Family (ana@example.com)`,
      "Paint shop",
    ]);
    expect(linesOf(null)).toEqual([
      `${plain} · No calendar chosen`,
      "Paint shop",
    ]);
  });

  it("an amount is read only when one is written with its currency", (): void => {
    const read = (t: string): number | undefined => parseAmount(t)?.value;
    expect(read("Pay the glazier €132")).toBe(132);
    expect(read("1 250,50 € due")).toBe(1250.5);
    expect(read("1.250 THB")).toBe(1250);
    expect(read("12.5 EUR")).toBe(12.5);
    expect(parseAmount("$5")).toMatchObject({ currency: "USD", value: 5 });
    expect(read("invoice 12, 88 EUR, paid 88 EUR")).toBe(88);
    expect(read("40 EUR or 50 EUR")).toBeUndefined();
    expect(read("100 PDF pages")).toBeUndefined();
  });

  it("a browser need accepts a strict https checkoutUrl only on mode page, never on captcha", (): void => {
    const base = {
      browser: "web_0123456789abcdef",
      kind: "browser" as const,
      site: "www.allbirds.com",
    };
    const checkoutUrl = "https://www.allbirds.com/cart/43455728681040:1";

    const pageWithUrl = RequestNeed.safeParse({
      ...base,
      checkoutUrl,
      mode: "page",
    });
    expect(pageWithUrl.success).toBe(true);
    expect(needsShownOf([RequestNeed.parse(pageWithUrl.data)])[0]).toEqual({
      ...base,
      checkoutUrl,
      line: "Page on www.allbirds.com",
      mode: "page",
    });

    // `mode: "page"` without `checkoutUrl` remains valid (fallback-only).
    expect(RequestNeed.safeParse({ ...base, mode: "page" }).success).toBe(true);
    // `mode: "captcha"` without `checkoutUrl` remains valid.
    expect(RequestNeed.safeParse({ ...base, mode: "captcha" }).success).toBe(
      true
    );
    // `checkoutUrl` is strictly refused on `mode: "captcha"`.
    expect(
      RequestNeed.safeParse({ ...base, checkoutUrl, mode: "captcha" }).success
    ).toBe(false);

    // `inAppCheckout: true` is allowed ONLY on `mode: "page"` when `checkoutUrl` is omitted.
    const inApp = RequestNeed.safeParse({
      ...base,
      inAppCheckout: true,
      mode: "page",
    });
    expect(inApp.success).toBe(true);
    expect(needsShownOf([RequestNeed.parse(inApp.data)])[0]).toEqual({
      ...base,
      inAppCheckout: true,
      line: "Page on www.allbirds.com",
      mode: "page",
    });
    expect(
      RequestNeed.safeParse({
        ...base,
        inAppCheckout: true,
        mode: "captcha",
      }).success
    ).toBe(false);
    expect(
      RequestNeed.safeParse({
        ...base,
        checkoutUrl,
        inAppCheckout: true,
        mode: "page",
      }).success
    ).toBe(false);
    expect(
      RequestNeed.safeParse({
        ...base,
        inAppCheckout: false,
        mode: "page",
      }).success
    ).toBe(false);

    // Unsafe `checkoutUrl` values are refused on `mode: "page"`.
    for (const bad of [
      "http://www.allbirds.com/cart/1:1",
      ["javascript", "alert(1)"].join(":"),
      "data:text/html,hi",
      "file:///etc/passwd",
      "https://user:pass@www.allbirds.com/cart/1:1",
      "https://127.0.0.1/cart/1:1",
      "https://192.168.1.5/cart/1:1",
      "https://169.254.169.254/latest",
      "https://shop.local/cart/1:1",
      `https://shop.example.com/${"a".repeat(MAX_CHECKOUT_URL_CHARS)}`,
    ]) {
      expect(
        RequestNeed.safeParse({ ...base, checkoutUrl: bad, mode: "page" })
          .success,
        bad
      ).toBe(false);
    }

    // JSON schema export used by MCP tools continues to succeed with the refined BrowserNeed.
    expect(
      z.toJSONSchema(RequestNeed, { io: "input", unrepresentable: "any" })
    ).toBeTruthy();
  });

  it("isPaymentCard recognizes payment doneSeenBy and amount, account, or qr needs", (): void => {
    expect(isPaymentCard({ doneSeenBy: "payment" })).toBe(true);
    expect(
      isPaymentCard({
        needs: [{ currency: "THB", kind: "amount", value: 100 }],
      })
    ).toBe(true);
    expect(
      isPaymentCard({ needs: [{ kind: "account", number: "1234567890" }] })
    ).toBe(true);
    expect(
      isPaymentCard({ needs: [{ kind: "qr", source: "Invoice QR" }] })
    ).toBe(true);
    expect(
      isPaymentCard({
        doneSeenBy: "tap",
        needs: [{ kind: "place", name: "Office" }],
      })
    ).toBe(false);
  });
});
