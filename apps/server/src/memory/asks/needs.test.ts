import { describe, expect, it } from "bun:test";

import { needsShownOf, parseAmount, RequestNeed } from "./needs";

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
});
