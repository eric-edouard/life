import { Hono } from "hono";

import {
  AGENT_TOOL_PORT,
  RUNTIME_APPROVAL_CONTINUE_PATH,
  text,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import type { Admitted } from "./auth";
import { isOwnersApp } from "./sign-in-routes";

/** Forwards an owner's Continue task tap over loopback to the agent service (`one-way.md`). */
export async function continueRuntimeApprovalViaLoopback(
  id: string,
  url = `http://127.0.0.1:${AGENT_TOOL_PORT}${RUNTIME_APPROVAL_CONTINUE_PATH}`
): Promise<Response> {
  return await fetch(url, {
    body: JSON.stringify({ id }),
    headers: {
      authorization: `Bearer ${localKey()}`,
      "content-type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(5000),
  });
}

/** Connector route for continuing an expired or restart-cut runtime approval card. */
export function runtimeApprovalRoutes() {
  const app = new Hono<Admitted>();
  app.post("/requests/:id/continue", async (c) => {
    if (!isOwnersApp(c)) {
      return text("Only your phone or Mac app can continue this task.", 403);
    }
    const id = c.req.param("id");
    try {
      const res = await continueRuntimeApprovalViaLoopback(id);
      return new Response(await res.text(), {
        headers: {
          "content-type": res.headers.get("content-type") ?? "application/json",
        },
        status: res.status,
      });
    } catch {
      return text("Agent service is unavailable right now.", 503);
    }
  });
  return app;
}
