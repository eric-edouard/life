import { describe, expect, test } from "bun:test";

import { Push } from "@life/push-relay/push";

import {
  HOST_MOVE_STARTED_PUSH,
  notifyPhoneHostMoving,
} from "./move-phone-notify";

describe("notifyPhoneHostMoving", () => {
  test("sends an opaque zero-PII hostMove.started push payload", async () => {
    const seen: Push[] = [];
    const sent = await notifyPhoneHostMoving((payload) => {
      seen.push(payload);
      return Promise.resolve(true);
    });

    expect(sent).toBe(true);
    expect(seen).toEqual([{ kind: "hostMove.started" }]);
    expect(Object.keys(seen[0] ?? {})).toEqual(["kind"]);
    expect(Push.parse(HOST_MOVE_STARTED_PUSH)).toEqual({
      kind: "hostMove.started",
    });
  });

  test("returns false without throwing when push delivery fails or throws", async () => {
    expect(await notifyPhoneHostMoving(() => Promise.resolve(false))).toBe(
      false
    );
    expect(
      await notifyPhoneHostMoving(() =>
        Promise.reject(new Error("relay unreachable"))
      )
    ).toBe(false);
  });
});
