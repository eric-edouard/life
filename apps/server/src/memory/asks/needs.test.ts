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
