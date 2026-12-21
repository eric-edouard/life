import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { MacRequest } from "@life/web-relay/wire";
import { AddressLabel, RelayAnswer, SignupRequest } from "@life/web-relay/wire";
import { crypto as acmeCrypto, Client, directory } from "acme-client";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import type { Settings } from "../../core/settings";
import { isConnectorOn, setSettings } from "../../core/settings";
import { text } from "../connector/connector-http";
import { recordOwnerChange } from "../settings/owner-changes";
import type { Admitted } from "./auth";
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
// ends here: the relay only passes bytes it cannot read. The address becomes the connector's origin when unset or replacing
// its own random origin. A tunnel or separate origin stays.
//
// Privacy:
// - The web relay (`relay.hostedbyme.app`, over iroh): this Mac's id, its ACME account URL, names checked or picked, and the phone's
//   App Attest proof (Apple's certificate for the phone app's key: no person, no device name). Never content.
// - Let's Encrypt (`acme-v02.api.letsencrypt.org`, through acme-client): the address, for its certificate, every 60
//   days; the certificate is public in Certificate Transparency logs, like every certificate.
// - Cert Spotter (`api.certspotter.com`): the address, once a day, to find certificates for it not made by this Mac.
// Off: `connector.off: true` in settings stops the gateway, and with it all three.

const DIR = SECRET_DIRS.webAddress;
const ACCOUNT_KEY = join(DIR, "account.key");
const TLS_KEY = join(DIR, "tls.key");
const CERT = join(DIR, "cert.pem");
const STATE = join(DIR, "state.json");
const SIGNUP_ALPN = [...Buffer.from("life/signup/1")];
/** How long a proof waits for setup's pick before the sign-up takes the random name (a setup that never shows it). */
const PICK_WAIT_MS = 3_600_000;
const HOUR_MS = 3_600_000;
/** Within this of its end, the certificate is a warning in the status. */
const WARN_MS = 10 * DAY;
const ANSWER_BYTES = 16 * 1024;
const CERT_SPOTTER = "https://api.certspotter.com/v1/issuances";
const TRANSPARENCY_TIMEOUT_MS = 15_000;

/** The phone's App Attest proof: the sign-up's own fields, as the relay's wire has them. */
const Proof = SignupRequest.pick({
  attestation: true,
  challenge: true,
  keyId: true,
}).strict();
export type Proof = z.infer<typeof Proof>;

const State = z.object({
  accountUri: z.string().optional(),
  /** `<name>.hostedbyme.app`, once the relay gave it. */
  address: z.string().optional(),
  /** His own domain, once the relay routes it (`own-domain`): on the same certificate. */
  domain: z.string().optional(),
  /** When his own domain was added: older certificates for it (a tunnel's, a host's) aren't strangers. */
  domainSince: z.string().optional(),
  /** Setup's pick was made (his name, or the random one shown): the sign-up may run. */
  isPicked: z.boolean().optional(),
  /** The name asked for at sign-up: his pick at setup, else a random one made once (`nameToAsk`). */
  isRandomPick: z.boolean().optional(),
  pendingName: AddressLabel.optional(),
  originalAddress: z.string().optional(),
  pick: z.string().optional(),
  proof: Proof.optional(),
  /** When the phone's proof came: without setup's pick, the sign-up takes the random name `PICK_WAIT_MS` after it. */
  proofAt: z.string().optional(),
  /** The relay's last refusal of a sign-up, for the status. */
  refused: z.string().optional(),
  /** The last certificate request's failure, for the status; cleared by the next success. */
  renewFailed: z.string().optional(),
  /** Certificate Transparency entries for his names whose key isn't this Mac's (Cert Spotter ids). */
  strangers: z.array(z.string()).optional(),
});
type State = z.infer<typeof State>;
type ParsedRelayAnswer = z.infer<typeof RelayAnswer>;

const relayErrorTextOf = (error: unknown, fallback: string): string =>
  typeof error === "string" ? error : fallback;

