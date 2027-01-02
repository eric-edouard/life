import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AUTO_SIGN_IN_CHECK_PATH,
  LOCAL_PORT,
  LIVE_VOICE_EXCHANGE_PATH,
  MAIN_SESSION_PATH,
  PLUGIN_CHAT_PATH,
  PROVIDER_SETUP_PATH,
  RUNTIME_APPROVAL_CONTINUE_PATH,
  T3_CLAIM_AND_ARM_PATH,
  T3_OWNER_PAIRING_PATH,
  T3_RELEASE_CLAIM_PATH,
} from "../host/connector/connector-http";
import { localKey } from "../host/connector/local-key";
import type { AgentToolPortRoute } from "./agent-tool-port";
import {
  AGENT_TOOL_PORT_ROUTES,
  agentToolPortHandler,
} from "./agent-tool-port";
import { agentToolRequestHandler } from "./registered-agent-tools/agent-tool-server";
import { T3_RUNTIMES } from "./runtimes/t3/t3-runtime";
import type { AgentService } from "./store/agent-service-writes";
import { openAgentServiceStore } from "./store/agent-service-writes";
import { fakeRuntime } from "./test-support/fake-runtime";

// Each path of the agent tool server's port that is no agent's own holds its admission in its own handler: the table
// adds none. A route whose handler lost its check, or never had one, answers something else than 401 or 403 here, on any
// method. A path answered beside the table, in either handler's own body, is found by its text: it reads the path twice.
// Not seen: a path answered in a function those two call, or a branch on something other than the path.

afterEach(() => {
  mock.restore();
});

const agentService: AgentService = {
  db: openAgentServiceStore(
    join(mkdtempSync(join(tmpdir(), "life-tool-port-")), "agent-service.sqlite")
  ),
  runtimes: { fake: fakeRuntime().runtime },
};
const REFUSED = new Set([401, 403]);
const METHOD_REFUSED = 405;
const METHODS = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"];
const key = () => `Bearer ${localKey()}`;

/** What no handler of the port may let through, whatever its method. */
const intruders = (): Record<string, HeadersInit> => ({
  "a page, with the key": {
    authorization: key(),
    origin: "https://page.example.test",
  },
  "a wrong key": { authorization: "Bearer not-the-key" },
  "no key": {},
});

const ask = (
  route: AgentToolPortRoute,
  path: string,
  init: RequestInit,
  host = "127.0.0.1"
) =>
  route(agentService, new Request(`http://${host}:${LOCAL_PORT}${path}`, init));

