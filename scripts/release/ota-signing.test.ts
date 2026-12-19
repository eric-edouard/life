import { describe, expect, test as it } from "bun:test";

import { normalizeHexSerial } from "./ota-signing";

describe("ota-signing", (): void => {
  it("normalizeHexSerial strips leading zeroes and punctuation", (): void => {
    expect(normalizeHexSerial("00:08:ec:f3")).toBe("8ECF3");
    expect(normalizeHexSerial("08ECF3")).toBe("8ECF3");
  });
});
