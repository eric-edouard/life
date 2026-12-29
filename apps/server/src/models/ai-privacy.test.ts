import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readModelPrivacy, recordModelAttempt } from "./ai-privacy";
import { askRoutes } from "./providers/api-routes";
import * as catalog from "./providers/openrouter-catalog";

test("direct attempts keep categories only, refuse redirects and omit provider echoes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-attempt-"));
  const file = join(dir, "synthetic.png");
  const marker = "synthetic-private-canary";
  const old = process.env.OPENROUTER_API_KEY;
  const routes = spyOn(catalog, "readOpenRouterRoute").mockImplementation(
    (_model, _speed, o) => {
      const hosts = [o?.pin ?? "deepinfra/fp8"];
      return Promise.resolve({
        hosts,
        isCurrent: () => true,
        provider: catalog.providerOfHosts(hosts),
        until: Infinity,
      });
    }
  );
  const sent: RequestInit[] = [];
  let respond = () =>
    new Response(marker, {
      status: 307,
      headers: { location: "https://example.invalid/" },
    });
  const intercepted = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        sent.push(init ?? {});
        return await Promise.resolve().then(respond);
      },
      fetch
    )
  );
  try {
    await Bun.write(file, marker);
    process.env.OPENROUTER_API_KEY = marker;
    const ask = () =>
      askRoutes({
        llm: { engine: "openrouter", model: "example/model@first,second" },
        input: { context: marker },
        system: marker,
        images: [file],
      });
    const answer = await ask();
    expect(answer.failure).toBe("http_307");
    expect(answer.refusal).not.toContain(marker);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.redirect).toBe("manual");
    expect(sent[0]?.body).toContain(marker);
    expect(sent[0]?.body).toContain(Buffer.from(marker).toString("base64"));
    expect(readModelPrivacy().events[0]).toMatchObject({
      categories: ["text", "image"],
      recipient: "openrouter",
      outcome: "attempted",
    });
    for (const [failure, reply] of [
      [
        "network",
        () => {
          throw new Error(marker);
        },
      ],
      ["SyntaxError", () => new Response(`data: ${marker}\n\n`)],
      ["ZodError", () => new Response(`data: {"choices":"${marker}"}\n\n`)],
      [
        "wrong_host",
        () =>
          new Response(
            `data: {"provider":"${marker}","choices":[{"finish_reason":"stop"}]}\n\n`
          ),
      ],
      [
        "stopped",
        () =>
          new Response(
            `data: {"provider":"first","choices":[{"finish_reason":"${marker}"}]}\n\n`
          ),
      ],
    ] as const) {
      respond = reply;
      sent.length = 0;
      const result = await ask();
      expect(result.failure).toBe(failure);
      expect(result.refusal).not.toContain(marker);
      expect(JSON.stringify(result.fields)).not.toContain(marker);
      expect(sent).toHaveLength(failure === "network" ? 2 : 1);
    }
    expect(JSON.stringify(readModelPrivacy())).not.toContain(marker);
  } finally {
    routes.mockRestore();
    intercepted.mockRestore();
    if (old === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test("only the newest fifty attempts survive and reads are isolated", () => {
  for (let i = 0; i < 50; i++)
    recordModelAttempt("openrouter", false, "blocked");
  recordModelAttempt("openrouter", true, "attempted");
  const snapshot = readModelPrivacy();
  expect(snapshot.events).toHaveLength(50);
  expect(snapshot.events[0]).toMatchObject({
    recipient: "openrouter",
    outcome: "attempted",
    categories: ["text", "image"],
  });
  expect(snapshot.since).toBe(snapshot.events.at(-1)?.at ?? null);
  snapshot.events.length = 0;
  expect(readModelPrivacy().events).toHaveLength(50);
});
