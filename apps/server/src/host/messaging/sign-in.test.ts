import { expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { SECRETS } from "../../core/secret";
import { authUrlOf, challengeOf, codeOf, signInOpenRouter } from "./sign-in";

test("the challenge is the verifier's SHA-256, base64url without padding", (): void => {
  // RFC 7636's own example.
  expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});

test("the page carries the callback with its state, the challenge, the limit and the key's label", (): void => {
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

test("a callback's code is taken only when its state matches; a wrong state is refused", (): void => {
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

test("a sign-in's wrong state writes no key; its own state's code earns one, kept as a sign-in key", async (): Promise<void> => {
  // The loopback answer is fetched for real; only the exchange to OpenRouter is answered here.
  const realFetch = globalThis.fetch;
  const asked: unknown[] = [];
  const exchange = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (_url: string | URL | Request, init?: RequestInit) => {
        asked.push(JSON.parse(String(init?.body)));
        return Promise.resolve(Response.json({ key: "sk-or-made-up" }));
      },
      // `fetch` also carries `preconnect`; this mock never opens a connection.
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  const printed: string[] = [];
  const said = spyOn(console, "log").mockImplementation((line: string) => {
    printed.push(line);
  });
  try {
    // Its page is printed before it waits, so it is there as the call returns.
    const signIn = signInOpenRouter((url) => console.log(`open: ${url}`));
    const opened = printed[0] ?? "";
    expect(opened.startsWith("open: ")).toBe(true);
    const page = new URL(opened.slice("open: ".length));
    const callback = new URL(page.searchParams.get("callback_url") ?? "");
    const { port } = callback;
    const state = callback.searchParams.get("state");
    // A state that isn't this sign-in's: the page answers, the code is never taken.
    const page1 = await realFetch(
      `http://127.0.0.1:${port}/life?state=not-ours&code=stray`
    );
    expect(page1.status).toBe(200);
    expect(asked).toStrictEqual([]);
    // Its own state, with a code: the exchange mints a key, kept under the name its engine gives.
    const page2 = await realFetch(
      `http://127.0.0.1:${port}/life?state=${state}&code=the-code`
    );
    expect(page2.status).toBe(200);
    expect(await page2.text()).toBe("Back to Life: you can close this tab.");
    expect(await signIn).toStrictEqual({ ok: true });
    expect(asked).toStrictEqual([
      {
        code: "the-code",
        code_challenge_method: "S256",
        code_verifier: expect.any(String),
      },
    ]);
    expect(
      JSON.parse(readFileSync(SECRETS.signInKeys, "utf8")) as unknown
    ).toStrictEqual({ OPENROUTER_API_KEY: "sk-or-made-up" });
  } finally {
    exchange.mockRestore();
    said.mockRestore();
    rmSync(SECRETS.signInKeys, { force: true });
  }
});
