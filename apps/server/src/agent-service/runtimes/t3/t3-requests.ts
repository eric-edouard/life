import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { Refused, refusalWordsOf } from "../../../core/refused";
import { text } from "../../../host/connector/connector-http";
import { UNSURE_STATUS } from "../../../host/connector/provider-setup-call";
import { admissionOf } from "../agent-tool-port-requests";
import { SelectionRefused } from "./t3-catalog";
import { ProviderActUnsure } from "./t3-provider-account-acts";
import { ProviderSetupAsk } from "./t3-provider-setup-view";
import { T3_RUNTIMES } from "./t3-runtime";

// The embedded T3's paths on the agent tool server's port (`agent-tool-port.ts`): his own apps' pairing and
// provider setup. Each handler holds its own admission.

/** What a person reads when T3 failed an ask in words of its own. */
const UNCONFIRMED =
  "Life couldn't confirm that. Check the account, then try again.";
const EMAIL = /[^\s"'<>@]+@[^\s"'<>@]+/gu;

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
 * His provider setup on the embedded T3 (`PROVIDER_SETUP_PATH`): one ask of setup's pages (`ProviderSetupAsk`), by
 * the local key, on loopback. Starts the server if it isn't running. 422 with Life's own words when
 * nothing was done or it can't be confirmed, `UNSURE_STATUS` when an account act may have happened. What T3 said goes to
 * the log alone.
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
    if (error instanceof ProviderActUnsure) {
      return text(error.message, UNSURE_STATUS);
    }
    if (error instanceof Refused || error instanceof SelectionRefused) {
      return text(refusalWordsOf(error, "not_done"), 422);
    }
    const failed = errorOf(error);
    log("agent-service.runtime", {
      op: ask.data.op,
      runtime: "t3",
      what: "t3.provider_setup_failed",
      ...failed,
      error: failed.error.replaceAll(EMAIL, "[email]"),
    });
    return text(UNCONFIRMED, 422);
  }
}
