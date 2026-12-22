import { z } from "zod";

import { agentToolUrlsOf } from "../../../core/agent-tool-wire";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { text } from "../../../host/connector/connector-http";
import type { AgentService } from "../../store/agent-service-writes";
import { admissionOf, portBodyOf } from "../agent-tool-port-requests";
import { issueChildTurnCredential } from "../session-tool-credentials";
import { ProviderSetupAsk, t3RefusalDetailOf } from "./t3-provider-setup";
import { T3_RUNTIMES } from "./t3-runtime";
import { claimT3Tools } from "./t3-tool-claims";

// The embedded T3's paths on the agent tool server's port (`agent-tool-port.ts`): a thread's bridge claiming its turn, and
// his own apps' pairing and provider setup. Each handler holds its own admission.

const HTTP_UNAUTHORIZED = 401;

/** A bridge's claim, as it asks. */
const T3_CLAIM = z.object({
  door: z.string(),
  secret: z.string(),
  thread: z.string(),
});

/**
 * A T3 thread's tool bridge claiming its turn (`t3-tool-claims.ts`): `{ door, secret, thread }` by POST, with no
 * `Origin` (no page asks); the door's address and the armed turn's credential, once, else 401.
 */
export async function t3ClaimFetch(agentService: AgentService, req: Request) {
  if (req.method !== "POST" || req.headers.get("origin") !== null) {
    return text("unauthorized", HTTP_UNAUTHORIZED);
  }
  const body = await portBodyOf(req, (v) => T3_CLAIM.safeParse(v).data);
  const c =
    body === undefined
      ? undefined
      : await claimT3Tools(body.thread, body.door, body.secret, (turnKey) =>
          issueChildTurnCredential(agentService.db, turnKey)
        );
  log("agent-service.runtime", {
    agent: c?.agentId,
    door: body?.door.slice(0, 10),
    ok: c !== undefined,
    what: "t3.tools_claimed",
  });
  if (!c) {
    return text("unauthorized", HTTP_UNAUTHORIZED);
  }
  return Response.json({
    key: c.key,
    // The door on this server, as the bridge reached it (loopback only: no `Origin`, and the server listens on 127.0.0.1).
    url: agentToolUrlsOf(new URL(req.url).origin, c.agentId)[c.door],
  });
}

/**
 * His own T3 app's one-use pairing credential for the embedded server (`T3_OWNER_PAIRING_PATH`), by the local key
 * (`T3_OWNER_PAIRING_SCOPES`), on loopback (the server listens on 127.0.0.1 alone). Starts the server if it isn't running.
 */
export async function t3OwnerPairingFetch(req: Request) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  try {
    return Response.json(await T3_RUNTIMES.ownerPairingCredential());
  } catch (error) {
    return text(
      `the embedded T3 server can't pair: ${errorOf(error).error}`,
      503
    );
  }
}

/**
 * His provider setup on the embedded T3 (`T3_PROVIDER_SETUP_PATH`): one ask of setup's pages (`ProviderSetupAsk`), by
 * the local key, on loopback. Starts the server if it isn't running. 422 with T3's words when T3 refuses it.
 */
export async function t3ProviderSetupFetch(req: Request) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const ask = ProviderSetupAsk.safeParse(await req.json().catch(() => null));
  if (!ask.success) {
    return text("not a provider setup ask", 400);
  }
  try {
    return Response.json(await T3_RUNTIMES.providerSetup(ask.data));
  } catch (error) {
    return text(t3RefusalDetailOf(errorOf(error).error), 422);
  }
}
