import { createHash, createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crypto as acmeCrypto, Client, directory } from "acme-client";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { clock } from "../../core/clock";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import { readSettings, setSettings } from "../../core/settings";
import { isHis, type Verify } from "./auth";
import { LOCAL_PORT, text } from "./http";
import { localKey } from "./local-key";
import {
  acmeAnswers,
  macLinkAddress,
  macLinkEndpoint,
  RELAY,
  WEB_RELAY_ID,
} from "./mac-link";

// The web address: `https://<name>.hostedbyme.app`, this install's own public address for Claude.ai and ChatGPT, with
// nothing to set up. The Mac signs up with the web relay (`apps/web-relay`) over the Mac link, once the paired phone
// proved the install (`POST /web-address/proof`, App Attest); it then holds its own Let's Encrypt certificate, so TLS
// ends here: the relay only passes bytes it cannot read. The address becomes the connector's origin only when none is
// set (his own `life.ericedouard.com` or a tunnel stays).
//
// Privacy:
// - The web relay (`relay.hostedbyme.app`, over iroh): this Mac's id, its ACME account URL, its name, and the phone's
//   App Attest proof (Apple's certificate for the phone app's key: no person, no device name). Never content.
// - Let's Encrypt (`acme-v02.api.letsencrypt.org`, through acme-client): the address, for its certificate, every 60
//   days; the certificate is public in Certificate Transparency logs, like every certificate.
// - Cert Spotter (`api.certspotter.com`): the address, once a day, to find certificates for it not made by this Mac.
// Off: `connector: false` in settings stops the gateway, and with it all three.

const DIR = SECRET_DIRS.webAddress;
const ACCOUNT_KEY = join(DIR, "account.key");
const TLS_KEY = join(DIR, "tls.key");
const CERT = join(DIR, "cert.pem");
const STATE = join(DIR, "state.json");
const SIGNUP_ALPN = [...Buffer.from("life/signup/1")];
const DAY_MS = 86_400_000;
/** Within this of its end, the certificate is a warning in the status. */
const WARN_MS = 10 * DAY_MS;
const ANSWER_BYTES = 16 * 1024;
const CERT_SPOTTER = "https://api.certspotter.com/v1/issuances";

const Proof = z
  .object({
    attestation: z.string().max(16_384),
    challenge: z.string().max(64),
    keyId: z.string().max(64),
  })
  .strict();
export type Proof = z.infer<typeof Proof>;

const State = z.object({
  accountUri: z.string().optional(),
  /** `<name>.hostedbyme.app`, once the relay gave it. */
  address: z.string().optional(),
  /** His own domain, once the relay routes it (`own-domain`): on the same certificate. */
  domain: z.string().optional(),
  /** The name he picked at setup; without one, the relay picks. */
  pick: z.string().optional(),
  proof: Proof.optional(),
  /** The relay's last refusal of a sign-up, for the status. */
  refused: z.string().optional(),
  /** Certificate Transparency entries for his names whose key isn't this Mac's (Cert Spotter ids). */
  strangers: z.array(z.string()).optional(),
});
type State = z.infer<typeof State>;

const readState = (): State =>
  existsSync(STATE) ? State.parse(JSON.parse(readFileSync(STATE, "utf8"))) : {};
const writeState = (next: State) =>
  writePrivate(STATE, JSON.stringify(next, null, 2));

/** A PEM key in `path`, made once. */
async function keyIn(path: string) {
  if (!existsSync(path)) {
    writePrivate(path, (await acmeCrypto.createPrivateEcdsaKey()).toString());
  }
  return readFileSync(path, "utf8");
}

const acmeClient = async () =>
  new Client({
    accountKey: await keyIn(ACCOUNT_KEY),
    directoryUrl: directory.letsencrypt.production,
  });

/** This Mac's Let's Encrypt account, made once: the relay's CAA record names it, so only it can get the address's certificate. */
async function accountUriOf(state: State) {
  if (state.accountUri) {
    return state.accountUri;
  }
  const client = await acmeClient();
  await client.createAccount({ termsOfServiceAgreed: true });
  const accountUri = client.getAccountUrl();
  writeState({ ...readState(), accountUri });
  return accountUri;
}

/** One request to the web relay on `life/signup/1`, its one JSON answer. */
export async function askRelay(
  request: object
): Promise<Record<string, unknown>> {
  const { EndpointAddr, EndpointId } = await import("@number0/iroh");
  const endpoint = await macLinkEndpoint();
  const connection = await endpoint.connect(
    new EndpointAddr(EndpointId.fromString(WEB_RELAY_ID), RELAY),
    SIGNUP_ALPN
  );
  try {
    const { recv, send } = await connection.openBi();
    await send.writeAll([...Buffer.from(JSON.stringify(request))]);
    await send.finish();
    return JSON.parse(
      Buffer.from(await recv.readToEnd(ANSWER_BYTES)).toString("utf8")
    );
  } finally {
    connection.close(0n, []);
  }
}

