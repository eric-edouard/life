import { expect, onTestFinished, spyOn, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import type { Context, Next } from "hono";
import { SignJWT } from "jose";
import { z } from "zod";

import { isPhoneRinging } from "../../agent-service-reads/reminder-ringing";
import { clock, DAY, MIN } from "../../core/clock";
import { takeOwned, releasePath } from "../../core/lock";
import { LOG_DIR } from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { SECRETS, SECRET_DIRS, writeSecret } from "../../core/secret";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import * as voice from "../../phone-push/voice-server-push";
import { rpc } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { adminRunProblem } from "../acts/admin-readiness";
import { startBackup, saidKeySaved } from "../backups/backup";
import { OWNER_CHANGES } from "../health/owner-changes";
import type { Admitted } from "../http/auth";
import { admittedPort, ownerTokens } from "../http/auth";
import { hostUpdateRoutes } from "../http/host-update-routes";
import { createMcp } from "../http/mcp";
import { requestOwnerFaceId } from "../owner-requests/face-id-check";
import {
  isBackupKeyUnsaved,
  isKeyWaitingForPairing,
} from "../platform/backup-target";
import { pairLinkOf } from "../processes/voice";
import { isSetUp } from "../setup/init";
import * as macSteps from "../setup/mac-steps";
import { writeSetupCursor } from "../setup/setup-cursor";
import { mustSetupShowKey } from "../setup/setup-key-page";
import {
  createIssuer,
  mintMacAppLink,
  pair,
  provePairing as provePairingWithProof,
} from "./oauth";
import { exportMoveOAuthHandoff, mergeMoveOAuthHandoff } from "./oauth-handoff";
import {
  hasPairedOwnerApp,
  hasPairedPhone,
  pairPhone,
  isPairedClient,
  isPairedOwnersApp,
  isPairedToken,
  isPairedPhone,
  isPhoneDueRecoveryKey,
  readPairedApps,
  readConnectedApps,
  readOAuthState,
  readPairingCodeEnds,
  recordRecoveryKeyKept,
  revokePairedApp,
  updateOAuthState,
} from "./oauth-store";
import { forgetRingingPhone, recordRinging } from "./reminder-ringing-writes";

const PHONE_PROOF = "p".repeat(43);
const provePairing = (code: string, ids: string[], now?: () => number) =>
  provePairingWithProof(code, ids, now, PHONE_PROOF);

const ORIGIN = "https://life.example.test";
const RESOURCE = `${ORIGIN}/mcp`;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const DOC = "https://claude.ai/oauth/life-client.json";
/** A desktop app's document: a loopback return address without a port. */
const DESKTOP_DOC = "https://claude.ai/oauth/desktop-client.json";

const oauthFetchDoc: typeof fetch = Object.assign(
  (input: string | URL | Request) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input)
    );
    if (String(url) === DOC || String(url) === DESKTOP_DOC) {
      return Promise.resolve(
        Response.json({
          client_id: String(url),
          client_name: "Claude",
          redirect_uris: [
            String(url) === DOC ? CALLBACK : "http://localhost/callback",
          ],
        })
      );
    }
    return Promise.resolve(new Response("no", { status: 404 }));
  },
  { preconnect: fetch.preconnect }
);
const life = createIssuer(ORIGIN, RESOURCE, {
  fetchDoc: oauthFetchDoc,
});
const call = async (path: string, init?: RequestInit) =>
  await life.app.request(new Request(`${ORIGIN}${path}`, init));
const form = (fields: Record<string, string>) => ({
  body: new URLSearchParams(fields),
  method: "POST",
});
const verify = ownerTokens({
  isPaired: isPairedToken,
  issuer: life.issuer,
  jwks: life.jwks,
  ownerSub: life.owner,
  resource: RESOURCE,
});

/** Starts authorization with one PKCE verifier, kept for the token exchange. */
async function authorize(
  client: string,
  pairing: string,
  redirect = CALLBACK,
  phoneProof?: string,
  macAppProof?: string
) {
  const verifier = randomBytes(32).toString("base64url");
  const ask = {
    ...(macAppProof !== undefined ? { macAppProof } : {}),
    ...(phoneProof !== undefined && phoneProof !== "" ? { phoneProof } : {}),
    client_id: client,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    redirect_uri: redirect,
    resource: RESOURCE,
    response_type: "code",
    state: "s1",
  };
  const back = await call("/auth/oauth2/authorize", form({ ...ask, pairing }));
  return { back, verifier };
}

const TokenPair = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
});
const TokenResult = z.union([
  TokenPair,
  z.object({
    error: z.string(),
    error_description: z.string().optional(),
  }),
]);
const ClientRegistration = z.object({ client_id: z.string() });
const AccessToken = z.object({ access_token: z.string() });
const RefreshTokenOnly = z.object({ refresh_token: z.string() });
const OAuthMeta = z.object({
  code_challenge_methods_supported: z.array(z.string()),
  issuer: z.string(),
});
const OAuthDiskState = z
  .object({
    clients: z.record(
      z.string(),
      z
        .object({
          awaitsRecoveryKey: z.literal(true).optional(),
          name: z.string().optional(),
          phone: z.literal(true).optional(),
          phoneIds: z.array(z.string()).optional(),
          redirects: z.array(z.string()).optional(),
        })
        .loose()
    ),
    pairing: z
      .object({
        prover: z.string().optional(),
        tries: z.number(),
      })
      .loose()
      .optional(),
    phoneIds: z.array(z.string()).optional(),
    refresh: z.record(
      z.string(),
      z
        .object({
          client: z.string(),
          expires: z.number().optional(),
          uses: z.number().optional(),
        })
        .loose()
    ),
  })
  .loose();
const RpcToolCallResult = z.object({
  result: z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  }),
});

/** An app's whole sign-in: authorize with the pairing code, then trade the code for tokens. */
async function signIn(
  client: string,
  pairing: string,
  redirect = CALLBACK,
  phoneProof?: string,
  macAppProof?: string
) {
  const { back, verifier } = await authorize(
    client,
    pairing,
    redirect,
    phoneProof,
    macAppProof
  );
  if (back.status !== 302) {
    return { page: await back.text() };
  }
  const url = new URL(back.headers.get("location") ?? "");
  expect(url.searchParams.get("state")).toBe("s1");
  expect(url.searchParams.get("iss")).toBe(life.issuer);
  const res = await call(
    "/auth/oauth2/token",
    form({
      client_id: client,
      code: url.searchParams.get("code") ?? "",
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: redirect,
      resource: RESOURCE,
    })
  );
  return TokenResult.parse(await res.json());
}

const signInTokens = async (
  ...args: Parameters<typeof signIn>
): Promise<{ access_token: string; refresh_token: string }> =>
  TokenPair.parse(await signIn(...args));

test("an app connects only with the pairing code, and gets the owner's tokens for this resource", async () => {
  const meta = OAuthMeta.parse(
    await (await call("/.well-known/oauth-authorization-server/auth")).json()
  );
  expect(meta.issuer).toBe(`${ORIGIN}/auth`);
  expect(meta.code_challenge_methods_supported).toEqual(["S256"]);

  const reg = await call("/auth/oauth2/register", {
    body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [CALLBACK] }),
    method: "POST",
  });
  const { client_id } = ClientRegistration.parse(await reg.json());
  expect(reg.status).toBe(201);

  pair();
  expect(await signIn(client_id, "WRONG1")).toHaveProperty("page");
  const tokens = await signInTokens(client_id, pair());
  expect(await verify(tokens.access_token)).toMatchObject({
    clientId: client_id,
  });

  const refresh = async (token: string, issuer = life): Promise<Response> =>
    await issuer.app.request(
      new Request(`${ORIGIN}/auth/oauth2/token`, {
        ...form({
          client_id,
          grant_type: "refresh_token",
          refresh_token: token,
        }),
      })
    );
  // A used refresh token serves one more time within a minute (an app that missed the answer), then never.
  const next = RefreshTokenOnly.parse(
    await (await refresh(tokens.refresh_token)).json()
  );
  expect((await refresh(tokens.refresh_token)).status).toBe(200);
  expect((await refresh(tokens.refresh_token)).status).toBe(400);
  // And not after the minute, even for its one more time.
  expect((await refresh(next.refresh_token)).status).toBe(200);
  const later = createIssuer(ORIGIN, RESOURCE, {
    now: () => Date.now() + 2 * 60_000,
  });
  expect((await refresh(next.refresh_token, later)).status).toBe(400);
});

