import { expect, test } from "bun:test";
import { authUrlOf, challengeOf, codeOf } from "./sign-in";

test("the challenge is the verifier's SHA-256, base64url without padding", () => {
  // RFC 7636's own example.
  expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});

test("the page carries the callback with its state, the challenge, the limit and the key's label", () => {
  const url = new URL(
    authUrlOf({ challenge: "a-b_c", port: 51_234, state: "s-t_u" })
  );
  expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
  expect(url.searchParams.get("callback_url")).toBe(
    "http://localhost:51234/life?state=s-t_u"
  );
  expect(url.searchParams.get("code_challenge")).toBe("a-b_c");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("limit")).toBe("20");
  expect(url.searchParams.get("key_label")).toBe("Life");
});

test("a callback's code is taken only when its state matches; a wrong state is refused", () => {
  const right = new URL("http://localhost:1234/life?state=abc&code=the-code");
  expect(codeOf(right, "abc")).toBe("the-code");
  expect(codeOf(right, "wrong")).toBeUndefined();
  expect(
    codeOf(new URL("http://localhost:1234/other?state=abc&code=x"), "abc")
  ).toBeUndefined();
  expect(
    codeOf(new URL("http://localhost:1234/life?state=abc"), "abc")
  ).toBeUndefined();
});
