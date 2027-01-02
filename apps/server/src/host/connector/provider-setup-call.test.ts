import { afterEach, expect, spyOn, test } from "bun:test";
import { createServer } from "node:net";

import * as preferences from "../../core/settings";
import { callProviderSetup } from "./provider-setup-call";

afterEach(() => preferences.setSettings({ agentService: null }));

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
      return new Response("refused, not JSON");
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
      why: "Life didn’t get an answer. Check your AI accounts before trying again.",
    });
    expect(asked).toBe(4);
  } finally {
    await server.stop(true);
  }
});

test("provider-setup-reply: a dropped socket is lost without retry or technical details", async () => {
  let dropped = 0;
  const drop = createServer((socket) => {
    socket.once("data", () => {
      dropped += 1;
      socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    drop.listen(0, "127.0.0.1", resolve);
  });
  const address = drop.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected tcp address");
  }
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    expect(await callProviderSetup("done", url)).toEqual({
      kind: "lost",
      why: "Life didn’t get an answer. Check your AI accounts before trying again.",
    });
    expect(dropped).toBe(1);
  } finally {
    await new Promise<void>((resolve) => {
      drop.close(() => resolve());
    });
  }
});

test("provider-setup-reply: a refused connection distinguishes first setup, a pause and an outage", async () => {
  // Fresh port that never served a request avoids pooled keep-alive ECONNRESET after stop.
  const unused = Bun.serve({
    fetch: () => new Response(),
    hostname: "127.0.0.1",
    port: 0,
  });
  const closedUrl = `http://127.0.0.1:${unused.port}/`;
  await unused.stop(true);

  preferences.setSettings({ agentService: null });
  expect(await callProviderSetup("done", closedUrl)).toEqual({
    kind: "refused",
    why: "Choose an AI account in Set up Life on your computer.",
  });

  preferences.setSettings({ agentService: { off: true } });
  expect(await callProviderSetup("done", closedUrl)).toEqual({
    kind: "refused",
    why: "Automatic work is off. You can turn it on in Settings › Automation in the Life app.",
  });

  preferences.setSettings({ agentService: {} });
  expect(await callProviderSetup("done", closedUrl)).toEqual({
    kind: "refused",
    why: "Life couldn’t reach your agents.",
  });

  const read = spyOn(preferences, "settings").mockImplementation(() => {
    throw new Error("unreadable");
  });
  try {
    expect(await callProviderSetup("done", closedUrl)).toEqual({
      kind: "refused",
      why: "Life couldn’t reach your agents.",
    });
    expect(read).toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});
