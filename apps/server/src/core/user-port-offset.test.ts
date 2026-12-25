import { describe, expect, test } from "bun:test";

import { userPortOffset } from "./platform";

describe("userPortOffset", () => {
  test("returns 0 for primary macOS user (UID 501), system UIDs, and non-macOS hosts", () => {
    expect(userPortOffset(501, true)).toBe(0);
    expect(userPortOffset(0, true)).toBe(0);
    expect(userPortOffset(undefined, true)).toBe(0);
    expect(userPortOffset(502, false)).toBe(0);
  });

  test("assigns non-overlapping +100 port blocks per additional macOS user (UID 502+)", () => {
    expect(userPortOffset(502, true)).toBe(100);
    expect(userPortOffset(503, true)).toBe(200);
    // Clamped so highest port (47615 + 5000 = 52615) stays well below 65531.
    expect(userPortOffset(999, true)).toBe(5000);
    expect(47_615 + userPortOffset(999, true)).toBeLessThan(65_531);
  });
});
