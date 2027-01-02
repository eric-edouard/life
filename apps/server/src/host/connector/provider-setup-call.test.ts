import { expect, test } from "bun:test";

import { callProviderSetup } from "./provider-setup-call";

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
    expect(await callProviderSetup("odd", url)).toMatchObject({ kind: "lost" });
    expect(asked).toBe(4);
  } finally {
    await server.stop(true);
  }
  // Nothing listening: nothing was asked.
  expect(await callProviderSetup("done", url)).toMatchObject({
    kind: "refused",
    why: "Agents are off, so there are no accounts to set up.",
  });
});