test("paired-app-last-use: a code's end shows until it is used, and each sign-in or refresh dates its app's last use", async () => {
  const started = Date.now();
  const code = pair();
  const { openPairingExpiresAt = "" } = readPairingCodeEnds();
  expect(Date.parse(openPairingExpiresAt) - started).toBeGreaterThanOrEqual(
    5 * 60_000
  );
  expect(JSON.stringify(readPairingCodeEnds())).not.toContain(code);
  expect(
    readPairingCodeEnds(started + 6 * 60_000).openPairingExpiresAt
  ).toBeUndefined();

  const { refresh_token } = z
    .object({ refresh_token: z.string() })
    .parse(await signIn(DOC, code));
  // Used: told by the code's own end alone, still there when the phone asks after it.
  const used = { usedPairingExpiresAt: openPairingExpiresAt };
  expect(readPairingCodeEnds()).toEqual(used);
  expect(readPairingCodeEnds(started + 6 * 60_000)).toEqual(used);
  // A newer code nobody types changes nothing of it.
  pair(undefined, started + 60_000);
  expect(readPairingCodeEnds(started + 60_000)).toMatchObject(used);
  expect(readPairingCodeEnds(started + 7 * 60_000)).toEqual(used);
  const lastUse = () =>
    Date.parse(
      readPairedApps().find((a) => a.client === DOC)?.lastUsedAt ?? ""
    );
  expect(lastUse()).toBeGreaterThanOrEqual(started);

  // A day later the app asks for new tokens: the used one, kept for its grace minute, dates nothing.
  const day = 24 * 60 * 60_000;
  const later = createIssuer(ORIGIN, RESOURCE, {
    now: () => started + day,
  });
  const again = await later.app.request(
    new Request(`${ORIGIN}/auth/oauth2/token`, {
      ...form({ client_id: DOC, grant_type: "refresh_token", refresh_token }),
    })
  );
  expect(again.status).toBe(200);
  expect(lastUse()).toBe(started + day);
});

test("a pairing code is spent once, and a few wrong tries end it", async () => {
  const code = pair();
  const { openPairingExpiresAt: end = "" } = readPairingCodeEnds();
  for (const wrong of ["AAAAAA", "BBBBBB", "CCCCCC", "DDDDDD", "EEEEEE"]) {
    expect(readPairingCodeEnds().openPairingExpiresAt).toBe(end);
    expect(await signIn(DOC, wrong)).toHaveProperty("page");
  }
  // His phone stops offering it, and the right code no longer counts as used.
  expect(readPairingCodeEnds().lockedPairingExpiresAt).toBe(end);
  expect(readPairingCodeEnds().openPairingExpiresAt).toBeUndefined();
  expect(await signIn(DOC, code)).toHaveProperty("page");
  expect(readPairingCodeEnds().usedPairingExpiresAt).not.toBe(end);
});

test("an app names itself by its document on Claude's or ChatGPT's hosts, and no other return address is taken", async () => {
  expect(await signIn(DOC, pair())).toHaveProperty("access_token");
  const reg = await call("/auth/oauth2/register", {
    body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
    method: "POST",
  });
  expect(reg.status).toBe(400);
  expect(
    await signIn("https://evil.example/client.json", pair())
  ).toHaveProperty("page");
});

// Regression case: oauth-loopback-redirect-literal-ip.
test("oauth-loopback-redirect-literal-ip: a desktop app's loopback return address redirects via 127.0.0.1, takes any port, and matches the original redirect_uri at /token", async () => {
  const at = (uri: string) => signIn(DESKTOP_DOC, pair(), uri);
  expect(await at("http://localhost:53124/callback")).toHaveProperty(
    "access_token"
  );
  expect(await at("http://localhost:53124/elsewhere")).toHaveProperty("page");
  expect(await signIn(DOC, pair(), `${CALLBACK}:8443`)).toHaveProperty("page");

  // A `localhost` loopback redirects to literal `127.0.0.1` with `no-store`, bypassing host-wide HSTS on `localhost`.
  const first = await authorize(
    DESKTOP_DOC,
    pair(),
    "http://localhost:53124/callback"
  );
  expect(first.back.status).toBe(302);
  expect(first.back.headers.get("cache-control")).toBe("no-store");
  const location = new URL(first.back.headers.get("location") ?? "");
  expect(location.protocol).toBe("http:");
  expect(location.host).toBe("127.0.0.1:53124");
  expect(location.pathname).toBe("/callback");

  // `/token` still requires the original `redirect_uri`: another port or the rewritten literal host is refused.
  const expectRefused = async (wrongRedirect: string) => {
    const { back, verifier } = await authorize(
      DESKTOP_DOC,
      pair(),
      "http://localhost:53124/callback"
    );
    const trade = await call(
      "/auth/oauth2/token",
      form({
        client_id: DESKTOP_DOC,
        code:
          new URL(back.headers.get("location") ?? "").searchParams.get(
            "code"
          ) ?? "",
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: wrongRedirect,
      })
    );
    expect(trade.status).toBe(400);
  };
  await expectRefused("http://localhost:53125/callback");
  await expectRefused("http://127.0.0.1:53124/callback");
});

test("a code serves once and only with its verifier; an unpaired registration is not kept", async () => {
  const { back, verifier } = await authorize(DOC, pair());
  const code = new URL(back.headers.get("location") ?? "").searchParams.get(
    "code"
  );
  const trade = (v: string) =>
    call(
      "/auth/oauth2/token",
      form({
        client_id: DOC,
        code: code ?? "",
        code_verifier: v,
        grant_type: "authorization_code",
        redirect_uri: CALLBACK,
      })
    );
  expect((await trade("not-the-verifier")).status).toBe(400);
  // The wrong try spent it: the right verifier comes too late.
  expect((await trade(verifier)).status).toBe(400);

  // Twenty-one registrations: the first is gone before anyone paired it.
  const ids: string[] = [];
  for (let i = 0; i < 21; i += 1) {
    const reg = await call("/auth/oauth2/register", {
      body: JSON.stringify({ redirect_uris: [CALLBACK] }),
      method: "POST",
    });
    ids.push(ClientRegistration.parse(await reg.json()).client_id);
  }
  expect(await signIn(ids[0] ?? "", pair())).toHaveProperty("page");
  expect(await signIn(ids[20] ?? "", pair())).toHaveProperty("access_token");
});

/** Life's sign-in state as it is on disk: what the pairing's prover and the bound `phoneIds` are read from. */
const stateNow = () =>
  OAuthDiskState.parse(JSON.parse(readFileSync(SECRETS.oauth, "utf8")));
/** The endpoint ids bound so far: every test reads them around its own proof. */
const bound = () => readOAuthState().pairing?.phoneIds ?? [];

/** An endpoint id, as a phone names it: the sign-in keeps it as it came. */
const phoneId = (name: string) =>
  createHash("sha256").update(name).digest("hex");

test("a right proof binds the phone and its siblings, and leaves the code for the sign-in", async () => {
  const app = phoneId("app");
  const notifications = phoneId("notifications");
  const before = bound();
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [app, notifications])).toBe(true);
  expect(bound()).toEqual([...before, app, notifications]);
  expect(isPairedPhone(app)).toBe(true);
  expect(isPairedPhone(notifications)).toBe(true);
  expect(stateNow().pairing?.prover).toBe(app);
  expect(stateNow().pairing?.tries).toBe(0);
  // The code is still the sign-in's: the very same code approves the app.
  expect(await signIn(DOC, code)).toHaveProperty("access_token");
  // A typed code gives the metadata app no endpoint.
  expect(isPairedPhone(app)).toBe(false);
});

test("a phone that names its own id among its siblings is bound once", () => {
  const own = phoneId("own-id");
  const sibling = phoneId("own-id-sibling");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [own, own, sibling])).toBe(true);
  expect(bound()).toEqual([own, sibling]);
});

test("a wrong proof spends one of the pairing's tries and binds nothing", () => {
  pair();
  const wrong = phoneId("wrong");
  expect(provePairing("WRONG1", [wrong])).toBe(false);
  expect(stateNow().pairing?.tries).toBe(1);
  expect(stateNow().pairing?.prover).toBeUndefined();
  expect(isPairedPhone(wrong)).toBe(false);
});

test("a wrong code spends a try whatever the proof names", () => {
  pair();
  const ids = ["a", "b", "c", "d", "e"].map(phoneId);
  expect(provePairing("WRONG1", ids)).toBe(false);
  expect(stateNow().pairing?.tries).toBe(1);
});

test("one proof binds a phone's ids: the proving id again is ok, another phone is refused", () => {
  const first = phoneId("first");
  const sibling = phoneId("sibling");
  const second = phoneId("second");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [first, sibling])).toBe(true);
  const before = bound();
  expect(provePairing(code, [first])).toBe(true);
  expect(provePairing(code, [second])).toBe(false);
  expect(bound()).toEqual(before);
  expect(isPairedPhone(second)).toBe(false);
  expect(stateNow().pairing?.prover).toBe(first);
});

