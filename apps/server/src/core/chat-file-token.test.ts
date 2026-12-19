import { expect, test } from "bun:test";

import { chatFileTokenOf, parseChatFileToken } from "./chat-file-token";

const key = "ab".repeat(32);
test("chat-file-stable-token: every named byte determines its domain-separated IV", () => {
  const named = { c: "room", i: "message", p: { file: 0 }, s: "line" };
  const token = chatFileTokenOf(named, key);
  expect(
    chatFileTokenOf({ c: "room", i: "message", p: { file: 0 }, s: "line" }, key)
  ).toBe(token);
  expect(parseChatFileToken(token, key)).toEqual(named);
  const iv = (value: string) =>
    Buffer.from(value.slice(3), "base64url").subarray(0, 12).toString("hex");
  for (const different of [
    { ...named, c: "other" },
    { ...named, i: "other" },
    { ...named, p: { file: 1 } },
    { ...named, s: "other" },
  ]) {
    expect(iv(chatFileTokenOf(different, key))).not.toBe(iv(token));
  }
  expect(parseChatFileToken(`${token.slice(0, -5)}AAAAA`, key)).toBeUndefined();
});
