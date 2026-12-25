import { describe, expect, test } from "bun:test";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { z } from "zod";

import type { PluginCardSubmission } from "../../plugins/contract";
import type { RegisteredPluginAction } from "../../plugins/loader";
import type { InstalledPluginInfo } from "../../plugins/plugin-state";
import type { Admitted } from "./auth";
import type { PluginActionRouteDeps } from "./plugin-action-route";
import { pluginActionRoutes } from "./plugin-action-route";
import { publicPortRoutes } from "./server";

function makeApp(
  deps: PluginActionRouteDeps,
  extra: Record<string, unknown> = { phone: true }
) {
  return new Hono<Admitted>()
    .use((c, next) => {
      c.set("auth", {
        clientId: "phone-client",
        extra,
        scopes: [],
        token: "tok",
      } as AuthInfo);
      return next();
    })
    .route("/", pluginActionRoutes(deps));
}

function installed(
  overrides: Partial<InstalledPluginInfo> = {}
): InstalledPluginInfo {
  return {
    capabilities: ["actions", "annotations"],
    dir: "/tmp/plugins/acme",
    enabled: true,
    id: "acme",
    mode: "subprocess",
    name: "Acme",
    ...overrides,
  };
}

describe("POST /plugins/propose-action", () => {
  test("publicPortRoutes assembles cleanly with /plugins/propose-action admitted in PUBLIC_PORT_ROUTES and rejects unauthenticated requests with 401", async () => {
    const routes = publicPortRoutes(undefined);
    expect(routes).toBeDefined();
    const unauth = await routes.request("/plugins/propose-action", {
      body: JSON.stringify({ action: "create_issue", pluginId: "acme" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(unauth.status).toBe(401);
  });

  test("refuses non-phone and agent callers with 403", async () => {
    let proposed = 0;
    const action: RegisteredPluginAction = {
      actionName: "create_issue",
      description: "Create issue",
      input: z.object({}).strict(),
      name: "acme_create_issue",
      pluginId: "acme",
      propose: () => {
        proposed += 1;
        return Promise.resolve({ summary: "s", title: "t" });
      },
    };
    const deps: PluginActionRouteDeps = {
      actions: () => [action],
      installed: () => [installed()],
      submitter: () => ({ submit: () => Promise.resolve({ id: "req_1" }) }),
    };

    for (const extra of [
      {},
      { agent: "coder" },
      { agent: "coder", phone: true },
    ]) {
      const res = await makeApp(deps, extra).request(
        "/plugins/propose-action",
        {
          body: JSON.stringify({ action: "create_issue", pluginId: "acme" }),
          headers: { "content-type": "application/json" },
          method: "POST",
        }
      );
      expect(res.status).toBe(403);
    }
    expect(proposed).toBe(0);
  });

  test("validates plugin enabled, actions capability, action existence, and params", async () => {
    const action: RegisteredPluginAction = {
      actionName: "create_issue",
      description: "Create issue",
      input: z.object({ repo: z.string().min(1) }).strict(),
      name: "acme_create_issue",
      pluginId: "acme",
      propose: () => Promise.resolve({ summary: "s", title: "t" }),
    };
    const submitter = () => ({
      submit: () => Promise.resolve({ id: "req_1" }),
    });

    // Disabled plugin -> 403
    const disabledRes = await makeApp({
      actions: () => [action],
      installed: () => [installed({ enabled: false })],
      submitter,
    }).request("/plugins/propose-action", {
      body: JSON.stringify({
        action: "create_issue",
        params: { repo: "a/b" },
        pluginId: "acme",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(disabledRes.status).toBe(403);

    // Missing actions capability -> 403
    const noCapRes = await makeApp({
      actions: () => [action],
      installed: () => [installed({ capabilities: ["annotations"] })],
      submitter,
    }).request("/plugins/propose-action", {
      body: JSON.stringify({
        action: "create_issue",
        params: { repo: "a/b" },
        pluginId: "acme",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(noCapRes.status).toBe(403);

    // Unknown action -> 404
    const missingActionRes = await makeApp({
      actions: () => [action],
      installed: () => [installed()],
      submitter,
    }).request("/plugins/propose-action", {
      body: JSON.stringify({ action: "other", pluginId: "acme" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(missingActionRes.status).toBe(404);

    // Invalid params -> 400
    const badParamsRes = await makeApp({
      actions: () => [action],
      installed: () => [installed()],
      submitter,
    }).request("/plugins/propose-action", {
      body: JSON.stringify({
        action: "create_issue",
        params: {},
        pluginId: "acme",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(badParamsRes.status).toBe(400);
  });

  test("proposes via plugin and submits approval card without ever calling execute", async () => {
    let executed = 0;
    const submittedCards: PluginCardSubmission[] = [];
    const action: RegisteredPluginAction = {
      actionName: "create_issue",
      description: "Create issue",
      execute: () => {
        executed += 1;
        return Promise.resolve("should not run");
      },
      input: z.object({ repo: z.string() }).strict(),
      name: "acme_create_issue",
      pluginId: "acme",
      propose: (args) =>
        Promise.resolve({
          confirmLabel: "Create",
          details: `Repo: ${String(args.repo)}`,
          payload: { repo: args.repo, verified: true },
          summary: "Open a new issue",
          title: "Create GitHub issue",
        }),
    };

    const res = await makeApp({
      actions: () => [action],
      installed: () => [installed()],
      submitter: () => ({
        submit: (card) => {
          submittedCards.push(card);
          return Promise.resolve({ id: "req_card_42" });
        },
      }),
    }).request("/plugins/propose-action", {
      body: JSON.stringify({
        action: "create_issue",
        params: { repo: "org/app" },
        pluginId: "acme",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: "req_card_42",
      ok: true,
      title: "Create GitHub issue",
    });
    expect(executed).toBe(0);
    expect(submittedCards).toEqual([
      {
        action: "create_issue",
        approveLabel: "Create",
        body: "Open a new issue\n\nRepo: org/app",
        params: { repo: "org/app", verified: true },
        pluginId: "acme",
        title: "Create GitHub issue",
      },
    ]);
  });

  test("returns 504 when propose exceeds bounded timeout", async () => {
    const action: RegisteredPluginAction = {
      actionName: "slow_action",
      description: "Slow",
      input: z.object({}).strict(),
      name: "acme_slow_action",
      pluginId: "acme",
      propose: () => new Promise(() => {}),
    };

    const res = await makeApp({
      actions: () => [action],
      installed: () => [installed()],
      submitter: () => ({ submit: () => Promise.resolve({ id: "req_1" }) }),
      timeoutMs: 25,
    }).request("/plugins/propose-action", {
      body: JSON.stringify({ action: "slow_action", pluginId: "acme" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(res.status).toBe(504);
  });
});