export const readWebAddressState = (): State =>
  existsSync(STATE)
    ? State.parse(JSON.parse(readFileSync(STATE, "utf-8")))
    : {};
const writeState = (next: State) =>
  writePrivate(STATE, JSON.stringify(next, null, 2));

/** A PEM key in `path`, made once. */
async function keyIn(path: string) {
  if (!existsSync(path)) {
    writePrivate(path, (await acmeCrypto.createPrivateEcdsaKey()).toString());
  }
  return readFileSync(path, "utf-8");
}

const acmeClient = async () =>
  new Client({
    accountKey: await keyIn(ACCOUNT_KEY),
    directoryUrl: directory.letsencrypt.production,
  });

/** This Mac's Let's Encrypt account, made once: the relay's CAA record names it, so only it can get the address's certificate. */
async function readAccountUri(state: State) {
  if (state.accountUri !== undefined) {
    return state.accountUri;
  }
  const client = await acmeClient();
  await client.createAccount({ termsOfServiceAgreed: true });
  const accountUri = client.getAccountUrl();
  writeState({ ...readWebAddressState(), accountUri });
  return accountUri;
}

/** One request to the web relay on `life/signup/1`, its one JSON answer. */
export async function askRelay(
  request: MacRequest
): Promise<ParsedRelayAnswer> {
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
    return RelayAnswer.parse(
      JSON.parse(
        Buffer.from(await recv.readToEnd(ANSWER_BYTES)).toString("utf8")
      )
    );
  } finally {
    connection.close(0n, []);
  }
}

/** What the phone needs to prove this install (an empty `POST /web-address/proof`), or the address once there is one. */
export async function proofRequest() {
  const state = readWebAddressState();
  if (state.address !== undefined) {
    return { done: `https://${state.address}` };
  }
  const answer = await askRelay({ op: "challenge" });
  if (!("challenge" in answer)) {
    throw new TypeError(
      `the web relay refused: ${relayErrorTextOf(
        "error" in answer ? answer.error : undefined,
        "refused"
      )}`
    );
  }
  return {
    accountUri: await readAccountUri(state),
    challenge: answer.challenge,
    macId: (await macLinkAddress()).mac,
  };
}

const isProofRefusalOf = (error: string): boolean =>
  error.startsWith("challenge") || error.startsWith("attestation");