test("a proof naming more than four distinct ids, or none, is refused", () => {
  const code = pair(undefined, undefined, PHONE_PROOF);
  const ids = ["a", "b", "c", "d", "e"].map(phoneId);
  const before = bound();
  expect(provePairing(code, ids)).toBe(false);
  expect(provePairing(code, [])).toBe(false);
  expect(bound()).toEqual(before);
  expect(stateNow().pairing?.prover).toBeUndefined();
  expect(stateNow().pairing?.tries).toBe(0);
  expect(provePairing(code, ids.slice(0, 4))).toBe(true);
  expect(bound()).toEqual(ids.slice(0, 4));
});

test("a pairing made for an agent binds no phone", () => {
  const agent = phoneId("agent");
  const code = pair("claude");
  const before = bound();
  expect(provePairing(code, [agent])).toBe(false);
  expect(stateNow().pairing?.tries).toBe(0);
  expect(bound()).toEqual(before);
  expect(isPairedPhone(agent)).toBe(false);
});

test("a new pairing code drops unfinished proofs", () => {
  const first = phoneId("kept");
  const second = phoneId("new");
  expect(provePairing(pair(undefined, undefined, PHONE_PROOF), [first])).toBe(
    true
  );
  expect(provePairing(pair(undefined, undefined, PHONE_PROOF), [second])).toBe(
    true
  );
  expect(isPairedPhone(first)).toBe(false);
  expect(isPairedPhone(second)).toBe(true);
});

test("signing in leaves the phone's ids bound, kept on the stored app that spent the code", async () => {
  const ids = [phoneId("signing-in"), phoneId("signing-in-notifications")];
  const reg = await call("/auth/oauth2/register", {
    body: JSON.stringify({ client_name: "Phone", redirect_uris: [CALLBACK] }),
    method: "POST",
  });
  const { client_id } = ClientRegistration.parse(await reg.json());
  // A stored client and one naming itself by a metadata document alike: neither takes the ids.
  const signInBoth = async (client: string) => {
    const code = pair(undefined, undefined, PHONE_PROOF);
    expect(provePairing(code, ids)).toBe(true);
    await signIn(
      client,
      code,
      CALLBACK,
      client === DOC ? undefined : PHONE_PROOF
    );
    expect(stateNow().pairing).toBeUndefined();
    expect(isPairedPhone(ids[0] ?? "")).toBe(client !== DOC);
    expect(isPairedPhone(ids[1] ?? "")).toBe(client !== DOC);
  };
  await signInBoth(DOC);
  await signInBoth(client_id);
  expect(stateNow().clients[DOC]).toBeUndefined();
  expect(stateNow().clients[client_id]).toEqual({
    // Only a phone's own pairing is told the recovery key.
    awaitsRecoveryKey: true,
    name: "Phone",
    phone: true,
    phoneIds: ids,
    redirects: [CALLBACK],
  });
});

/** Registers a made-up app returning to `CALLBACK`; its client id. */
const registered = async (name: string, redirect = CALLBACK) => {
  const reg = await call("/auth/oauth2/register", {
    body: JSON.stringify({ client_name: name, redirect_uris: [redirect] }),
    method: "POST",
  });
  return ClientRegistration.parse(await reg.json()).client_id;
};
/** The `phone` claim of an access token, as /mcp reads it (`extra.phone`). */
const phoneOf = async (access: string) => {
  const auth = await verify(access);
  return "extra" in auth ? auth.extra?.phone === true : false;
};

// What `LifeOAuth.kt` sends: its name, its address and the QR's proof. Its token opens the phone's own routes.
test("Life for Android, paired by the QR, may read and answer the computer's updates; by a typed code it may not", async () => {
  const back = "http://127.0.0.1/life-app";
  const dir = mkdtempSync(join(tmpdir(), "oauth-host-update-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const app = new Hono<Admitted>()
    .use(async (c: Context<Admitted>, next: Next): Promise<Response | void> => {
      const token = c.req.header("authorization") ?? "";
      const auth = await verify(token);
      if ("refusal" in auth) {
        return c.text("unauthorized", 401);
      }
      c.set("auth", { ...auth, token });
      return await next();
    })
    .route(
      "/",
      hostUpdateRoutes({
        android: () => undefined,
        dir,
        enabled: () => true,
        now: () => clock().getTime(),
        paired: isPairedOwnersApp,
        pilot: () => undefined,
      })
    );
  const statusOf = async (proof?: string) => {
    const client = await registered("Life for Android", back);
    const code = pair(undefined, undefined, PHONE_PROOF);
    const signedIn = await signIn(client, code, back, proof);
    const headers = {
      authorization: "access_token" in signedIn ? signedIn.access_token : "",
    };
    const read = await app.request("/host-update", { headers });
    const answer = await app.request("/host-update", {
      body: JSON.stringify({ action: "check" }),
      headers,
      method: "POST",
    });
    return [read.status, answer.status];
  };
  // Nothing to update: 204 to the read, and 409 to a check no updater offered. Both got past the phone's door.
  expect(await statusOf(PHONE_PROOF)).toEqual([204, 409]);
  expect(await statusOf()).toEqual([403, 403]);
});

// typed-card-only-from-his-app: the claim comes from the pairing a Mac-link phone proved, and lives on its client alone.
test("the `phone` claim: set by a Mac-link-proved pairing on a new or a stored client, kept through a refresh, never by a browser or agent pairing", async () => {
  const id = phoneId("claim-phone");
  // A client stored before B (no claim) gets it only by a proved re-pair; its browser sign-in gave none.
  const old = await registered("Life for iPhone");
  const browser = await signInTokens(old, pair());
  expect(await phoneOf(browser.access_token)).toBe(false);
  expect(stateNow().clients[old]).not.toHaveProperty("phoneIds");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [id])).toBe(true);
  const proved = await signInTokens(old, code, CALLBACK, PHONE_PROOF);
  expect(await phoneOf(proved.access_token)).toBe(true);
  expect(stateNow().clients[old]?.phoneIds).toEqual([id]);
  // Existing installs have endpoint proof but no marker; refreshing preserves their claim without re-pairing.
  const legacy = stateNow();
  legacy.clients = Object.fromEntries(
    Object.entries(legacy.clients).map(
      ([clientId, { phone: _phone, ...client }]) => [clientId, client]
    )
  );
  writeSecret("oauth", JSON.stringify(legacy));
  expect(readPairedApps().find((app) => app.client === old)?.isPhone).toBe(
    true
  );
  const refreshed = AccessToken.parse(
    await (
      await call(
        "/auth/oauth2/token",
        form({
          client_id: old,
          grant_type: "refresh_token",
          refresh_token: proved.refresh_token,
        })
      )
    ).json()
  );
  expect(await phoneOf(refreshed.access_token)).toBe(true);
  // A browser re-pair of another client sets it on none; an agent's pairing neither.
  const other = await registered("Claude");
  const plain = await signInTokens(other, pair());
  expect(await phoneOf(plain.access_token)).toBe(false);
  expect(stateNow().clients[other]).not.toHaveProperty("phoneIds");
  const agentCode = pair("made-up-agent");
  expect(provePairing(agentCode, [id])).toBe(false);
  const agent = await signInTokens(await registered("Agent"), agentCode);
  expect(await phoneOf(agent.access_token)).toBe(false);
});

const phoneRefresh =
  (client: string, started: number) =>
  async (token: string, days = 0, status = 200) => {
    const issuer = createIssuer(ORIGIN, RESOURCE, {
      now: () => started + days * DAY,
    });
    const res = await issuer.app.request(
      new Request(
        `${ORIGIN}/auth/oauth2/token`,
        form({
          client_id: client,
          grant_type: "refresh_token",
          refresh_token: token,
        })
      )
    );
    expect(res.status).toBe(status);
    if (status !== 200) return "";
    return z
      .object({ refresh_token: z.string().min(1) })
      .parse(await res.json()).refresh_token;
  };

