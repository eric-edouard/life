import { expect, spyOn, test } from "bun:test";

import { embedderAt } from "../core/embedder";
import { readCredits, readOpenRouterKeyUsage } from "./providers/api-engines";
import { askLocalPhoto } from "./providers/local-photo";
import { fetchMockCompletion } from "./providers/mock-completion";
import { readOpenRouterCatalog } from "./providers/openrouter-catalog";

const requests = (url: string) => [
  embedderAt(url).embed(["synthetic"], "query"),
  askLocalPhoto({
    kind: "local-photo",
    input: new Uint8Array([1]),
    prompt: "synthetic",
    url,
  }),
  fetchMockCompletion(
    url,
    { prompt: "synthetic" },
    new AbortController().signal
  ),
];

test("local inference cannot replay private bodies to a redirected listener", async () => {
  let leaked = 0;
  let received = 0;
  const sink = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      leaked++;
      return new Response();
    },
  });
  const source = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      received++;
      return Response.redirect(sink.url, received % 2 ? 307 : 308);
    },
  });
  const sent = spyOn(globalThis, "fetch");
  try {
    const results = await Promise.allSettled(requests(source.url.origin));
    expect(results.map((x) => x.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(received).toBe(3);
    expect(leaked).toBe(0);
    for (const [, init] of sent.mock.calls)
      expect(init).toMatchObject({ proxy: false, redirect: "error" });
    sent.mockClear();
    sent.mockResolvedValue(new Response(null, { status: 403 }));
    for (const url of [
      "https://example.invalid",
      "http://localhost@example.invalid",
      "http://user:pass@127.0.0.1",
    ]) {
      expect(
        (await Promise.allSettled(requests(url))).every(
          (x) => x.status === "rejected"
        )
      ).toBe(true);
    }
    expect(sent).not.toHaveBeenCalled();
  } finally {
    sent.mockRestore();
    await source.stop(true);
    await sink.stop(true);
  }
});

test("OpenRouter probes refuse redirects and distinguish credit access from sign-in", async () => {
  const sent = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 401 })
  );
  try {
    expect(await readCredits("synthetic")).toEqual({
      credits: null,
      isKeyRefused: true,
    });
    sent.mockResolvedValue(new Response(null, { status: 403 }));
    expect(await readCredits("synthetic")).toEqual({ credits: null });
    sent.mockResolvedValue(new Response(null, { status: 307 }));
    expect(await readCredits("synthetic")).toEqual({
      credits: null,
      isUnread: true,
    });
    expect(await readOpenRouterKeyUsage("synthetic")).toBeUndefined();
    expect(await readOpenRouterCatalog(fetch, true)).toBeUndefined();
    sent.mockResolvedValue(
      Response.json({ data: { total_credits: 5, total_usage: 2 } })
    );
    expect(await readCredits("synthetic")).toEqual({ credits: 3 });
    for (const [, init] of sent.mock.calls)
      expect(init?.redirect).toBe("error");
  } finally {
    sent.mockRestore();
  }
});