/** What the phone needs to prove this install (an empty `POST /web-address/proof`), or the address once there is one. */
export async function proofRequest() {
  const state = readState();
  if (state.address) {
    return { done: `https://${state.address}` };
  }
  const answer = await askRelay({ op: "challenge" });
  if (typeof answer.challenge !== "string") {
    throw new Error(`the web relay refused: ${answer.error}`);
  }
  return {
    accountUri: await accountUriOf(state),
    challenge: answer.challenge,
    macId: (await macLinkAddress()).mac,
  };
}

/** The phone's proof, kept, then the sign-up tried. */
export async function receiveProof(raw: unknown) {
  writeState({ ...readState(), proof: Proof.parse(raw) });
  return await signUp();
}

/** His pick at setup (none: the relay picks), kept, then the sign-up tried if the phone already proved the install. */
async function pickName(name: string | undefined) {
  const state = readState();
  if (state.address) {
    throw new Error(`this Mac already has ${state.address}`);
  }
  writeState({ ...state, pick: name });
  return state.proof ? await signUp() : { waiting: "the phone's proof" };
}

/** Setup's asks (`bun life web-address …`, through the local port): a name's check, his pick, his own domain. */
const SetupAsk = z.discriminatedUnion("op", [
  z.object({ name: z.string().max(64), op: z.literal("check") }),
  z.object({ name: z.string().max(64).optional(), op: z.literal("pick") }),
  z.object({ domain: z.string().max(253), op: z.literal("own-domain") }),
]);

/** One setup ask: `check` answers as the relay does (`free`, `taken` with suggestions, `retired`, `blocked`, `malformed`). */
export async function answerSetupAsk(raw: unknown) {
  const ask = SetupAsk.parse(raw);
  switch (ask.op) {
    case "check":
      return await askRelay({ name: ask.name, op: "check" });
    case "pick":
      return await pickName(ask.name);
    default:
      return { domain: await addOwnDomain(ask.domain) };
  }
}

/** The sign-up with the kept proof, then the certificate; a refused proof is dropped, so the phone's next open sends a fresh one. */
async function signUp() {
  const state = readState();
  if (!state.proof) {
    return { waiting: "the phone's proof" };
  }
  const answer = await askRelay({
    accountUri: await accountUriOf(state),
    op: "signup",
    ...state.proof,
    ...(state.pick ? { name: state.pick } : {}),
  });
  if (typeof answer.address !== "string") {
    writeState({
      ...readState(),
      proof: undefined,
      refused: String(answer.error),
    });
    return { refused: String(answer.error) };
  }
  writeState({
    ...readState(),
    address: answer.address,
    proof: undefined,
    refused: undefined,
  });
  await renew();
  return { done: `https://${answer.address}` };
}

/** His own domain on the relay (its CNAME and `_hostedbyme` TXT record already set), then on the certificate. */
async function addOwnDomain(domain: string) {
  const answer = await askRelay({ domain, op: "own-domain" });
  if (typeof answer.domain !== "string") {
    throw new Error(String(answer.error));
  }
  writeState({ ...readState(), domain: answer.domain });
  await renew();
  return answer.domain;
}

/** A new certificate for his names over HTTP-01 (the relay asks the Mac link for each token), then served. */
async function renew() {
  const { address, domain } = readState();
  if (!address) {
    return;
  }
  const [, csr] = await acmeCrypto.createCsr(
    { altNames: domain ? [address, domain] : [address], commonName: address },
    await keyIn(TLS_KEY)
  );
  const cert = await (await acmeClient()).auto({
    challengeCreateFn: (_authz, challenge, keyAuthorization) => {
      acmeAnswers.set(challenge.token, keyAuthorization);
      return Promise.resolve();
    },
    challengePriority: ["http-01"],
    challengeRemoveFn: (_authz, challenge) => {
      acmeAnswers.delete(challenge.token);
      return Promise.resolve();
    },
    csr,
    // The relay answers on 80 only through this Mac: acme-client's own pre-check would ask the public internet first.
    skipChallengeVerification: true,
    termsOfServiceAgreed: true,
  });
  writePrivate(CERT, cert);
  served?.(tlsOf());
  takeAsOrigin(`https://${address}`);
}

const tlsOf = () => ({
  cert: readFileSync(CERT, "utf8"),
  key: readFileSync(TLS_KEY, "utf8"),
});

/**
 * The origin to write, given the connector's setting now: the address only when none is set. Never his own origin
 * (`life.ericedouard.com`: a new one changes the issuer and signs everything out) nor a tunnel's, nor when it is off.
 */
export const originToWriteOf = (
  connector: false | { origin: string } | undefined,
  origin: string
) => (connector === undefined ? origin : null);

function takeAsOrigin(origin: string) {
  const next = originToWriteOf(readSettings().connector, origin);
  if (!next) {
    return;
  }
  setSettings({ connector: { origin: next } });
  // ponytail: the connector's issuer is read at the gateway's start; its host restarts it (`supervisedOf`) in seconds.
  console.log(`Life: the connector is now at ${next}; the gateway restarts`);
  setTimeout(() => process.exit(0), 1000);
}