test("only direct QR pairing retains its independent proof for the exact phone grant", async () => {
  const client = await registered("Life for iPhone");
  const path = (grant: string) =>
    join(
      SECRET_DIRS.activityBindings,
      `direct-${createHash("sha256").update(grant).digest("hex")}`
    );
  const abandoned = pairPhone(ORIGIN);
  const old = readOAuthState().pairing?.id;
  if (old === undefined) throw new Error("no pending grant");
  expect(existsSync(path(old))).toBe(true);
  expect(pairPhone().activityProof).toBeUndefined();
  expect(existsSync(path(old))).toBe(false);
  const { code, phoneProof, activityProof } = pairPhone(ORIGIN);
  if (activityProof === undefined) throw new Error("no direct proof");
  expect(activityProof).not.toBe(phoneProof);
  expect(activityProof).not.toBe(abandoned.activityProof);
  expect(Buffer.from(activityProof, "base64url")).toHaveLength(32);
  const link = new URL(
    pairLinkOf(ORIGIN, code, undefined, phoneProof, activityProof)
  );
  expect(link.searchParams.get("activityProof")).toBe(activityProof);
  const grant = readOAuthState().pairing?.id;
  if (grant === undefined) throw new Error("no pending grant");
  expect(readFileSync(SECRETS.oauth, "utf8")).not.toContain(activityProof);
  const tokens = await signIn(client, code, CALLBACK, phoneProof);
  if (!("refresh_token" in tokens)) throw new Error("phone pairing failed");
  expect(await phoneOf(tokens.access_token)).toBe(true);
  expect(readOAuthState().grants?.[client]?.id).toBe(grant);
  expect(JSON.stringify(tokens)).not.toContain(activityProof);
  expect(readFileSync(SECRETS.oauth, "utf8")).not.toContain(activityProof);
  expect(JSON.stringify(exportMoveOAuthHandoff())).not.toContain(activityProof);
  await phoneRefresh(client, Date.now())(tokens.refresh_token);
  expect(readFileSync(path(grant), "utf8")).toContain(activityProof);
  revokePairedApp(client, "remove phone", "tap");
  expect(existsSync(path(grant))).toBe(false);
});

test("upgrade and restore preserve the saved successor and exactly one remaining grace retry in either order", async () => {
  const client = await registered("Life for iPhone");
  const signed = await signIn(
    client,
    pair(undefined, undefined, PHONE_PROOF),
    CALLBACK,
    PHONE_PROOF
  );
  if (!("refresh_token" in signed)) throw new Error("phone pairing failed");
  const saved = signed.refresh_token;
  const old = "synthetic-previous-refresh";
  const digest = (raw: string) =>
    createHash("sha256").update(raw).digest("hex");
  const started = Date.now();
  const state = readOAuthState();
  const successor = state.refresh[digest(saved)];
  if (!successor) throw new Error("missing saved successor");
  state.refresh[digest(old)] = {
    ...successor,
    uses: 1,
    expires: started + 30_000,
  };
  writeSecret("oauth", JSON.stringify(state));
  const backup = readFileSync(SECRETS.oauth, "utf8");
  const refresh = phoneRefresh(client, started);
  // Every request starts a new issuer. Restore the exact previous-version file between runs.
  for (const savedFirst of [false, true]) {
    writeSecret("oauth", backup);
    const first = await refresh(savedFirst ? saved : old);
    const second = await refresh(savedFirst ? old : saved);
    await refresh(old, 0, 400);
    const retry = savedFirst ? second : first;
    const current = savedFirst ? first : second;
    const renewed = await refresh(retry, 1);
    expect(await refresh(saved, 1)).toBe(current);
    const next = await refresh(current, 1);
    await refresh(saved, 1, 400);
    expect(await refresh(retry, 1)).toBe(renewed);
    revokePairedApp(client, "remove phone", "tap");
    for (const token of [retry, renewed, current, next])
      await refresh(token, 1, 400);
  }
  writeSecret("oauth", backup);
  await phoneRefresh(client, started + 30_001)(old, 0, 400);
  await refresh(saved, 1);
});

test("phone refresh survives lost responses and a failed save until the successor is used", async () => {
  const client = await registered("Life for Android");
  const code = pair(undefined, undefined, PHONE_PROOF);
  const initial = await signIn(client, code, CALLBACK, PHONE_PROOF);
  if (!("refresh_token" in initial)) throw new Error("phone pairing failed");
  const original = initial.refresh_token;
  const started = Date.now();
  const refresh = phoneRefresh(client, started);
  const [first, concurrent] = await Promise.all([
    refresh(original),
    refresh(original),
  ]);
  expect(first).toBe(concurrent);
  expect(first).not.toBe(original);
  // Three replies lost or not saved. Restart with the only token durable on the phone.
  expect(await refresh(original)).toBe(first);
  expect(await refresh(original, 7)).toBe(first);
  await refresh(original, 91, 400);
  const second = await refresh(first, 8);
  await refresh(original, 8, 400);
  expect(await refresh(first, 9)).toBe(second);
  const grants = stateNow().refresh;
  expect(Object.values(grants).filter((r) => r.client === client)).toHaveLength(
    2
  );
  for (const raw of [original, first, second])
    expect(JSON.stringify(grants)).not.toContain(raw);
  revokePairedApp(client, "remove phone", "tap");
  await refresh(first, 9, 400);
  await refresh(second, 9, 400);
});

// Regression case: revoke-paired-app-ends-its-tokens.
test("revoke-paired-app-ends-its-tokens: his revoke ends an app's tokens and its phone's Mac link at once, and nothing of another app's", async () => {
  const phone = await registered("Life for iPhone");
  const other = await registered("ChatGPT");
  const ids = [phoneId("revoked-app"), phoneId("revoked-notifications")];
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, ids)).toBe(true);
  const phoneTokens = await signInTokens(phone, code, CALLBACK, PHONE_PROOF);
  const otherTokens = await signInTokens(other, pair());
  expect(readPairedApps()).toContainEqual({
    lastUsedAt: readPairedApps().find((a) => a.client === phone)?.lastUsedAt,
    client: phone,
    isPhone: true,
    name: "Life for iPhone",
  });

  // Regression case `reminder-lost-phone-kept-holding`: a revoked phone still counted as ringing his reminders.
  recordRinging(phone, { isAllowed: true });
  expect(isPhoneRinging()).toBe(true);
  expect(revokePairedApp(phone, "Revoke my old phone", "tap")).toEqual({
    client: phone,
    forgottenTokens: {},
    name: "Life for iPhone",
    removed: [phone],
    revoked: true,
  });
  expect(isPhoneRinging()).toBe(false);
  // Its access token is refused from the next call, its refresh token never trades again, its phone's link is gone.
  expect(await verify(phoneTokens.access_token)).toMatchObject({
    refusal: "invalid",
  });
  const refreshed = await call(
    "/auth/oauth2/token",
    form({
      client_id: phone,
      grant_type: "refresh_token",
      refresh_token: phoneTokens.refresh_token,
    })
  );
  expect(refreshed.status).toBe(400);
  expect(ids.map(isPairedPhone)).toEqual([false, false]);
  expect(readPairedApps().map((a) => a.client)).not.toContain(phone);
  // Another app stands; revoking an app not paired is refused and changes nothing.
  expect(await verify(otherTokens.access_token)).toMatchObject({
    clientId: other,
  });
  expect(() => revokePairedApp(phone, "again", "tap")).toThrow("no paired app");
  // An unstored metadata client whose refresh token expired is neither listed nor paired.
  await signIn(DESKTOP_DOC, pair(), "http://localhost/callback");
  const expired = clock().getTime() + 91 * DAY;
  expect(isPairedClient(DESKTOP_DOC)).toBe(true);
  expect(isPairedClient(DESKTOP_DOC, expired)).toBe(false);
  expect(readPairedApps(expired).map((a) => a.client)).not.toContain(
    DESKTOP_DOC
  );
});

test("an expired pairing's id loses admission, and a late proof is refused", () => {
  const at = Date.now();
  const id = phoneId("late");
  const code = pair(undefined, at, PHONE_PROOF);
  expect(provePairing(code, [id], () => at + 6 * 60_000)).toBe(false);
  expect(isPairedPhone(id)).toBe(false);
  // Within its five minutes it still binds.
  expect(provePairing(code, [id], () => at + 60_000)).toBe(true);
  expect(isPairedPhone(id)).toBe(true);
  updateOAuthState((s) => ({
    ...s,
    pairing: s.pairing ? { ...s.pairing, expires: at - 1 } : undefined,
  }));
  expect(isPairedPhone(id)).toBe(false);
});

test("refresh_token with the wrong client_id returns invalid_grant without mutating or consuming the valid client's token", async () => {
  const reg = await call("/auth/oauth2/register", {
    body: JSON.stringify({ client_name: "RealApp", redirect_uris: [CALLBACK] }),
    method: "POST",
  });
  const { client_id } = ClientRegistration.parse(await reg.json());
  const tokens = await signInTokens(client_id, pair());
  const key = createHash("sha256").update(tokens.refresh_token).digest("hex");
  const readEntry = () => stateNow().refresh[key];
  const initial = readEntry();
  expect(initial?.client).toBe(client_id);
  expect(initial?.uses).toBeUndefined();

  const refreshAs = (client: string) =>
    call(
      "/auth/oauth2/token",
      form({
        client_id: client,
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      })
    );

  // Repeated wrong-client attempts all fail with 400 invalid_grant and never mutate uses or expires.
  for (const wrong of ["other-client-1", "other-client-2", "other-client-3"]) {
    const bad = await refreshAs(wrong);
    expect([bad.status, await bad.json()]).toEqual([
      400,
      { error: "invalid_grant" },
    ]);
    expect(readEntry()).toEqual(initial);
  }

  // The legitimate client's refresh token still has both of its uses intact.
  expect((await refreshAs(client_id)).status).toBe(200);
  expect((await refreshAs(client_id)).status).toBe(200);
  expect((await refreshAs(client_id)).status).toBe(400);
});

