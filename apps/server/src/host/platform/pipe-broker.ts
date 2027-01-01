import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";

import { WebSocketServer } from "ws";
import { z } from "zod";

import type { Listen, Send } from "./browser-pipe";

// Node- and Bun-compatible loopback WebSocket broker over a private CDP pipe (`--remote-debugging-pipe`).
// Mints exactly two single-use UUID endpoints (`cdpUrl`, `extensionCdpUrl`), refuses HTTP discovery (426),
// unknown paths, replay, and `WebMCP.*` commands.

const FORWARDED_CDP_EVENTS = [
  "Target.attachedToTarget",
  "Target.detachedFromTarget",
  "Target.targetCreated",
  "Target.targetInfoChanged",
  "Target.targetDestroyed",
  "Runtime.bindingCalled",
  "Runtime.executionContextCreated",
  "Runtime.executionContextsCleared",
  "Runtime.executionContextDestroyed",
  "Page.frameNavigated",
  "Page.frameAttached",
  "Page.frameDetached",
  "Page.lifecycleEvent",
  "Page.loadEventFired",
  "Page.domContentEventFired",
  "Page.frameStoppedLoading",
] as const;

const Command = z.object({
  id: z.number(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
  sessionId: z.string().optional(),
});

const Attaching = z.object({ targetId: z.string() });
const Attached = z.object({
  sessionId: z.string(),
  targetInfo: z.object({ targetId: z.string() }),
});
const Detached = z.object({ sessionId: z.string() });

export interface PipeBroker {
  readonly address: string;
  readonly cdpUrl: string;
  readonly extensionCdpUrl: string;
  close: () => Promise<void>;
  /** Life's own calls: the sessions they open are never told to a client. */
  send: Send;
}

/** Life's own sessions on the pipe. Stagehand would take a page Life attached to for its own, and its detach for the page's end. */
const ownSessionsOf = (
  send: Send
): {
  isOwn: (method: string, params: unknown, sessionId?: string) => boolean;
  send: Send;
} => {
  const attaching: string[] = [];
  const own = new Set<string>();
  return {
    isOwn: (method, params, sessionId) => {
      if (method === "Target.attachedToTarget") {
        const attached = Attached.safeParse(params);
        // Chrome says so before it answers the call.
        if (
          attached.success &&
          attaching.includes(attached.data.targetInfo.targetId)
        ) {
          own.add(attached.data.sessionId);
          return true;
        }
      }
      if (method === "Target.detachedFromTarget") {
        const detached = Detached.safeParse(params);
        if (detached.success && own.delete(detached.data.sessionId)) {
          return true;
        }
      }
      return sessionId !== undefined && own.has(sessionId);
    },
    send: async (method, params, ...rest) => {
      if (method !== "Target.attachToTarget") {
        return await send(method, params, ...rest);
      }
      const { targetId } = Attaching.parse(params);
      attaching.push(targetId);
      try {
        return await send(method, params, ...rest);
      } finally {
        attaching.splice(attaching.indexOf(targetId), 1);
      }
    },
  };
};

/**
 * Creates a loopback WebSocket broker over an existing CDP pipe (`send` / `listen`).
 * Mints exactly two single-use UUID endpoints (`cdpUrl`, `extensionCdpUrl`), denies HTTP discovery (426),
 * unknown paths, replay, and `WebMCP.*` methods.
 */
export async function createPipeBroker(
  send: Send,
  listen: Listen
): Promise<PipeBroker> {
  const keys = new Set<string>();
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      keys.delete(req.url ?? ""),
  });
  await once(server, "listening");
  const bound = server.address();
  if (bound === null || typeof bound === "string") {
    server.close();
    throw new Error("Browser broker failed to bind loopback port");
  }
  const address = `127.0.0.1:${bound.port}`;
  const mintEndpoint = (): string => {
    const path = `/${randomUUID()}`;
    keys.add(path);
    return `ws://${address}${path}`;
  };

  const life = ownSessionsOf(send);
  for (const method of FORWARDED_CDP_EVENTS) {
    listen(method, (params, sessionId) => {
      if (life.isOwn(method, params, sessionId)) {
        return;
      }
      const payload = JSON.stringify({ method, params, sessionId });
      for (const client of server.clients) {
        if (client.readyState === client.OPEN) {
          client.send(payload);
        }
      }
    });
  }

  server.on("connection", (client) => {
    client.on("message", (raw) => {
      if (!Buffer.isBuffer(raw)) {
        client.terminate();
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        client.terminate();
        return;
      }
      const parsed = Command.safeParse(message);
      if (!parsed.success) {
        client.terminate();
        return;
      }
      const { id, method, params, sessionId } = parsed.data;
      const fail = (reason = "Browser command failed") => {
        if (client.readyState === client.OPEN) {
          client.send(
            JSON.stringify({
              error: { code: -32_000, message: reason },
              id,
              sessionId,
            })
          );
        }
      };
      if (method.startsWith("WebMCP.")) {
        fail("WebMCP is disabled in Life’s browser");
        return;
      }
      void send(method, params ?? {}, sessionId).then(
        (result) => {
          if (client.readyState === client.OPEN) {
            client.send(JSON.stringify({ id, result, sessionId }));
          }
        },
        (error: unknown) => {
          // Chrome's own words: the SDK and its extension read them, and a hidden one can't be diagnosed.
          fail(error instanceof Error ? error.message : undefined);
        }
      );
    });
  });

  const cdpUrl = mintEndpoint();
  const extensionCdpUrl = mintEndpoint();

  const close = async (): Promise<void> => {
    keys.clear();
    for (const client of server.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return { address, cdpUrl, close, extensionCdpUrl, send: life.send };
}
