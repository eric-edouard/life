import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { createPipeBroker, launchIsolatedBrowser } from "./browser-broker";
import type { Listen, Send } from "./browser-pipe";

const ReplySchema = z.object({
  error: z.object({ code: z.number(), message: z.string() }).optional(),
  id: z.number(),
  result: z.unknown().optional(),
});

async function expectRefused(url: string): Promise<void> {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => {
      socket.close();
      reject(new Error("Unexpected WebSocket connection"));
    };
    socket.onerror = () => resolve();
  });
}

async function openSocket(url: string): Promise<WebSocket> {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Failed to open WebSocket"));
  });
  return socket;
}

test("createPipeBroker enforces one-use endpoints, denies HTTP discovery and WebMCP, and forwards valid CDP calls", async () => {
  const seenMethods: string[] = [];
  const send: Send = (method, params) => {
    if (method === "Page.navigate") {
      return Promise.reject(new Error("Cannot navigate to invalid URL"));
    }
    seenMethods.push(method);
    return Promise.resolve({ echo: method, params });
  };
  const listen: Listen = () => () => undefined;

  const broker = await createPipeBroker(send, listen);
  try {
    const discovery = await fetch(`http://${broker.address}/json/version`);
    expect(discovery.status).toBe(426);

    await expectRefused(`ws://${broker.address}/unknown-token`);

    const sdk = await openSocket(broker.cdpUrl);
    await expectRefused(broker.cdpUrl);

    const ext = await openSocket(broker.extensionCdpUrl);
    await expectRefused(broker.extensionCdpUrl);

    const okReply = new Promise<z.infer<typeof ReplySchema>>((resolve) => {
      sdk.onmessage = (event) => {
        resolve(ReplySchema.parse(JSON.parse(String(event.data))));
      };
    });
    sdk.send(
      JSON.stringify({ id: 1, method: "Browser.getVersion", params: {} })
    );
    expect(await okReply).toEqual({
      id: 1,
      result: { echo: "Browser.getVersion", params: {} },
    });
    expect(seenMethods).toEqual(["Browser.getVersion"]);

    const webMcpReply = new Promise<z.infer<typeof ReplySchema>>((resolve) => {
      sdk.onmessage = (event) => {
        resolve(ReplySchema.parse(JSON.parse(String(event.data))));
      };
    });
    sdk.send(JSON.stringify({ id: 2, method: "WebMCP.listTools", params: {} }));
    const refused = await webMcpReply;
    expect(refused.id).toBe(2);
    expect(refused.error).toBeDefined();
    expect(seenMethods).toEqual(["Browser.getVersion"]);

    const failedReply = new Promise<z.infer<typeof ReplySchema>>((resolve) => {
      sdk.onmessage = (event) => {
        resolve(ReplySchema.parse(JSON.parse(String(event.data))));
      };
    });
    sdk.send(JSON.stringify({ id: 3, method: "Page.navigate", params: {} }));
    expect((await failedReply).error?.message).toBe(
      "Cannot navigate to invalid URL"
    );

    const extClosed = new Promise<void>((resolve) => {
      ext.onclose = () => resolve();
    });
    ext.send("{not valid json");
    await extClosed;

    sdk.close();
  } finally {
    await broker.close();
  }
});

test("launchIsolatedBrowser cleans up its temporary profile directory when spawn fails or binary is missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-browser-fail-"));
  expect(existsSync(dir)).toBe(true);
  await expect(
    launchIsolatedBrowser({
      executablePath: "/fake/browser",
      makeTempDir: () => Promise.resolve(dir),
      spawnBrowser: (_executable, args) => {
        // Without it macOS asks for the login Keychain and no page ever loads.
        expect(args).toContain("--use-mock-keychain");
        throw new Error("simulated spawn failure");
      },
      verify: () => Promise.resolve(),
    })
  ).rejects.toThrow("simulated spawn failure");
  expect(existsSync(dir)).toBe(false);

  const missingDir = await mkdtemp(join(tmpdir(), "life-browser-missing-"));
  expect(existsSync(missingDir)).toBe(true);
  await expect(
    launchIsolatedBrowser({
      executablePath: "/nonexistent/life-browser-binary",
      makeTempDir: () => Promise.resolve(missingDir),
      verify: () => Promise.resolve(),
    })
  ).rejects.toThrow();
  expect(existsSync(missingDir)).toBe(false);
});

test("a client hears its own sessions and never Life's: Stagehand would take Life's detach for the page's end", async () => {
  const heard = new Map<string, Parameters<Listen>[1]>();
  const tell = (method: string, sessionId: string): void =>
    heard.get(method)?.({ sessionId, targetInfo: { targetId: "page" } });
  const broker = await createPipeBroker(
    (method) => {
      if (method === "Target.attachToTarget") {
        tell("Target.attachedToTarget", "life");
      }
      return Promise.resolve({ sessionId: "life" });
    },
    (method, listener) => {
      heard.set(method, listener);
      return () => {
        heard.delete(method);
      };
    }
  );
  try {
    const sdk = await openSocket(broker.cdpUrl);
    const got: unknown[] = [];
    const last = new Promise<void>((resolve) => {
      sdk.onmessage = (event) => {
        const { method, params } = z
          .object({
            method: z.string(),
            params: z.object({ sessionId: z.string() }),
          })
          .parse(JSON.parse(String(event.data)));
        got.push([method, params.sessionId]);
        if (method === "Target.detachedFromTarget") {
          resolve();
        }
      };
    });
    await broker.send("Target.attachToTarget", { targetId: "page" });
    heard.get("Page.loadEventFired")?.({}, "life");
    tell("Target.detachedFromTarget", "life");
    tell("Target.attachedToTarget", "theirs");
    tell("Target.detachedFromTarget", "theirs");
    await last;
    expect(got).toEqual([
      ["Target.attachedToTarget", "theirs"],
      ["Target.detachedFromTarget", "theirs"],
    ]);
  } finally {
    await broker.close();
  }
});