test("hasPairedPhone requires a usable non-agent OAuth refresh for the same phone client", async () => {
  const backup = existsSync(SECRETS.oauth)
    ? readFileSync(SECRETS.oauth, "utf8")
    : null;
  try {
    writeSecret("oauth", `${JSON.stringify({ clients: {}, refresh: {} })}\n`);
    expect(hasPairedPhone()).toBe(false);

    // Proving pairing alone (transport proof) binds the phone id, but setup must not treat pairing as complete yet.
    const code = pair(undefined, undefined, PHONE_PROOF);
    const phone = phoneId("first-run-phone");
    expect(provePairing(code, [phone])).toBe(true);
    expect(isPairedPhone(phone)).toBe(true);
    expect(hasPairedPhone()).toBe(false);

    await signIn(await registered("Browser without phone proof"), pair());
    expect(hasPairedPhone()).toBe(false);
    expect(hasPairedOwnerApp()).toBe(false);

    // An agent sign-in issues an agent-scoped refresh token: still not a paired phone sign-in.
    const agentReg = await call("/auth/oauth2/register", {
      body: JSON.stringify({ client_name: "Agent", redirect_uris: [CALLBACK] }),
      method: "POST",
    });
    const { client_id: agentClient } = ClientRegistration.parse(
      await agentReg.json()
    );
    const agentTokens = await signIn(agentClient, pair("claude"));
    expect(agentTokens).toHaveProperty("refresh_token");
    expect(hasPairedPhone()).toBe(false);

    // Completing non-agent phone OAuth sign-in issues a usable refresh token -> now phonePaired is true.
    const phoneReg = await call("/auth/oauth2/register", {
      body: JSON.stringify({
        client_name: "Life for iPhone",
        redirect_uris: ["http://127.0.0.1/life-app"],
      }),
      method: "POST",
    });
    const { client_id: phoneClient } = ClientRegistration.parse(
      await phoneReg.json()
    );
    const phoneCode = pair(undefined, undefined, PHONE_PROOF);
    expect(provePairing(phoneCode, [phone])).toBe(true);
    const phoneTokens = await signIn(
      phoneClient,
      phoneCode,
      "http://127.0.0.1/life-app",
      PHONE_PROOF
    );
    expect(phoneTokens).toHaveProperty("refresh_token");
    expect(hasPairedPhone()).toBe(true);
    expect(hasPairedOwnerApp()).toBe(true);

    // Expired refresh tokens no longer count as a usable phone pairing.
    expect(hasPairedPhone(Date.now() + 91 * DAY)).toBe(false);
  } finally {
    if (backup !== null) {
      writeSecret("oauth", backup);
    }
  }
});

test("phone-link-oauth-taps: native link redemption authorizes Windows iPhone and Android without Mac-link proof", async () => {
  const before = readSettings();
  const pane = spyOn(macSteps, "openMacSetupStep").mockResolvedValue({
    id: "pair",
    status: "waiting",
  });
  const app = admittedPort(createMcp(life.issuer), verify);
  const redirect = "http://127.0.0.1/life-app";
  const invoke = async (
    access: string,
    name: string,
    args: object
  ): Promise<unknown> => {
    const response = await rpc(
      access,
      "tools/call",
      { arguments: args, name },
      {},
      app
    );
    const parsed = RpcToolCallResult.parse(response.json);
    expect(parsed.result.isError, parsed.result.content[0]?.text).not.toBe(
      true
    );
    return JSON.parse(parsed.result.content[0]?.text ?? "null");
  };
  try {
    // Sequential: each pairing consumes the owner's single live code and mutates the same settings.
    for (const name of ["Life for iPhone on Windows", "Life for Android"]) {
      const client = await registered(name, redirect);
      const endpoints = bound();
      const signed = await signInTokens(
        client,
        pair(undefined, undefined, PHONE_PROOF),
        redirect,
        PHONE_PROOF
      );
      expect(await phoneOf(signed.access_token)).toBe(true);
      expect(stateNow().clients[client]?.phone).toBe(true);
      expect(bound()).toEqual(endpoints);
      expect(readPairedApps().find((a) => a.client === client)?.isPhone).toBe(
        true
      );
      expect(hasPairedPhone()).toBe(true);
      await invoke(signed.access_token, "change_setting", {
        changes: [{ key: "budget.monthlyUsd", value: 60 }],
      });
      await invoke(signed.access_token, "change_design", {
        change: { kind: "resetAll" },
      });
      expectWire(
        "open_mac_setup_step",
        await invoke(signed.access_token, "open_mac_setup_step", {
          step: "pair",
        })
      );
      const old = await registered("Old app");
      await signIn(old, pair());
      await invoke(signed.access_token, "revoke_paired_app", {
        client: old,
        confirmed: true,
      });
      await invoke(signed.access_token, "change_setting", {
        changes: [{ key: "phone.androidSyncOn", value: true }],
      });
      const read = z
        .object({ settings: z.array(z.object({ value: z.unknown() })) })
        .parse(
          await invoke(signed.access_token, "read_settings", {
            key: "phone.androidSyncOn",
          })
        );
      expect(read.settings[0]?.value).toBe(true);
      await invoke(signed.access_token, "change_setting", {
        changes: [{ key: "phone.androidSyncOn", value: false }],
      });
      expect(readSettings().phone?.androidSyncOn).toBe(false);
      const refreshed = AccessToken.parse(
        await (
          await call(
            "/auth/oauth2/token",
            form({
              client_id: client,
              grant_type: "refresh_token",
              refresh_token: signed.refresh_token,
            })
          )
        ).json()
      );
      expect(await phoneOf(refreshed.access_token)).toBe(true);
    }
  } finally {
    pane.mockRestore();
    writeSettings(SETTINGS, before);
  }
});

test("phone-link-oauth-taps: ordinary and agent codes never authorize a phone tap", async () => {
  const app = admittedPort(createMcp(life.issuer), verify);
  for (const agent of [undefined, "worker"]) {
    const client = await registered("External app");
    const code = pair(agent);
    expect(provePairing(code, [phoneId("external-attempt")])).toBe(false);
    const signed = await signInTokens(client, code);
    expect(await phoneOf(signed.access_token)).toBe(false);
    const response = await rpc(
      signed.access_token,
      "tools/call",
      {
        arguments: {
          changes: [{ key: "budget.monthlyUsd", value: 80 }],
          confirmed: true,
        },
        name: "change_setting",
      },
      {},
      app
    );
    expect(RpcToolCallResult.parse(response.json).result.isError).toBe(true);
  }
  const phone = await registered("Known phone");
  await signIn(
    phone,
    pair(undefined, undefined, PHONE_PROOF),
    CALLBACK,
    PHONE_PROOF
  );
  expect(await signIn(phone, pair())).toHaveProperty("page");
});

test("phone-link-oauth-taps: the displayed QR code alone never grants phone authority", async () => {
  const client = await registered("ChatGPT using the displayed code");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(readFileSync(SECRETS.oauth, "utf8")).not.toContain(PHONE_PROOF);
  expect(provePairingWithProof(code, [phoneId("code-only")])).toBe(false);
  expect(provePairing(code, [phoneId("native-before-assistant")])).toBe(true);
  const signed = await signInTokens(client, code);
  expect(await phoneOf(signed.access_token)).toBe(false);
  expect(readPairedApps().find((app) => app.client === client)?.isPhone).toBe(
    false
  );
  const native = await registered("Life with QR proof");
  const next = pair(undefined, undefined, PHONE_PROOF);
  expect(await signIn(native, next, CALLBACK, "x".repeat(43))).toHaveProperty(
    "page"
  );
  const approved = await signInTokens(native, next, CALLBACK, PHONE_PROOF);
  expect(await phoneOf(approved.access_token)).toBe(true);
});