/** Each route that answers an intruder anything but a refusal. */
const unguardedOf = async (
  routes: Iterable<[string, AgentToolPortRoute]>
): Promise<string[]> => {
  const open: string[] = [];
  for (const [path, route] of routes) {
    for (const [who, headers] of Object.entries(intruders())) {
      for (const method of METHODS) {
        // oxlint-disable-next-line no-await-in-loop -- one request at a time, so a finding names its own.
        const res = await ask(route, path, {
          headers,
          method,
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        if (!REFUSED.has(res.status)) {
          open.push(`${method} ${path} to ${who}: ${res.status}`);
        }
      }
    }
  }
  return open;
};

/** How often `handler` reads the request's address, then its path: once each, for the table or the agents' paths alone. */
const pathReadsOf = (handler: (...args: never[]) => unknown) => {
  const source = handler.toString();
  return [/\breq\.url\b/g, /\bpathname\b/g].map(
    (read) => source.match(read)?.length ?? 0
  );
};

describe("agent tool port admission", () => {
  it("every route refuses no key, a wrong key and a page, and never reaches T3 for them", async () => {
    const pairing = spyOn(
      T3_RUNTIMES,
      "ownerPairingCredential"
    ).mockRejectedValue(new Error("reached T3"));
    const setup = spyOn(T3_RUNTIMES, "providerSetup").mockRejectedValue(
      new Error("reached T3")
    );
    expect([...AGENT_TOOL_PORT_ROUTES.keys()].toSorted()).toEqual(
      [
        AUTO_SIGN_IN_CHECK_PATH,
        PLUGIN_CHAT_PATH,
        LIVE_VOICE_EXCHANGE_PATH,
        MAIN_SESSION_PATH,
        T3_CLAIM_AND_ARM_PATH,
        T3_OWNER_PAIRING_PATH,
        T3_RELEASE_CLAIM_PATH,
        PROVIDER_SETUP_PATH,
        RUNTIME_APPROVAL_CONTINUE_PATH,
      ].toSorted()
    );
    expect(await unguardedOf(AGENT_TOOL_PORT_ROUTES)).toEqual([]);
    expect(pairing).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  it("a route added without its handler's check is found", async () => {
    const open = await unguardedOf([
      ["/made-up", () => Promise.resolve(Response.json({ his: "words" }))],
    ]);
    expect(open).toHaveLength(3 * METHODS.length);
    expect(open[0]).toBe("DELETE /made-up to a page, with the key: 200");
  });

  it("a route open to one method alone is found", async () => {
    const open = await unguardedOf([
      [
        "/made-up",
        (_, req) =>
          Promise.resolve(
            new Response(null, { status: req.method === "PUT" ? 200 : 401 })
          ),
      ],
    ]);
    expect(open).toHaveLength(3);
    expect(open[0]).toBe("PUT /made-up to a page, with the key: 200");
  });

  it("neither handler answers a path of its own beside its table", () => {
    expect(pathReadsOf(agentToolPortHandler)).toEqual([1, 1]);
    expect(pathReadsOf(agentToolRequestHandler)).toEqual([1, 1]);
    const branching = (req: Request) =>
      new URL(req.url).pathname === "/made-up" || new URL(req.url).pathname;
    expect(pathReadsOf(branching)).toEqual([2, 2]);
  });

  for (const path of [
    LIVE_VOICE_EXCHANGE_PATH,
    MAIN_SESSION_PATH,
    PLUGIN_CHAT_PATH,
    T3_OWNER_PAIRING_PATH,
    PROVIDER_SETUP_PATH,
  ]) {
    it(`${path} asks the local key and a loopback Host before anything else, then a POST`, async () => {
      const route = AGENT_TOOL_PORT_ROUTES.get(path);
      if (!route) {
        throw new Error(`no route at ${path}`);
      }
      const headers = { authorization: key() };
      expect((await ask(route, path, { headers })).status).toBe(METHOD_REFUSED);
      expect(
        (await ask(route, path, { headers }, "rebound.example.test")).status
      ).toBe(403);
    });
  }

  for (const path of [T3_CLAIM_AND_ARM_PATH, T3_RELEASE_CLAIM_PATH]) {
    it(`${path} refuses the local key, requires the per-launch admission secret and loopback Host, then a POST`, async () => {
      const route = AGENT_TOOL_PORT_ROUTES.get(path);
      if (!route) {
        throw new Error(`no route at ${path}`);
      }
      const admission = spyOn(T3_RUNTIMES, "admissionSecret").mockReturnValue(
        "per-launch-secret"
      );
      // The local key is never accepted on the T3 admission endpoints.
      expect(
        (
          await ask(route, path, {
            headers: { authorization: key() },
            method: "POST",
            body: "{}",
          })
        ).status
      ).toBe(401);
      const headers = { authorization: "Bearer per-launch-secret" };
      expect((await ask(route, path, { headers })).status).toBe(METHOD_REFUSED);
      expect(
        (await ask(route, path, { headers }, "rebound.example.test")).status
      ).toBe(403);
      expect(admission).toHaveBeenCalled();
    });
  }

  it("only authenticated POST /plugin-chat?op=send accepts bodies over 256 KiB; unauthenticated/non-POST fail before reading body and every other route refuses with 413", async () => {
    const handler = agentToolPortHandler(agentService);
    const big = new Uint8Array(300 * 1024);
    for (const path of [
      `${PLUGIN_CHAT_PATH}?op=model`,
      MAIN_SESSION_PATH,
      PROVIDER_SETUP_PATH,
      "/mcp/agent_1",
    ]) {
      const res = await handler(
        new Request(`http://127.0.0.1:${LOCAL_PORT}${path}`, {
          body: big,
          headers: { authorization: key() },
          method: "POST",
        })
      );
      expect(res.status).toBe(413);
    }

    // Unauthenticated POST /plugin-chat?op=send is refused (401) before reading the body.
    let bodyRead = false;
    const unauthStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          bodyRead = true;
          controller.enqueue(big);
          controller.close();
        },
      },
      { highWaterMark: 0 }
    );
    const unauthReq = new Request(
      `http://127.0.0.1:${LOCAL_PORT}${PLUGIN_CHAT_PATH}?op=send`,
      {
        body: unauthStream,
        method: "POST",
      }
    );
    const unauthRes = await handler(unauthReq);
    expect(unauthRes.status).toBe(401);
    expect(unauthReq.bodyUsed).toBe(false);
    expect(bodyRead).toBe(false);

    // Non-POST /plugin-chat?op=send is refused (405) before the larger cap applies.
    const getRes = await handler(
      new Request(`http://127.0.0.1:${LOCAL_PORT}${PLUGIN_CHAT_PATH}?op=send`, {
        headers: { authorization: key() },
        method: "GET",
      })
    );
    expect(getRes.status).toBe(405);

    const sendRes = await handler(
      new Request(`http://127.0.0.1:${LOCAL_PORT}${PLUGIN_CHAT_PATH}?op=send`, {
        body: big,
        headers: {
          authorization: key(),
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    // Past the body cap (reaches pluginChatFetch validation, never 413).
    expect(sendRes.status).not.toBe(413);
  });

  it("his ask to the main session has its idle limit lifted on the request Bun handed over", async () => {
    // Bun ignores a limit set on any other Request, and the body cap makes a new one: the ask then ends after 10 silent seconds.
    const limits: [Request, number][] = [];
    const req = new Request(
      `http://127.0.0.1:${LOCAL_PORT}${MAIN_SESSION_PATH}`,
      {
        body: JSON.stringify({ key: "live:lv_test:1", words: "Hello" }),
        headers: { authorization: key() },
        method: "POST",
      }
    );
    const res = await agentToolPortHandler(agentService)(req, {
      timeout: (on, seconds) => {
        limits.push([on, seconds]);
      },
    });
    await res.body?.cancel();
    expect(limits.map(([on, seconds]) => [on === req, seconds])).toEqual([
      [true, 0],
    ]);
  });
});
