import { expect, test } from "bun:test";

import type { Listen, Send } from "../platform/browser-pipe";
import { createPipeBroker } from "./browser-broker";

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
    seenMethods.push(method);
    return Promise.resolve({ echo: method, params });
  };
  const listen: Listen = () => undefined;

  const broker = await createPipeBroker(send, listen);
  try {
    // HTTP discovery must be rejected with 426 Upgrade Required.
    const discovery = await fetch(`http://${broker.address}/json/version`);
    expect(discovery.status).toBe(426);

    // Unknown path must be refused.
    await expectRefused(`ws://${broker.address}/unknown-token`);

    // Valid cdpUrl connects once; replay is refused.
    const sdk = await openSocket(broker.cdpUrl);
    await expectRefused(broker.cdpUrl);

    // Valid extensionCdpUrl connects once; replay is refused.
    const ext = await openSocket(broker.extensionCdpUrl);
    await expectRefused(broker.extensionCdpUrl);

    // Valid CDP command is forwarded.
    const okReply = new Promise<Record<string, unknown>>((resolve) => {
      sdk.onmessage = (event) => {
        resolve(JSON.parse(String(event.data)) as Record<string, unknown>);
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

    // WebMCP.* commands are refused without reaching the pipe.
    const webMcpReply = new Promise<Record<string, unknown>>((resolve) => {
      sdk.onmessage = (event) => {
        resolve(JSON.parse(String(event.data)) as Record<string, unknown>);
      };
    });
    sdk.send(JSON.stringify({ id: 2, method: "WebMCP.listTools", params: {} }));
    const refused = await webMcpReply;
    expect(refused.id).toBe(2);
    expect(refused.error).toBeDefined();
    expect(seenMethods).toEqual(["Browser.getVersion"]);

    // Malformed JSON terminates the offending client cleanly.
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