test("onPhonePaired fires immediately after phone token exchange (with hasPairedPhone true) and never for ordinary or agent clients", async () => {
  let pairTriggers = 0;
  let sawPairedPhone = false;
  const issuerWithHook = createIssuer(ORIGIN, RESOURCE, {
    onPhonePaired: () => {
      pairTriggers += 1;
      sawPairedPhone = hasPairedPhone();
    },
  });
  const callHook = async (path: string, init?: RequestInit) =>
    await issuerWithHook.app.request(new Request(`${ORIGIN}${path}`, init));
  const reg = async (name: string) => {
    const res = await callHook("/auth/oauth2/register", {
      body: JSON.stringify({ client_name: name, redirect_uris: [CALLBACK] }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    return ClientRegistration.parse(await res.json()).client_id;
  };
  const exchange = async (
    client: string,
    pairing: string,
    phoneProof?: string
  ) => {
    const verifier = randomBytes(32).toString("base64url");
    const back = await callHook(
      "/auth/oauth2/authorize",
      form({
        ...(phoneProof !== undefined ? { phoneProof } : {}),
        client_id: client,
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
        pairing,
        redirect_uri: CALLBACK,
        resource: RESOURCE,
        response_type: "code",
      })
    );
    const loc = new URL(back.headers.get("location") ?? "");
    return await callHook(
      "/auth/oauth2/token",
      form({
        client_id: client,
        code: loc.searchParams.get("code") ?? "",
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: CALLBACK,
        resource: RESOURCE,
      })
    );
  };

  // Ordinary app and agent app must never fire onPhonePaired.
  const ordinary = await reg("Ordinary App");
  expect((await exchange(ordinary, pair())).status).toBe(200);
  const agentClient = await reg("Agent App");
  expect((await exchange(agentClient, pair("worker"))).status).toBe(200);
  expect(pairTriggers).toBe(0);

  // Native phone pairing fires onPhonePaired immediately after persisting the refresh token.
  const phoneClient = await reg("Life iOS");
  const phoneCode = pair(undefined, undefined, PHONE_PROOF);
  expect((await exchange(phoneClient, phoneCode, PHONE_PROOF)).status).toBe(
    200
  );
  expect(pairTriggers).toBe(1);
  expect(sawPairedPhone).toBe(true);
});

const rotate = (client_id: string, refresh_token: string) =>
  call(
    "/auth/oauth2/token",
    form({ client_id, refresh_token, grant_type: "refresh_token" })
  );

test("a backup's key waits for the phone setup pairs, then for that phone to keep it, and shows when none will", async () => {
  const settingsBefore = readSettings();
  const folder = mkdtempSync(join(LIFE_STATE_DIR, "backup-test-"));
  onTestFinished(() => {
    saidKeySaved();
    rmSync(SECRETS.backupKey, { force: true });
    rmSync(folder, { recursive: true, force: true });
    writeSettings(SETTINGS, settingsBefore);
  });
  // No phone of another test's still waits for a key.
  updateOAuthState((state) => ({ ...state, clients: {}, refresh: {} }));
  setSettings({ backup: null });
  startBackup(folder, "terminal", true);
  expect(isKeyWaitingForPairing()).toBe(true);
  expect(mustSetupShowKey()).toBe(false);
  // Setup already ended on Windows, "Pair later": this backup landed after, and no phone is coming.
  writeSetupCursor("done", folder);
  expect(mustSetupShowKey(folder)).toBe(true);

  // Another app paired meanwhile keeps nothing.
  const other = await registered("Ordinary");
  await signIn(other, pair(), CALLBACK);
  expect(isKeyWaitingForPairing()).toBe(true);

  const phone = await registered("Phone");
  const code = pair(undefined, undefined, PHONE_PROOF);
  await signIn(phone, code, CALLBACK, PHONE_PROOF);
  expect(isKeyWaitingForPairing()).toBe(false);
  expect(isPhoneDueRecoveryKey()).toBe(true);
  expect(mustSetupShowKey()).toBe(false);

  // A phone that will never take it, as one paired before phones kept it.
  recordRecoveryKeyKept(phone);
  expect(mustSetupShowKey()).toBe(true);
  saidKeySaved();
  expect(mustSetupShowKey()).toBe(false);
});

test("Mac proof is distinct, never brings voice or a phone, replaces only its own client and stays out of moves", async () => {
  const phone = await registered("Phone");
  const endpoint = phoneId("phone-endpoint");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [endpoint])).toBe(true);
  const signed = await signIn(phone, code, CALLBACK, PHONE_PROOF);
  if (!("access_token" in signed)) throw new Error("phone pairing failed");
  const settingsBefore = readSettings();
  const folder = mkdtempSync(join(LIFE_STATE_DIR, "backup-test-"));
  const register = spyOn(
    voice,
    "registerVoiceLiveActivityToken"
  ).mockResolvedValue(false);
  const clear = spyOn(voice, "clearVoiceLiveActivityTokens").mockResolvedValue(
    false
  );
  onTestFinished(() => {
    register.mockRestore();
    clear.mockRestore();
    forgetRingingPhone(phone);
    saidKeySaved();
    rmSync(SECRETS.backupKey, { force: true });
    rmSync(folder, { recursive: true, force: true });
    writeSettings(SETTINGS, settingsBefore);
  });
  setSettings({ backup: null });
  startBackup(folder);
  expect(isBackupKeyUnsaved()).toBe(true);
  recordRinging(phone, { isAllowed: true, pushToken: "synthetic-phone-token" });
  // Compare synthetic host state apart from the activity and change logs, including setup, settings, install proof, reminder tokens,
  // backup delivery and agent-service files. OAuth also holds the changing Mac client, so isolate the phone below.
  const snapshot = () => {
    const files = readdirSync(LIFE_STATE_DIR, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((f) => f.isFile() && f.parentPath !== LOG_DIR)
      .map((f) => join(f.parentPath, f.name))
      .filter(
        (path) =>
          path !== OWNER_CHANGES &&
          path !== SECRETS.oauth &&
          path !== SECRETS.oauthPending
      )
      .sort();

    const s = readOAuthState();
    return [
      Object.fromEntries(
        files.map((path) => [
          path,
          createHash("sha256").update(readFileSync(path)).digest("hex"),
        ])
      ),
      isSetUp(),
      isBackupKeyUnsaved(),
      isPhoneRinging(),
      register.mock.calls.length,
      clear.mock.calls.length,
      s.clients[phone],
      s.phoneIds,
      Object.entries(s.refresh).filter(([, r]) => r.client === phone),
      s.grants?.[phone],
      hasPairedPhone(),
    ];
  };
  const before = snapshot();
  const id = phoneId("mac-endpoint");
  const connect = async () => {
    const client = await registered("Desktop");
    const link = new URL(
      mintMacAppLink(ORIGIN, { mac: phoneId("host"), relay: ORIGIN })
    );
    expect([...link.searchParams.keys()].sort()).toEqual([
      "code",
      "life",
      "mac",
      "macAppProof",
      "relay",
    ]);
    const proof = link.searchParams.get("macAppProof") ?? "";
    const pairing = link.searchParams.get("code") ?? "";
    expect(() =>
      pair("worker", undefined, undefined, undefined, proof)
    ).toThrow();
    expect(
      provePairingWithProof(pairing, [endpoint], undefined, undefined, proof)
    ).toBe(false);
    expect(provePairingWithProof(pairing, [id], undefined, proof)).toBe(false);
    expect(
      provePairingWithProof(pairing, [id], undefined, undefined, proof)
    ).toBe(true);
    expect(isPairedPhone(id)).toBe(false);
    for (const [a, b] of [
      [proof, undefined],
      [undefined, undefined],
      [PHONE_PROOF, proof],
      [undefined, PHONE_PROOF],
    ]) {
      expect(
        (await authorize(client, pairing, CALLBACK, a, b)).back.status
      ).toBe(200);
    }
    const result = await signIn(client, pairing, CALLBACK, undefined, proof);
    if (!("access_token" in result)) throw new Error("Mac pairing failed");
    // One use: the same link again gets nothing.
    expect(
      provePairingWithProof(pairing, [id], undefined, undefined, proof)
    ).toBe(false);
    expect(
      (await authorize(client, pairing, CALLBACK, undefined, proof)).back.status
    ).toBe(200);
    expect(await verify(result.access_token)).toMatchObject({
      clientId: client,
      extra: { macApp: true },
    });
    return { client, ...result };
  };
  const old = await connect();
  const mac = await connect();
  // Five minutes: a late link gets nothing.
  const late = new URL(
    mintMacAppLink(ORIGIN, { mac: phoneId("host"), relay: ORIGIN })
  ).searchParams;
  const proveAt = (now: number) =>
    provePairingWithProof(
      late.get("code") ?? "",
      [id],
      () => now,
      undefined,
      late.get("macAppProof") ?? ""
    );
  expect(proveAt(clock().getTime() + 6 * MIN)).toBe(false);
  expect(proveAt(clock().getTime())).toBe(true);
  expect(snapshot()).toEqual(before);
  const action = await rpc(
    mac.access_token,
    "tools/call",
    {
      name: "mint_pairing_code",
      arguments: {},
    },
    {},
    admittedPort(createMcp(life.issuer), verify)
  );
  expect(action.json).toMatchObject({ result: { isError: false } });
  expect(snapshot()).toEqual(before);
  expect((await rotate(old.client, old.refresh_token)).status).toBe(400);
  expect(await verify(old.access_token)).toHaveProperty("refusal");
  const next = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(next, [id])).toBe(false);
  expect(
    (await authorize(mac.client, next, CALLBACK, PHONE_PROOF)).back.status
  ).toBe(200);
  expect(
    (await authorize(phone, next, CALLBACK, undefined, PHONE_PROOF)).back.status
  ).toBe(200);
  const move = exportMoveOAuthHandoff();
  expect(move.clients[mac.client]).toBeUndefined();
  expect(Object.values(move.refresh).some((r) => r.client === mac.client)).toBe(
    false
  );
  expect(
    mergeMoveOAuthHandoff({
      clients: { foreign: { name: "Other", redirects: [], macApp: true } },
      refresh: {
        a: { client: "foreign", expires: Date.now() + DAY },
        b: { client: mac.client, expires: Date.now() + DAY },
        c: { client: "other", macApp: true, expires: Date.now() + DAY },
      },
    })
  ).toEqual({ clientsMerged: 0, refreshMerged: 0 });
  expect((await rotate(mac.client, mac.refresh_token)).status).toBe(200);
  const original = readOAuthState();
  updateOAuthState((s) => ({
    ...s,
    refresh: Object.fromEntries(
      Object.entries(s.refresh).filter(([, r]) => r.client === mac.client)
    ),
  }));
  expect(hasPairedPhone()).toBe(false);
  expect(
    await adminRunProblem({
      hasPhone: hasPairedPhone,
      isOffered: true,
      pamDir: folder,
      groups: () => Promise.resolve("admin"),
    })
  ).toContain("no phone");
  expect(
    await requestOwnerFaceId(
      { why: "Confirm" },
      {
        askedVia: { via: "connector", why: "test" },
        can: { word: "his" },
        ownsFaceIdRequest: () => true,
        submitFaceIdRequest: () => {
          throw new Error("Mac alone cannot start a check");
        },
      }
    )
  ).toMatchObject({ status: "unavailable" });
  expect(await verify(mac.access_token)).toMatchObject({
    extra: { macApp: true },
  });
  updateOAuthState((s) => ({
    ...s,
    clients: { ...s.clients, [mac.client]: { name: "Other", redirects: [] } },
  }));
  expect(await verify(mac.access_token)).toHaveProperty("refusal");
  updateOAuthState(() => original);
  revokePairedApp(mac.client, "remove desktop", "tap");
  expect(await verify(mac.access_token)).toHaveProperty("refusal");
  expect((await rotate(mac.client, mac.refresh_token)).status).toBe(400);
  expect(snapshot()).toEqual(before);
  expect(await verify(signed.access_token)).toMatchObject({
    extra: { phone: true },
  });
});

test("re-pairing the same phone ends its previous client, even for an unmarked refresh", async () => {
  const id = phoneId("same-phone");
  const connect = async () => {
    const client = await registered("Phone");
    const code = pair(undefined, undefined, PHONE_PROOF);
    expect(provePairing(code, [id])).toBe(true);
    const result = await signIn(client, code, CALLBACK, PHONE_PROOF);
    if (!("refresh_token" in result)) throw new Error("phone pairing failed");
    return { client, ...result };
  };
  const first = await connect();
  updateOAuthState((s) => {
    delete s.grants?.[first.client];
    for (const r of Object.values(s.refresh))
      if (r.client === first.client) delete r.pairingId;
    return s;
  });
  const response = await rotate(first.client, first.refresh_token);
  expect(response.status).toBe(200);
  const live = z
    .object({ access_token: z.string(), refresh_token: z.string() })
    .parse(await response.json());
  expect(await phoneOf(live.access_token)).toBe(true);
  const second = await connect();
  expect(await verify(live.access_token)).toHaveProperty("refusal");
  expect((await rotate(first.client, live.refresh_token)).status).toBe(400);
  expect(await phoneOf(second.access_token)).toBe(true);
});

function isolateDocumentPairings() {
  const saved = readOAuthState();
  onTestFinished(() => updateOAuthState(() => saved));
  if (isPairedClient(DOC)) revokePairedApp(DOC, "reset test fixture", "tap");
}

test("metadata installs keep independent grants until their shared client is revoked", async () => {
  isolateDocumentPairings();
  const laptop = await signIn(DOC, pair("laptop"));
  const mini = await signIn(DOC, pair("mini"));
  if (!("refresh_token" in laptop && "refresh_token" in mini))
    throw new Error("missing grant");
  expect(await verify(laptop.access_token)).toMatchObject({
    extra: { agent: "laptop" },
  });
  expect(await verify(mini.access_token)).toMatchObject({
    extra: { agent: "mini" },
  });
  // After both code windows close, only each installation's own refresh can prove it.
  updateOAuthState((s) => {
    for (const grant of Object.values(s.grants ?? {}))
      if (grant.client === DOC) grant.codeExpires = 0;
    return s;
  });
  const rotated = z
    .object({ access_token: z.string(), refresh_token: z.string() })
    .parse(await (await rotate(DOC, laptop.refresh_token)).json());
  expect(await verify(rotated.access_token)).toMatchObject({
    extra: { agent: "laptop" },
  });
  const clients = readPairedApps().filter((a) => a.client === DOC);
  expect(clients).toHaveLength(1);
  expect(clients[0]?.agent).toBe("laptop, mini");
  expect(readConnectedApps().some((a) => a.client === DOC)).toBe(false);
  revokePairedApp(DOC, "remove all installations", "tap");
  for (const tokens of [laptop, rotated, mini]) {
    expect(await verify(tokens.access_token)).toHaveProperty("refusal");
    expect((await rotate(DOC, tokens.refresh_token)).status).toBe(400);
  }
});

test("a metadata agent cannot hide ordinary access under the same URL", async () => {
  isolateDocumentPairings();
  const agent = await signIn(DOC, pair("worker"));
  const app = await signIn(DOC, pair());
  const second = await signIn(DOC, pair());
  if (
    !(
      "refresh_token" in app &&
      "refresh_token" in agent &&
      "refresh_token" in second
    )
  )
    throw new Error("missing grant");
  expect((await rotate(DOC, app.refresh_token)).status).toBe(200);
  const connected = () => readConnectedApps().filter((a) => a.client === DOC);
  expect(connected()).toHaveLength(1);
  expect(
    readPairedApps()
      .filter((a) => a.client === DOC)
      .map((a) => a.agent)
  ).toEqual([undefined]);
  revokePairedApp(DOC, "disconnect shared URL", "tap");
  expect(connected()).toEqual([]);
  expect(await verify(agent.access_token)).toHaveProperty("refusal");
  expect(await verify(app.access_token)).toHaveProperty("refusal");
  expect(await verify(second.access_token)).toHaveProperty("refusal");
});

test("revoking while signing a code or refresh cannot resurrect a metadata client, even after another pairing", async () => {
  for (const refresh of [true, false]) {
    const initial = await signIn(DOC, pair());
    if (!("refresh_token" in initial)) throw new Error("missing grant");
    let interrupted = false;
    const spy = spyOn(SignJWT.prototype, "sign").mockImplementationOnce(
      async function interrupt(
        this: SignJWT,
        ...args: Parameters<SignJWT["sign"]>
      ) {
        spy.mockRestore();
        interrupted = true;
        revokePairedApp(DOC, "remove app", "tap");
        await authorize(DOC, pair());
        return await this.sign(...args);
      }
    );
    try {
      const result: unknown = refresh
        ? await (await rotate(DOC, initial.refresh_token)).json()
        : await signIn(DOC, pair());
      expect(result).toMatchObject({ error: "invalid_grant" });
      expect(interrupted).toBe(true);
      expect(await verify(initial.access_token)).toHaveProperty("refusal");
      expect(
        Object.values(readOAuthState().refresh).some((r) => r.client === DOC)
      ).toBe(false);
    } finally {
      spy.mockRestore();
    }
  }
});

test("upgraded duplicate phone registrations lose both grants on revoke or re-pair, leaving another phone alone", async () => {
  const shared = phoneId("duplicate");
  const separate = phoneId("independent");
  const saved = readOAuthState();
  const device = (endpoint: string) => ({
    name: "Phone",
    redirects: [CALLBACK],
    phoneIds: [endpoint],
  });
  const grant = (client: string) => ({ client, expires: Date.now() + DAY });
  const fixture = {
    ...saved,
    clients: {
      first: device(shared),
      second: device(shared),
      other: device(separate),
    },
    phoneIds: [shared, separate],
    refresh: {
      first: grant("first"),
      second: grant("second"),
      other: grant("other"),
    },
    grants: undefined,
    pairing: undefined,
  };
  const check = () => {
    const state = readOAuthState();
    expect(state.clients.first).toBeUndefined();
    expect(state.clients.second).toBeUndefined();
    expect(state.refresh.first).toBeUndefined();
    expect(state.refresh.second).toBeUndefined();
    expect(state.clients.other).toEqual(fixture.clients.other);
    expect(state.refresh.other).toEqual(fixture.refresh.other);
    expect(isPairedPhone(separate)).toBe(true);
  };
  try {
    updateOAuthState(() => fixture);
    const pending = pair(undefined, undefined, PHONE_PROOF);
    expect(provePairing(pending, [shared])).toBe(true);
    revokePairedApp("second", "remove duplicate", "tap");
    check();
    expect(isPairedPhone(shared)).toBe(false);
    expect(readOAuthState().pairing).toBeUndefined();
    updateOAuthState(() => fixture);
    const client = await registered("New phone");
    const code = pair(undefined, undefined, PHONE_PROOF);
    expect(provePairing(code, [shared])).toBe(true);
    expect(await signIn(client, code, CALLBACK, PHONE_PROOF)).toHaveProperty(
      "access_token"
    );
    check();
    expect(readOAuthState().clients[client]?.phoneIds).toEqual([shared]);
    expect(isPairedPhone(shared)).toBe(true);
  } finally {
    updateOAuthState(() => saved);
  }
});

test("expiry during OAuth lock contention refuses both endpoint proof and authorization", async () => {
  let at = Date.now();
  const now = () => at;
  const issuer = createIssuer(ORIGIN, RESOURCE, {
    now,
    fetchDoc: oauthFetchDoc,
  });
  const code = pair(undefined, at, PHONE_PROOF);
  const lock = `${SECRETS.oauth}.lock`;
  // Advance the issuer clock and release the real lock only when its contender starts waiting.
  const contend = async (run: () => Promise<boolean> | boolean) => {
    const owner = takeOwned(lock);
    if (owner === null) throw new Error("could not hold test lock");
    const start = at;
    const wait = spyOn(Atomics, "wait").mockImplementationOnce(() => {
      at += 6 * 60_000;
      releasePath(lock, owner);
      return "timed-out" as const;
    });
    try {
      const accepted = await run();
      expect(wait).toHaveBeenCalled();
      expect(accepted).toBe(false);
    } finally {
      wait.mockRestore();
      releasePath(lock, owner);
      at = start;
    }
  };
  await contend(() => provePairing(code, [phoneId("late-proof")], now));
  await contend(
    async () =>
      (
        await issuer.app.request(
          "/auth/oauth2/authorize",
          form({
            client_id: DOC,
            code_challenge: "v".repeat(43),
            code_challenge_method: "S256",
            redirect_uri: CALLBACK,
            resource: RESOURCE,
            response_type: "code",
            pairing: code,
          })
        )
      ).status === 302
  );
  expect(readOAuthState().pairing?.prover).toBeUndefined();
});

test("keep-phone-pairing guard: real removal refuses access, refresh and link at once and stays refused after 20 retries", async () => {
  const client = await registered("Guard Phone");
  const id = phoneId("guard-removed");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [id])).toBe(true);
  const tokens = await signIn(client, code, CALLBACK, PHONE_PROOF);
  if (!("refresh_token" in tokens)) throw new Error("phone pairing failed");
  revokePairedApp(client, "remove guard phone", "tap");
  expect(isPairedPhone(id)).toBe(false);
  expect(await verify(tokens.access_token)).toMatchObject({
    refusal: "invalid",
  });
  for (let i = 0; i < 20; i += 1) {
    const res = await rotate(client, tokens.refresh_token);
    expect(res.status).toBe(400);
    expect(await verify(tokens.access_token)).toMatchObject({
      refusal: "invalid",
    });
    expect(isPairedPhone(id)).toBe(false);
  }
});

