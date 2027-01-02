import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { clock } from "../../core/clock";
import {
  AGENT_TOOL_PORT,
  PLUGIN_CHAT_PATH,
  PLUGIN_CHAT_SEND_BODY,
  text,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { isPairedToken } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { isOwnerAppRequest } from "./owner-route-helpers";

const OTHER_BODY = 256 * 1024;

// The connector authenticates the device. Only the agent service holds the running turn.
export function pluginChatRoutes() {
  const requireOwnersApp = async (
    c: Context<Admitted>,
    next: () => Promise<void>
  ) =>
    isOwnerAppRequest(c)
      ? await next()
      : text("Only your own Life apps can open this chat.", 403);
  const forward = async (c: Context<Admitted>, op: string, extraQuery = "") => {
    try {
      const contentType = c.req.header("content-type") ?? "application/json";
      const response = await fetch(
        `http://127.0.0.1:${AGENT_TOOL_PORT}${PLUGIN_CHAT_PATH}?op=${op}${extraQuery}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${localKey()}`,
            "content-type": contentType,
          },
          body: c.req.method === "POST" ? await c.req.arrayBuffer() : undefined,
          redirect: "error",
          signal: c.req.raw.signal,
        }
      );
      if (
        op !== "stream" ||
        response.status === 204 ||
        !response.body ||
        !response.ok
      )
        return response;
      const auth = c.get("auth");
      const stream = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (
              (auth.expiresAt !== undefined &&
                clock().getTime() >= auth.expiresAt * 1000) ||
              !isPairedToken(auth.clientId, auth.extra ?? {})
            )
              controller.terminate();
            else controller.enqueue(chunk);
          },
        })
      );
      return new Response(stream, { headers: response.headers });
    } catch {
      return text("Life couldn’t reach the chat. Try again.", 503);
    }
  };
  const app = new Hono<Admitted>()
    .get(PLUGIN_CHAT_PATH, requireOwnersApp, (c) => forward(c, "state"))
    .get("/plugin-chat/stream", requireOwnersApp, (c) => forward(c, "stream"))
    .get("/plugin-chat/files/:id", requireOwnersApp, (c) =>
      forward(c, "file", `&id=${encodeURIComponent(c.req.param("id") ?? "")}`)
    )
    .post(
      "/plugin-chat/send",
      requireOwnersApp,
      bodyLimit({ maxSize: PLUGIN_CHAT_SEND_BODY }),
      (c) => forward(c, "send")
    );
  for (const op of ["model", "stop", "delete"])
    app.post(
      `/plugin-chat/${op}`,
      requireOwnersApp,
      bodyLimit({ maxSize: OTHER_BODY }),
      (c) => forward(c, op)
    );
  return app;
}