const isSameProof = (a: Proof | undefined, b: Proof | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  a.attestation === b.attestation &&
  a.challenge === b.challenge &&
  a.keyId === b.keyId;

/** The phone's proof, kept, then the sign-up tried. */
async function receiveProof(proof: Proof) {
  const current = readWebAddressState();
  const randomPick =
    current.pick !== undefined
      ? {}
      : { isRandomPick: true, pick: randomNameOf() };
  // The first proof's time: a phone sending a fresh one on each open never holds the fallback off.
  writeState({
    ...current,
    ...randomPick,
    proof,
    proofAt: current.proofAt ?? clock().toISOString(),
  });
  return readWebAddressState().isPicked === true
    ? await signUp()
    : { waiting: "setup's pick of a name" };
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A random name in the relay's shape (`randomName`, `apps/web-relay/names.ts`): 10 base32 characters, about 50 bits. */
export const randomNameOf = (bytes = randomBytes(10)) =>
  [...bytes].map((b) => BASE32[b % BASE32.length]).join("");

/** The name the sign-up will ask for: his pick, else a random one made now and kept, so setup can show it first. */
function nameToAsk() {
  const state = readWebAddressState();
  if (state.pick !== undefined) {
    return state.pick;
  }
  const pick = randomNameOf();
  writeState({ ...state, isRandomPick: true, pick });
  return pick;
}

/** His pick at setup (none: the random one shown), kept, then the sign-up tried if the phone already proved the install. */
async function pickName(name: string | undefined, onStage: OnStage) {
  const state = readWebAddressState();
  if (state.address !== undefined) {
    throw new Error(`this Mac already has ${state.address}`);
  }
  if (signing) {
    throw new Error("a sign-up is running: ask again in a moment");
  }
  if (name !== undefined && name !== "") {
    writeState({ ...state, isRandomPick: false, pick: name });
  } else if (state.isRandomPick === false) {
    writeState({ ...state, isRandomPick: true, pick: randomNameOf() });
  } else {
    nameToAsk();
  }
  writeState({ ...readWebAddressState(), isPicked: true });
  return readWebAddressState().proof !== undefined
    ? await signUp(onStage)
    : { waiting: "the phone's proof" };
}

/** A stage of the sign-up as it passes, for setup's ticks: the name kept, the certificate, the address answering. */
type OnStage = (stage: "certificate" | "name" | "reachable") => void;

/** Setup's asks (`bun life web-address …`, through the local port): a name's check, his pick, his own domain. */
export const SetupAsk = z.discriminatedUnion("op", [
  z.object({ name: z.string().max(64), op: z.literal("check") }),
  z.object({ name: z.string().max(64).optional(), op: z.literal("pick") }),
  z.object({ op: z.literal("change"), name: AddressLabel }).strict(),
  z.object({ domain: z.string().max(253), op: z.literal("own-domain") }),
]);
export type SetupAsk = z.infer<typeof SetupAsk>;

/**
 * One setup ask: `check` answers as the relay does (`free`, `taken` with suggestions, `retired`, `blocked`,
 * `malformed`); `pick` tells each stage as it passes (`onStage`).
 */
export async function answerSetupAsk(
  ask: SetupAsk,
  onStage: OnStage = () => undefined
) {
  switch (ask.op) {
    case "change": {
      return await changeAddress(ask.name);
    }
    case "check": {
      return await askRelay({ name: ask.name, op: "check" });
    }
    case "pick": {
      return await pickName(ask.name, onStage);
    }
    default: {
      return { domain: await addOwnDomain(ask.domain) };
    }
  }
}

let signing: Promise<Record<string, string>> | undefined;

/**
 * The sign-up with the kept proof, then the certificate; a refused proof is dropped, so the phone's next open sends a
 * fresh one. One at a time: a proof and a pick arriving together share the run.
 */
function signUp(onStage: OnStage = () => undefined) {
  signing ??= signUpOnce(onStage).finally(() => {
    signing = undefined;
  });
  return signing;
}

const applySignupRefusal = (
  error: string,
  sentProof: Proof
): Record<string, string> => {
  const current = readWebAddressState();
  const shouldDropProof =
    isProofRefusalOf(error) && isSameProof(current.proof, sentProof);
  const shouldReplaceRandom =
    current.isRandomPick === true && error === "name not free";
  writeState({
    ...current,
    ...(shouldReplaceRandom
      ? { isRandomPick: true, pick: randomNameOf() }
      : {}),
    ...(shouldDropProof ? { proof: undefined, proofAt: undefined } : {}),
    refused: error,
  });
  return { refused: error };
};

async function signUpOnce(onStage: OnStage): Promise<Record<string, string>> {
  const state = readWebAddressState();
  if (state.proof === undefined) {
    return { waiting: "the phone's proof" };
  }
  const sentProof = state.proof;
  const answer = await askRelay({
    accountUri: await readAccountUri(state),
    op: "signup",
    ...sentProof,
    name: nameToAsk(),
  });
  if (!("address" in answer) || typeof answer.address !== "string") {
    return applySignupRefusal(
      relayErrorTextOf("error" in answer ? answer.error : undefined, "refused"),
      sentProof
    );
  }
  const { address } = answer;
  const current = readWebAddressState();
  const shouldDropProof = isSameProof(current.proof, sentProof);
  writeState({
    ...current,
    address,
    isRandomPick:
      current.isRandomPick === true &&
      address === `${current.pick}.hostedbyme.app`,
    ...(shouldDropProof ? { proof: undefined, proofAt: undefined } : {}),
    refused: undefined,
  });
  onStage("name");
  await renew();
  onStage("certificate");
  const origin = `https://${address}`;
  if (await isAnswering(origin)) {
    onStage("reachable");
  }
  takeAsOrigin(origin);
  return { done: origin };
}

/** Whether the address answers from outside, through the relay, with this Mac's certificate. */
async function isAnswering(origin: string) {
  try {
    const res = await fetch(
      `${origin}/.well-known/oauth-protected-resource/mcp`,
      {
        signal: AbortSignal.timeout(15_000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

/** His own domain on the relay (its CNAME and `_hostedbyme` TXT record already set), then on the certificate. */
async function addOwnDomain(domain: string) {
  const answer = await askRelay({ domain, op: "own-domain" });
  if (!("domain" in answer) || typeof answer.domain !== "string") {
    throw new TypeError(
      relayErrorTextOf("error" in answer ? answer.error : undefined, "refused")
    );
  }
  const { domain: routed } = answer;
  writeState({
    ...readWebAddressState(),
    domain: routed,
    domainSince: clock().toISOString(),
  });
  await renew();
  return routed;
}

/** How long a first certificate that failed waits before its `tries`-th retry: minutes, doubling; then the hourly check. */
export const certificateRetryMsOf = (tries: number) =>
  tries < 5 ? 2 ** tries * 60_000 : null;

let certificateTries = 0;
let certificateRetry: ReturnType<typeof setTimeout> | undefined;

// Serialize certificate installations so an older renewal cannot undo a replacement.
let certificateWork = Promise.resolve();
function withCertificate<T>(run: () => Promise<T>) {
  const next = certificateWork.then(run);
  certificateWork = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}
const renew = () => withCertificate(() => installCertificate());

/** A new certificate for his names, its failure kept for the status (and thrown). With none yet, the next try comes
 * within minutes (`certificateRetryMsOf`), so setup's "it finishes by itself" means minutes; else the hourly check. */
async function installCertificate(extra?: string) {
  try {
    await renewOnce(extra);
    certificateTries = 0;
  } catch (error) {
    writeState({
      ...readWebAddressState(),
      renewFailed: (error as Error).message,
    });
    const wait = existsSync(CERT)
      ? null
      : certificateRetryMsOf(certificateTries);
    if (wait !== null && !certificateRetry) {
      certificateTries += 1;
      certificateRetry = setTimeout(() => {
        certificateRetry = undefined;
        hourly().catch((error: unknown) =>
          console.error(
            `Life: the web address's certificate: ${error instanceof Error ? error.message : String(error)}`
          )
        );
      }, wait);
      certificateRetry.unref();
    }
    throw error;
  }
}

/** A new certificate for his names over HTTP-01 (the relay asks the Mac link for each token), then served. */
async function renewOnce(extra?: string) {
  const { address, domain, originalAddress } = readWebAddressState();
  if (address === undefined) {
    return;
  }
  const altNames = [
    address,
    ...[originalAddress, extra, domain].filter(
      (n): n is string => n !== undefined && n !== ""
    ),
  ];
  const [, csr] = await acmeCrypto.createCsr(
    { altNames, commonName: address },
    await keyIn(TLS_KEY)
  );
  const cert = await (
    await acmeClient()
  ).auto({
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
  if (
    ((extra !== undefined && extra !== "") ||
      (originalAddress !== undefined && originalAddress !== "")) &&
    !coversNames(cert, altNames)
  ) {
    throw new Error("Certificate does not cover all addresses");
  }
  writePrivate(CERT, cert);
  writeState({ ...readWebAddressState(), renewFailed: undefined });
  serveSafely();
}

const tlsOf = () => ({
  cert: readFileSync(CERT, "utf-8"),
  key: readFileSync(TLS_KEY, "utf-8"),
});

/**
 * The origin to write, given the connector's setting now: the address only when none is set. Never his own origin
 * (a new one changes the issuer and signs everything out) nor a tunnel's, nor when it is off.
 */
export const originToWriteOf = (
  connector: Settings["connector"],
  origin: string,
  previous?: string
): string | null => {
  if (!isConnectorOn({ connector })) {
    return null;
  }
  const connectorOrigin =
    connector === undefined ? undefined : connector.origin;
  if (
    connectorOrigin === undefined ||
    connectorOrigin === "" ||
    connectorOrigin === previous
  ) {
    return origin;
  }
  return null;
};

function takeAsOrigin(origin: string, previous?: string) {
  let written: string | undefined;
  setSettings((current) => {
    const next = originToWriteOf(current.connector, origin, previous);
    if (next === null) {
      return {};
    }
    written = next;
    return { connector: { ...current.connector, origin: next } };
  });
  if (written === undefined) {
    return;
  }
  recordOwnerChange({
    act: "setting",
    allowedBy: "web-address setup",
    from: "setup",
    ref: "connector.origin",
    what: `connector.origin set to ${written}`,
  });
}

function coversNames(pem: string, names: string[]) {
  try {
    const cert = new X509Certificate(pem);
    const now = clock().getTime();
    return (
      Date.parse(cert.validFrom) <= now &&
      now < Date.parse(cert.validTo) &&
      cert.checkPrivateKey(createPrivateKey(readFileSync(TLS_KEY))) &&
      names.every(
        (name) =>
          cert.checkHost(name, { subject: "never", wildcards: false }) === name
      )
    );
  } catch {
    return false;
  }
}

// The pending choice survives a lost reply and a crash between certificate and settings writes.
function changeAddress(name: string) {
  return withCertificate(async () => {
    const state = readWebAddressState();
    const original = state.address?.split(".")[0];
    if (
      original === undefined ||
      state.address !== `${original}.hostedbyme.app` ||
      state.isRandomPick !== true ||
      state.originalAddress !== undefined ||
      original === name ||
      (state.pendingName !== undefined && state.pendingName !== name)
    ) {
      throw new Error("Only the original random address can be changed once.");
    }
    writeState({ ...state, pendingName: name });
    const answer = await askRelay({ op: "alias", original, name });
    const address = `${name}.hostedbyme.app`;
    if (
      !("address" in answer) ||
      !("name" in answer) ||
      answer.address !== address ||
      answer.name !== name
    ) {
      const refused = relayErrorTextOf(
        "error" in answer ? answer.error : undefined,
        "Unexpected relay response"
      );
      // Only a definitive refusal frees the choice. A lost reply might already have allocated it.
      writeState({
        ...readWebAddressState(),
        pendingName:
          "error" in answer &&
          typeof answer.error === "string" &&
          refused !== "too many requests" &&
          refused !== "refused"
            ? undefined
            : name,
        refused,
      });
      return { refused };
    }
    const names = [
      state.address,
      address,
      ...(state.domain !== undefined ? [state.domain] : []),
    ];
    if (!existsSync(CERT) || !coversNames(readFileSync(CERT, "utf-8"), names)) {
      await installCertificate(address);
    } else {
      serveSafely();
    }
    const current = readWebAddressState();
    if (current.renewFailed?.startsWith(TLS_PORT_FAILED) === true) {
      throw new Error(current.renewFailed);
    }
    const done = `https://${address}`;
    takeAsOrigin(done, `https://${state.address}`);
    writeState({
      ...current,
      address,
      originalAddress: state.address,
      isRandomPick: false,
      pick: name,
      pendingName: undefined,
      refused: undefined,
      renewFailed: undefined,
    });
    return { done };
  });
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
  digest(
    "sha256",
    createPublicKey(keyPem).export({ format: "der", type: "spki" }),
    64
  );

/** The Cert Spotter issuances since `since` whose key isn't this Mac's: someone else got a certificate for its names. */
export const strangersOf = (
  issuances: { id: string; not_before: string; pubkey_sha256: string }[],
  ours: string,
  since = 0
) =>
  issuances
    .filter(
      (i) => i.pubkey_sha256 !== ours && Date.parse(i.not_before) >= since
    )
    .map((i) => i.id);

async function watchTransparency() {
  const { address, domain, domainSince, originalAddress } =
    readWebAddressState();
  const ours = publicKeyShaOf(await keyIn(TLS_KEY));
  const strangers: string[] = [];
  const names: [string | undefined, number][] = [
    [address, 0],
    [originalAddress, 0],
    [domain, Date.parse(domainSince ?? "") || 0],
  ];
  for (const [name, since] of names) {
    if (name === undefined) {
      continue;
    }
    const res = await fetch(
      `${CERT_SPOTTER}?domain=${encodeURIComponent(name)}`,
      { signal: AbortSignal.timeout(TRANSPARENCY_TIMEOUT_MS) }
    );
    if (res.ok) {
      strangers.push(...strangersOf(await res.json(), ours, since));
    }
  }
  if (strangers.length > 0) {
    console.error(
      `Life: a certificate for this Mac's web address was made by someone else: ${strangers.join(", ")}`
    );
  }
  writeState({ ...readWebAddressState(), strangers });
}

/** Whether a proof has waited past `PICK_WAIT_MS` for a pick that never came: the random name is taken then. */
export const isPickOverdueOf = (
  { isPicked, proof, proofAt }: Pick<State, "isPicked" | "proof" | "proofAt">,
  now = clock()
) =>
  proof !== undefined &&
  isPicked !== true &&
  now.getTime() - (Date.parse(proofAt ?? "") || 0) >= PICK_WAIT_MS;

/** Whether a picked name still waits on a sign-up its proof could make: one that failed (the relay unreachable) is tried
 * again by the hourly check, not only on the phone's next proof. */
export const isSignUpDueOf = ({
  address,
  isPicked,
  proof,
}: Pick<State, "address" | "isPicked" | "proof">) =>
  proof !== undefined && isPicked === true && address === undefined;

let watchedAt = 0;

/**
 * Every hour: a proof whose pick never came signs up with the random name; a certificate when there is none yet or it
 * is due; once a day, the transparency watch.
 */
const renewIfDue = async (address: string): Promise<unknown> => {
  try {
    const { originalAddress, domain } = readWebAddressState();
    if (
      existsSync(CERT) &&
      (originalAddress === undefined ||
        coversNames(readFileSync(CERT, "utf-8"), [
          address,
          originalAddress,
          ...(domain !== undefined ? [domain] : []),
        ])) &&
      !certificateStateOf(
        acmeCrypto.readCertificateInfo(readFileSync(CERT, "utf-8"))
      ).isDue
    ) {
      return undefined;
    }
    await renew();
    takeAsOrigin(`https://${address}`);
    return undefined;
  } catch (error) {
    return error;
  }
};

const signUpIfDue = async (): Promise<unknown> => {
  if (!isSignUpDueOf(readWebAddressState())) {
    return undefined;
  }
  try {
    await signUp();
    return undefined;
  } catch (error) {
    return error;
  }
};

const watchTransparencyIfDue = async (priorFailure: unknown): Promise<void> => {
  if (clock().getTime() - watchedAt < DAY) {
    return;
  }
  watchedAt = clock().getTime();
  try {
    await watchTransparency();
  } catch (error) {
    if (priorFailure === undefined) {
      throw error;
    }
    log("run.error", {
      ...errorOf(error),
      step: "web-address.transparency",
    });
  }
};

export async function hourly() {
  const initial = readWebAddressState();
  if (initial.address === undefined && initial.pick === undefined) {
    nameToAsk();
  }
  if (isPickOverdueOf(readWebAddressState())) {
    nameToAsk();
    writeState({ ...readWebAddressState(), isPicked: true });
  }
  let failure = await signUpIfDue();
  const { address } = readWebAddressState();
  if (address !== undefined) {
    const pending = readWebAddressState().pendingName;
    if (pending !== undefined) {
      try {
        await changeAddress(pending);
      } catch (error) {
        failure = error;
      }
    }
    const current = readWebAddressState();
    // A replacement may be unavailable for days. Keep the existing address alive independently.
    if (pending !== undefined || failure === undefined) {
      const renewalFailure = await renewIfDue(current.address ?? address);
      failure ??= renewalFailure;
    }
    await watchTransparencyIfDue(failure);
  }
  if (failure !== undefined) {
    throw failure;
  }
}

let served: ((tls: { cert: string; key: string }) => void) | undefined;

const TLS_PORT_FAILED = "the TLS port: ";

const recordTlsPortFailureSafely = (message: string): void => {
  try {
    writeState({
      ...readWebAddressState(),
      renewFailed: `${TLS_PORT_FAILED}${message}`,
    });
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "web-address.state" });
  }
};

/** Listens with the certificate; a port taken or a broken key is logged and kept for the status, never the gateway's end. */
function serveSafely() {
  try {
    served?.(tlsOf());
    if (
      readWebAddressState().renewFailed?.startsWith(TLS_PORT_FAILED) === true
    ) {
      writeState({ ...readWebAddressState(), renewFailed: undefined });
    }
  } catch (error) {
    const { message } = error as Error;
    recordTlsPortFailureSafely(message);
    console.error(`Life: the web address's TLS port is off: ${message}`);
  }
}

/**
 * The web address's TLS end on `WEB_PORT`: `serve` listens with a certificate (again after each renewal), and the daily
 * renewal and watch start. Before any certificate, nothing listens.
 */
export function startWebAddress(
  serve: (tls: { cert: string; key: string }) => void
) {
  served = serve;
  if (existsSync(CERT)) {
    serveSafely();
  }
  const tick = () =>
    hourly().catch((error: unknown) =>
      console.error(
        `Life: the web address's check failed: ${error instanceof Error ? error.message : String(error)}`
      )
    );
  tick();
  const timer = setInterval(tick, HOUR_MS);
  timer.unref();
  return timer;
}

/** What `bun life web-address status` prints (pure read: never writes state). */
export function webAddressStatus() {
  const state = readWebAddressState();
  const info = existsSync(CERT)
    ? acmeCrypto.readCertificateInfo(readFileSync(CERT, "utf-8"))
    : undefined;
  return {
    address: state.address !== undefined ? `https://${state.address}` : null,
    ...(state.isRandomPick === true && state.address !== undefined
      ? { canChange: true }
      : {}),
    ...(state.pendingName !== undefined
      ? { pendingName: state.pendingName }
      : {}),
    ...(state.originalAddress !== undefined
      ? { originalAddress: state.originalAddress }
      : {}),
    ...(state.isRandomPick === false && !state.address
      ? { customPick: state.pick }
      : {}),
    domain: state.domain ?? null,
    expires: info?.notAfter.toISOString() ?? null,
    isEnding: info ? certificateStateOf(info).isEnding : false,
    isPicked: state.isPicked ?? false,
    /** The name the sign-up asks for: his pick, else the random one created at startup, proof, or pick. */
    name:
      state.address !== undefined || state.pick === undefined
        ? null
        : `${state.pick}.hostedbyme.app`,
    proof: state.proof !== undefined ? "waiting" : null,
    refused: state.refused ?? null,
    renewFailed: state.renewFailed ?? null,
    strangers: state.strangers ?? [],
  };
}

/**
 * `POST /web-address/proof`, his app's token only: an empty body answers what the phone needs to prove the install (or
 * `done` with the address); a body is its App Attest proof, kept, and the sign-up tried. The phone sends it after
 * pairing and each time it opens until `done`.
 */
export function webAddressRoutes() {
  return new Hono<Admitted>().post(
    "/web-address/proof",
    bodyLimit({ maxSize: 32 * 1024, onError: () => text("too large", 413) }),
    async (c) => {
      const body = await c.req.text();
      let proof: Proof | undefined;
      if (body) {
        try {
          proof = Proof.parse(JSON.parse(body));
        } catch {
          return text("not a proof", 400);
        }
      }
      try {
        return c.json(proof ? await receiveProof(proof) : await proofRequest());
      } catch (error) {
        return text((error as Error).message, 502);
      }
    }
  );
}
