import { describe, expect, test as it } from "bun:test";

import { htmlTextOf } from "./html-text";

describe("html-text", () => {
  it("regression case html-text-invalid-numeric-entity: bad numeric entities stay literal", () => {
    expect(htmlTextOf("&#abc;")).toBe("&#abc;");
    expect(htmlTextOf("&#99999999;")).toBe("&#99999999;");
    expect(htmlTextOf("&#65;")).toBe("A");
  });
});