/** Whether the certificate is due again (two thirds of its life past), or a warning (under `WARN_MS` left). */
export function certificateStateOf(
  { notAfter, notBefore }: { notAfter: Date; notBefore: Date },
  now = clock()
) {
  const life = notAfter.getTime() - notBefore.getTime();
  return {
    isDue: now.getTime() >= notBefore.getTime() + (life * 2) / 3,
    isEnding: notAfter.getTime() - now.getTime() < WARN_MS,
  };
}

/** The SHA-256 of a PEM key's public half, as Cert Spotter writes `pubkey_sha256`. */
export const publicKeyShaOf = (keyPem: string) =>
  createHash("sha256")
    .update(createPublicKey(keyPem).export({ format: "der", type: "spki" }))
    .digest("hex");

/** The Cert Spotter issuances whose key isn't this Mac's: someone else got a certificate for its names. */
export const strangersOf = (
  issuances: { id: string; pubkey_sha256: string }[],
  ours: string
) => issuances.filter((i) => i.pubkey_sha256 !== ours).map((i) => i.id);

async function watchTransparency() {
  const { address, domain } = readState();
  const ours = publicKeyShaOf(await keyIn(TLS_KEY));
  const strangers: string[] = [];
  for (const name of [address, domain].filter(Boolean) as string[]) {
    // biome-ignore lint/performance/noAwaitInLoops: one or two names, once a day
    const res = await fetch(`${CERT_SPOTTER}?domain=${name}`);
    if (res.ok) {
      strangers.push(...strangersOf(await res.json(), ours));
    }
  }
  if (strangers.length > 0) {
    console.error(
      `Life: a certificate for this Mac's web address was made by someone else: ${strangers.join(", ")}`
    );
  }
  writeState({ ...readState(), strangers });
}

/** Once a day: renew when due, then the transparency watch. */
async function daily() {
  if (!(readState().address && existsSync(CERT))) {
    return;
  }
  const info = acmeCrypto.readCertificateInfo(readFileSync(CERT, "utf8"));
  if (certificateStateOf(info).isDue) {
    await renew();
  }
  await watchTransparency();
}

let served: ((tls: { cert: string; key: string }) => void) | undefined;

/**
 * The web address's TLS end on `WEB_PORT`: `serve` listens with a certificate (again after each renewal), and the daily
 * renewal and watch start. Before any certificate, nothing listens.
 */
export function startWebAddress(
  serve: (tls: { cert: string; key: string }) => void
) {
  served = serve;
  if (existsSync(CERT)) {
    serve(tlsOf());
  }
  const tick = () =>
    daily().catch((e: Error) =>
      console.error(`Life: the web address's daily check failed: ${e.message}`)
    );
  tick();
  setInterval(tick, DAY_MS).unref();
}

/** What `bun life web-address status` prints. */
export function webAddressStatus() {
  const state = readState();
  const info = existsSync(CERT)
    ? acmeCrypto.readCertificateInfo(readFileSync(CERT, "utf8"))
    : undefined;
  return {
    address: state.address ? `https://${state.address}` : null,
    domain: state.domain ?? null,
    expires: info?.notAfter.toISOString() ?? null,
    isEnding: info ? certificateStateOf(info).isEnding : false,
    pick: state.pick ?? null,
    proof: state.proof ? "waiting" : null,
    refused: state.refused ?? null,
    strangers: state.strangers ?? [],
  };
}

/**
 * `POST /web-address/proof`, his app's token only: an empty body answers what the phone needs to prove the install (or
 * `done` with the address); a body is its App Attest proof, kept, and the sign-up tried. The phone sends it after
 * pairing and each time it opens until `done`.
 */
export function webAddressRoutes(verify: Verify) {
  return new Hono().post(
    "/web-address/proof",
    bodyLimit({ maxSize: 32 * 1024, onError: () => text("too large", 413) }),
    async (c) => {
      const refused = await isHis(verify, c.req.header("authorization"));
      if (refused) {
        return refused;
      }
      const body = await c.req.text();
      try {
        return c.json(
          body ? await receiveProof(JSON.parse(body)) : await proofRequest()
        );
      } catch (e) {
        return text((e as Error).message, 502);
      }
    }
  );
}

const USAGE =
  "usage: bun life web-address status | check <name> | pick [<name>] | own-domain <domain>";

/** `bun life web-address …`: setup's helper verbs, asked of the running gateway on the local port; JSON out. */
export async function webAddressCommand([verb, arg]: string[]) {
  const asks: Record<string, object | undefined> = {
    check: arg ? { name: arg, op: "check" } : undefined,
    "own-domain": arg ? { domain: arg, op: "own-domain" } : undefined,
    pick: { name: arg, op: "pick" },
  };
  const ask = asks[verb ?? ""];
  if (verb !== "status" && !ask) {
    console.error(USAGE);
    return 2;
  }
  const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/web-address`, {
    headers: { authorization: `Bearer ${localKey()}` },
    ...(ask ? { body: JSON.stringify(ask), method: "POST" } : {}),
  });
  const answer = await res.text();
  (res.ok ? console.log : console.error)(answer);
  return res.ok ? 0 : 1;
}
