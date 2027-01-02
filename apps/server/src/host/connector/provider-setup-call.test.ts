import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:net";

import { setSettings } from "../../core/settings";
import { callProviderSetup } from "./provider-setup-call";

afterEach(() => setSettings({ agentService: null }));

test("provider-setup-reply: a refusal did nothing; a 504, a dropped answer and an unreadable one may have", async () => {
  let asked = 0;
  const server = Bun.serve({
    fetch: async (req) => {
      asked += 1;
      const mode = await req.text();
      if (mode === "done") return Response.json({ usage: null });
      if (mode === "refused")
        return new Response("None left.", { status: 422 });
      if (mode === "unsure") return new Response("May have.", { status: 504 });
      return new Response("not json");
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  const url = `http://127.0.0.1:${server.port}/`;
  try {
    expect(await callProviderSetup("done", url)).toEqual({
      json: { usage: null },
      kind: "done",
    });
    expect(await callProviderSetup("refused", url)).toEqual({
      kind: "refused",
      why: "None left.",
    });
    expect(await callProviderSetup("unsure", url)).toEqual({
      kind: "unsure",
      why: "May have.",
    });
    expect(await callProviderSetup("odd", url)).toEqual({
      kind: "lost",
      why: "Life could not reach your agents.",
    });
    expect(asked).toBe(4);
  } finally {
    await server.stop(true);
  }
});

test("provider-setup-reply: a dropped socket is lost without retry or technical details", async () => {
  let dropped = 0;
  const drop = createServer((socket) => {
    dropped += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => drop.listen(0, "127.0.0.1", resolve));
  const address = drop.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected tcp address");
  }
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    expect(await callProviderSetup("done", url)).toEqual({
      kind: "lost",
      why: "Life could not reach your agents.",
    });
    expect(dropped).toBe(1);
  } finally {
    await new Promise<void>((resolve) => drop.close(() => resolve()));
  }
});

test("provider-setup-reply: a refused port says agents are off only when settings have them off", async () => {
  // Fresh port that never served a request avoids pooled keep-alive ECONNRESET after stop.
  const unused = Bun.serve({
    fetch: () => new Response(),
    hostname: "127.0.0.1",
    port: 0,
  });
  const closedUrl = `http://127.0.0.1:${unused.port}/`;
  await unused.stop(true);

  setSettings({ agentService: null });
  expect(await callProviderSetup("done", closedUrl)).toEqual({
    kind: "refused",
    why: "Agents are off, so there are no accounts to set up.",
  });

  setSettings({ agentService: {} });
  expect(await callProviderSetup("done", closedUrl)).toEqual({
    kind: "refused",
    why: "Life could not reach your agents.",
  });
});
