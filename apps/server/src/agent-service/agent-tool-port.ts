import {
  AGENT_TOOL_PORT,
  AUTO_SIGN_IN_CHECK_PATH,
  LIVE_VOICE_EXCHANGE_PATH,
  MAIN_SESSION_PATH,
  PLUGIN_CHAT_PATH,
  PLUGIN_CHAT_SEND_BODY,
  PROVIDER_SETUP_PATH,
  RUNTIME_APPROVAL_CONTINUE_PATH,
  T3_CLAIM_AND_ARM_PATH,
  T3_OWNER_PAIRING_PATH,
  T3_RELEASE_CLAIM_PATH,
  text,
} from "../host/connector/connector-http";
import { liveVoiceExchangeFetch } from "./main-session/live-voice-exchange";
import { mainSessionFetch } from "./main-session/main-session-requests";
import { pluginChatFetch } from "./main-session/plugin-chat";
import { agentToolRequestHandler } from "./registered-agent-tools/agent-tool-server";
import { autoSignInCheckFetch } from "./registered-agent-tools/auto-sign-in-turn";
import { isolatedProviderRequest } from "./registered-agent-tools/isolated-provider";
import { runtimeApprovalContinueFetch } from "./runtime-approval-continue";
import { admissionOf } from "./runtimes/agent-tool-port-requests";
import {
  t3OwnerPairingFetch,
  t3ProviderSetupFetch,
} from "./runtimes/t3/t3-requests";
import type { AgentService } from "./store/agent-service-writes";
import { t3ClaimAndArmFetch, t3ReleaseClaimFetch } from "./t3-turn-admission";

// The one port the agent service listens on, on loopback only, and who answers each path. Admission is the handler's
// own, never this table's: `agent-tool-port.test.ts` refuses a route whose handler answers without one.

/** How long a provider setup may stay silent: T3's start and a provider's update can each take most of a minute (`CALL_TIMEOUT_MS`). */
const SETUP_IDLE_S = 130;
/** Default body cap for every route on the agent tool port except authenticated plugin sends and isolated provider traffic. */
const AGENT_TOOL_PORT_BODY = 256 * 1024;

async function limitRequestBody(
  req: Request,
  maxBytes: number
): Promise<Request | Response> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes)
      return new Response("Payload Too Large", { status: 413 });
  }
  if (!req.body) return req;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return new Response("Payload Too Large", { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body =
    chunks.length === 1 && chunks[0] !== undefined
      ? new Uint8Array(chunks[0])
      : (() => {
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
          }
          return merged;
        })();
  return new Request(req.url, {
    body,
    headers: req.headers,
    method: req.method,
    signal: req.signal,
  });
}

export type AgentToolPortRoute = (
  agentService: AgentService,
  req: Request,
  server?: Pick<Bun.Server<undefined>, "timeout">
) => Promise<Response>;

/** The paths that are no agent's own; every other goes to the agents' tools (`agentToolRequestHandler`). */
export const AGENT_TOOL_PORT_ROUTES: ReadonlyMap<string, AgentToolPortRoute> =
  new Map<string, AgentToolPortRoute>([
    [AUTO_SIGN_IN_CHECK_PATH, autoSignInCheckFetch],
    [LIVE_VOICE_EXCHANGE_PATH, liveVoiceExchangeFetch],
    [MAIN_SESSION_PATH, mainSessionFetch],
    [RUNTIME_APPROVAL_CONTINUE_PATH, runtimeApprovalContinueFetch],
    [
      PLUGIN_CHAT_PATH,
      (service, req, server) => {
        server?.timeout(req, SETUP_IDLE_S);
        return pluginChatFetch(service, req);
      },
    ],
    [T3_OWNER_PAIRING_PATH, (_, req) => t3OwnerPairingFetch(req)],
    [T3_CLAIM_AND_ARM_PATH, t3ClaimAndArmFetch],
    [T3_RELEASE_CLAIM_PATH, t3ReleaseClaimFetch],
    [
      PROVIDER_SETUP_PATH,
      (_, req, server) => {
        server?.timeout(req, SETUP_IDLE_S);
        return t3ProviderSetupFetch(req);
      },
    ],
  ]);

/** Every request of the port, answered by its path's handler. */
export function agentToolPortHandler(agentService: AgentService) {
  const agentTools = agentToolRequestHandler(agentService);
  return async (
    req: Request,
    server?: Pick<Bun.Server<undefined>, "timeout">
  ) => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path.startsWith("/isolated/")) {
      return await isolatedProviderRequest(
        agentService,
        path,
        url.search,
        req,
        (limit) => {
          server?.timeout(req, SETUP_IDLE_S);
          return limitRequestBody(req, limit);
        }
      );
    }
    const route = AGENT_TOOL_PORT_ROUTES.get(path);
    if (path === PLUGIN_CHAT_PATH && url.searchParams.get("op") === "send") {
      // Authenticate and require POST before the larger cap applies, and pass the stream through without copying.
      const refusal = await admissionOf()(req);
      if (refusal) return refusal;
      if (req.method !== "POST") return text("POST only", 405);
      const declared = req.headers.get("content-length");
      if (declared !== null) {
        const length = Number(declared);
        if (Number.isFinite(length) && length > PLUGIN_CHAT_SEND_BODY)
          return new Response("Payload Too Large", { status: 413 });
      }
      return await (route
        ? route(agentService, req, server)
        : agentTools(req, server));
    }
    const checked = await limitRequestBody(req, AGENT_TOOL_PORT_BODY);
    if (checked instanceof Response) return checked;
    // Bun ignores a limit set on `checked`, a copy, and cuts the answer after 10 silent seconds.
    const connection = server && {
      timeout: (_: Request, seconds: number) => server.timeout(req, seconds),
    };
    return await (route
      ? route(agentService, checked, connection)
      : agentTools(checked, connection));
  };
}

/** Serves the agent tool server on loopback (`AGENT_TOOL_PORT`). */
export function startAgentToolServer(agentService: AgentService) {
  Bun.serve({
    development: false,
    fetch: agentToolPortHandler(agentService),
    hostname: "127.0.0.1",
    maxRequestBodySize: PLUGIN_CHAT_SEND_BODY,
    port: AGENT_TOOL_PORT,
  });
}