test("keep-phone-pairing guard: empty list refuses then real list returns and same phone token works", async () => {
  const client = await registered("Guard Recover Phone");
  const id = phoneId("guard-recover");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [id])).toBe(true);
  const tokens = await signIn(client, code, CALLBACK, PHONE_PROOF);
  if (!("refresh_token" in tokens)) throw new Error("phone pairing failed");
  const realFile = readFileSync(SECRETS.oauth, "utf8");
  try {
    writeSecret("oauth", `${JSON.stringify({ clients: {}, refresh: {} })}\n`);
    expect(isPairedPhone(id)).toBe(false);
    expect(await verify(tokens.access_token)).toMatchObject({
      refusal: "invalid",
    });
    expect((await rotate(client, tokens.refresh_token)).status).toBe(400);
  } finally {
    writeSecret("oauth", realFile);
  }
  expect(isPairedPhone(id)).toBe(true);
  expect(await verify(tokens.access_token)).toMatchObject({ clientId: client });
  expect((await rotate(client, tokens.refresh_token)).status).toBe(200);
});

test("keep-phone-pairing guard: older sign-in file refuses and stays byte-identical after 20 retries, newer file restored works", async () => {
  const client = await registered("Guard Restore Phone");
  const id = phoneId("guard-restore");
  const code = pair(undefined, undefined, PHONE_PROOF);
  expect(provePairing(code, [id])).toBe(true);
  const first = await signIn(client, code, CALLBACK, PHONE_PROOF);
  if (!("refresh_token" in first)) throw new Error("phone pairing failed");
  const olderFile = readFileSync(SECRETS.oauth, "utf8");
  const rotated = z
    .object({ access_token: z.string(), refresh_token: z.string() })
    .parse(await (await rotate(client, first.refresh_token)).json());
  const newerFile = readFileSync(SECRETS.oauth, "utf8");
  try {
    writeSecret("oauth", olderFile);
    for (let i = 0; i < 20; i += 1) {
      expect((await rotate(client, rotated.refresh_token)).status).toBe(400);
    }
    expect(readFileSync(SECRETS.oauth, "utf8")).toBe(olderFile);
  } finally {
    writeSecret("oauth", newerFile);
  }
  expect((await rotate(client, rotated.refresh_token)).status).toBe(200);
});

