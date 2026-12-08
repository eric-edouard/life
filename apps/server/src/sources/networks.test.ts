import { expect, test } from "bun:test";
import { NETWORKS, telegramCallOf } from "./networks";

test("every network says how it signs in on the Mac: its bridge's login flow", () => {
  for (const n of NETWORKS) {
    expect(n.loginFlow.trim()).not.toBe("");
  }
  expect(new Set(NETWORKS.map((n) => n.name)).size).toBe(NETWORKS.length);
});

test("telegramCallOf reads the pinned Telegram bridge's call notices, made up", () => {
  expect(telegramCallOf("Call missed")).toEqual({ seconds: 0, video: false });
  expect(telegramCallOf("Video call rejected")).toEqual({
    seconds: 0,
    video: true,
  });
  expect(telegramCallOf("Call ended (1 minute and 5 seconds)")).toEqual({
    seconds: 65,
    video: false,
  });
  expect(
    telegramCallOf("Video call disconnected (1 hour, 2 minutes and 3 seconds)")
  ).toEqual({ seconds: 3723, video: true });
  expect(telegramCallOf("Call ended")).toEqual({ seconds: 0, video: false });
  expect(telegramCallOf("Call me later")).toBeUndefined();
  expect(telegramCallOf("Started a video chat")).toBeUndefined();
});
