import { test, expect } from "bun:test";

import { admittedPort } from "./auth";
import { pluginChatRoutes } from "./plugin-chat-route";

test("no plugin chat operation accepts another app, a revoked grant or an agent", async () => {
  const app = admittedPort(pluginChatRoutes(), (token) =>
    Promise.resolve(
      token === "revoked"
        ? { refusal: "invalid" as const, why: "revoked" }
        : {
            clientId: "sample",
            scopes: [],
            extra: token === "agent" ? { agent: "worker", phone: true } : {},
          }
    )
  );
  for (const token of ["agent", "other", "revoked"]) {
    for (const path of ["", "/stream", "/send", "/model", "/stop", "/delete"]) {
      const res = await app.request(`/plugin-chat${path}`, {
        method: path === "" || path === "/stream" ? "GET" : "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(token === "revoked" ? 401 : 403);
    }
  }
});