test("assistant pairing page loads fonts from Life itself, never Google Fonts, with strict CSP", async () => {
  const client = await registered("Assistant Fonts Check");
  const query = new URLSearchParams({
    client_id: client,
    code_challenge: "v".repeat(43),
    code_challenge_method: "S256",
    redirect_uri: CALLBACK,
    resource: RESOURCE,
    response_type: "code",
  });
  const pageRes = await call(`/auth/oauth2/authorize?${query}`);
  expect(pageRes.status).toBe(200);
  const csp = pageRes.headers.get("content-security-policy") ?? "";
  expect(csp).toContain("style-src 'self'");
  expect(csp).toContain("font-src 'self'");
  expect(csp).not.toContain("fonts.googleapis.com");
  expect(csp).not.toContain("fonts.gstatic.com");
  const html = await pageRes.text();
  expect(html).not.toContain("fonts.googleapis.com");
  expect(html).not.toContain("fonts.gstatic.com");

  const cssRes = await call("/auth/page.css");
  expect(cssRes.status).toBe(200);
  const css = await cssRes.text();
  expect(css).not.toContain("fonts.googleapis.com");
  expect(css).not.toContain("fonts.gstatic.com");
  expect(css).toContain('url("/auth/DMSans.ttf")');

  const fontRes = await call("/auth/DMSans.ttf");
  expect(fontRes.status).toBe(200);
  expect(fontRes.headers.get("content-type")).toBe("font/ttf");
  expect((await fontRes.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
});

test("assistant pairing page lists derived powers and owner-only limits", async () => {
  const client = await registered("Claude");
  const query = new URLSearchParams({
    client_id: client,
    code_challenge: "v".repeat(43),
    code_challenge_method: "S256",
    redirect_uri: CALLBACK,
    resource: RESOURCE,
    response_type: "code",
  });
  const res = await call(`/auth/oauth2/authorize?${query}`);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain("Connect Claude to Life?");
  expect(html).toContain("Claude can");
  expect(html).toContain("Read your memory");
  expect(html).toContain("Change things");
  expect(html).toContain("Act for you");
  expect(html).toContain("Only you can, in the Life app");
  expect(html).toContain("Delete memories, turn plugins on");
  expect(html).toContain("Code from Life, in Connected apps");
  expect(html).toContain("You go back to");
});
