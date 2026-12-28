import { Hono } from "hono";
import type { Context } from "hono";

import { clock } from "../../core/clock";
import {
  AGENT_TOOL_PORT,
  PLUGIN_CHAT_PATH,
  text,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { isPairedToken } from "../connector/oauth-store";
import type { Admitted } from "./auth";
import { isOwnersApp } from "./sign-in-routes";

// The connector authenticates the device. Only the agent service holds the running turn.
export function pluginChatRoutes() {
  const forward = async (c: Context<Admitted>, op: string) => {
    if (!isOwnersApp(c))
      return text("Only your own Life apps can open this chat.", 403);
    try {
      const response = await fetch(
        `http://127.0.0.1:${AGENT_TOOL_PORT}${PLUGIN_CHAT_PATH}?op=${op}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${localKey()}`,
            "content-type": "application/json",
          },
          body: c.req.method === "POST" ? await c.req.text() : undefined,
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
    .get(PLUGIN_CHAT_PATH, (c) => forward(c, "state"))
    .get("/plugin-chat/stream", (c) => forward(c, "stream"));
  for (const op of ["send", "model", "stop", "delete"])
    app.post(`/plugin-chat/${op}`, (c) => forward(c, op));
  return app;
}
