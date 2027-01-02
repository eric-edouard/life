import { afterAll, beforeAll, expect, test } from "bun:test";

import { z } from "zod";

import { describeAt, stopDescriberProcess } from "./describer";

let server: ReturnType<typeof Bun.serve>;
let last: unknown;

beforeAll(() => {
  server = Bun.serve({
    async fetch(req) {
      last = await req.json();
      const content =
        new URL(req.url).pathname === "/v1/chat/completions"
          ? "  Two people on a beach.  "
          : null;
      return Response.json({ choices: [{ message: { content } }] });
    },
    port: 0,
  });
});
afterAll(() => server.stop(true));

test("an image goes to the server as a data URI with the prompt, thinking off, and its words come back trimmed", async () => {
  const text = await describeAt(
    server.url.origin,
    new Uint8Array([1, 2, 3]),
    "Describe it."
  );
  expect(text).toBe("Two people on a beach.");
  const body = z
    .object({
      chat_template_kwargs: z.unknown(),
      messages: z.array(
        z.object({
          content: z.array(
            z.object({
              image_url: z.object({ url: z.string() }).optional(),
              text: z.string().optional(),
            })
          ),
        })
      ),
    })
    .parse(last);
  expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect(body.messages[0]?.content[0]?.image_url?.url).toBe(
    "data:image/jpeg;base64,AQID"
  );
  expect(body.messages[0]?.content[1]?.text).toBe("Describe it.");
});

test("an empty answer or a refusal throws", async () => {
  const empty = Bun.serve({
    fetch: () => Response.json({ choices: [{ message: { content: " " } }] }),
    port: 0,
  });
  const down = Bun.serve({
    fetch: () => new Response("busy", { status: 503 }),
    port: 0,
  });
  try {
    await expect(
      describeAt(empty.url.origin, new Uint8Array(), "x")
    ).rejects.toThrow("no words");
    await expect(
      describeAt(down.url.origin, new Uint8Array(), "x")
    ).rejects.toThrow("503");
  } finally {
    await empty.stop(true);
    await down.stop(true);
  }
});

test("stopDescriberProcess stops a normal child on SIGTERM and escalates to SIGKILL when SIGTERM is ignored", async () => {
  const polite = Bun.spawn(
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    { stderr: "ignore", stdout: "ignore" }
  );
  await stopDescriberProcess(polite, 500);
  expect(polite.signalCode).toBe("SIGTERM");

  const stubborn = Bun.spawn(
    [
      process.execPath,
      "-e",
      "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);",
    ],
    { stderr: "ignore", stdout: "pipe" }
  );
  // Wait until the child installs its SIGTERM handler before stopping it.
  const reader = stubborn.stdout.getReader();
  await reader.read();
  reader.releaseLock();

  await stopDescriberProcess(stubborn, 100);
  expect(stubborn.signalCode).toBe("SIGKILL");
});

test("stopDescriberProcess sends SIGTERM then SIGKILL and resolves even if exited never settles", async () => {
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const stuck = {
    exitCode: null,
    exited: new Promise<number>(() => {
      // Intentionally never settles to simulate an unkillable child.
    }),
    kill: (signal?: NodeJS.Signals | number) => {
      signals.push(signal);
    },
  };
  await stopDescriberProcess(stuck, 20);
  expect(signals).toStrictEqual([undefined, "SIGKILL"]);
});
