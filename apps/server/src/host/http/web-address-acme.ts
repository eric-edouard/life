import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { MacRequest } from "@life/web-relay/wire";
import { crypto as acmeCrypto, Client, directory } from "acme-client";
import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import { thrownErrorOf } from "../../core/thrown-error";
import { acmeAnswers, askWebRelay } from "../connector/mac-link";
import type { ParsedRelayAnswer, WebAddressState } from "./web-address-rules";
import {
  certificateCoversNames,
  certificateRetryMsOf,
  certificateStateOf,
  publicKeyShaOf,
  strangersOf,
  WebAddressState as State,
} from "./web-address-rules";

const DIR = SECRET_DIRS.webAddress;
const ACCOUNT_KEY = join(DIR, "account.key");
const TLS_KEY = join(DIR, "tls.key");
export const WEB_ADDRESS_CERT = join(DIR, "cert.pem");
const STATE = join(DIR, "state.json");
const CERT_SPOTTER = "https://api.certspotter.com/v1/issuances";
const TRANSPARENCY_TIMEOUT_MS = 15_000;
export const TLS_PORT_FAILED = "the TLS port: ";

export const readWebAddressState = (): WebAddressState =>
  existsSync(STATE)
    ? State.parse(JSON.parse(readFileSync(STATE, "utf-8")))
    : {};

export const writeWebAddressState = (next: WebAddressState) =>
  writePrivate(STATE, JSON.stringify(next, null, 2));

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A random name in the relay's shape (`randomName`, `apps/web-relay/names.ts`): 10 base32 characters, about 50 bits. */
export const randomNameOf = (bytes = randomBytes(10)) =>
  [...bytes].map((b) => BASE32[b % BASE32.length]).join("");

/** The name the sign-up will ask for: his pick, else a random one made now and kept, so setup can show it first. */
export function nameToAsk() {
  const state = readWebAddressState();
  if (state.pick !== undefined) {
    return state.pick;
  }
  const pick = randomNameOf();
  writeWebAddressState({ ...state, isRandomPick: true, pick });
  return pick;
}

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
export async function readAccountUri(state: WebAddressState) {
  if (state.accountUri !== undefined) {
    return state.accountUri;
  }
  const client = await acmeClient();
  await client.createAccount({ termsOfServiceAgreed: true });
  const accountUri = client.getAccountUrl();
  writeWebAddressState({ ...readWebAddressState(), accountUri });
  return accountUri;
}

/** One request to the web relay on `life/signup/1`, its one JSON answer. */
export async function askRelay(
  request: MacRequest
): Promise<ParsedRelayAnswer> {
  return await askWebRelay(request);
}

/** Whether the address answers from outside, through the relay, with this Mac's certificate. */
export async function isWebAddressAnswering(origin: string) {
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

export const coversNames = (pem: string, names: string[]): boolean => {
  try {
    return certificateCoversNames(pem, readFileSync(TLS_KEY), names);
  } catch {
    return false;
  }
};

export const readWebAddressCertInfo = () =>
  existsSync(WEB_ADDRESS_CERT)
    ? acmeCrypto.readCertificateInfo(readFileSync(WEB_ADDRESS_CERT, "utf-8"))
    : undefined;

const tlsOf = () => ({
  cert: readFileSync(WEB_ADDRESS_CERT, "utf-8"),
  key: readFileSync(TLS_KEY, "utf-8"),
});

let served: ((tls: { cert: string; key: string }) => void) | undefined;

export const setWebAddressServer = (
  serve: (tls: { cert: string; key: string }) => void
) => {
  served = serve;
};

const recordTlsPortFailureSafely = (message: string): void => {
  try {
    writeWebAddressState({
      ...readWebAddressState(),
      renewFailed: `${TLS_PORT_FAILED}${message}`,
    });
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "web-address.state" });
  }
};

/** Listens with the certificate; a port taken or a broken key is logged and kept for the status, never the gateway's end. */
export function serveSafely() {
  try {
    served?.(tlsOf());
    if (
      readWebAddressState().renewFailed?.startsWith(TLS_PORT_FAILED) === true
    ) {
      writeWebAddressState({
        ...readWebAddressState(),
        renewFailed: undefined,
      });
    }
  } catch (error) {
    const { message } = thrownErrorOf(error);
    recordTlsPortFailureSafely(message);
    process.stderr.write(
      `Life: the web address's TLS port is off: ${message}\n`
    );
  }
}

let certificateTries = 0;
let certificateRetry: ReturnType<typeof setTimeout> | undefined;

// Serialize certificate installations so an older renewal cannot undo a replacement.
let certificateWork = Promise.resolve();
export function withCertificate<T>(run: () => Promise<T>) {
  const next = certificateWork.then(run);
  certificateWork = next.then(
    () => undefined,
    () => undefined
  );
  return next;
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
  writePrivate(WEB_ADDRESS_CERT, cert);
  writeWebAddressState({ ...readWebAddressState(), renewFailed: undefined });
  serveSafely();
}

/** A new certificate for his names, its failure kept for the status (and thrown). */
export async function installCertificate(
  onRetry: () => Promise<void>,
  extra?: string
) {
  try {
    await renewOnce(extra);
    certificateTries = 0;
  } catch (error) {
    writeWebAddressState({
      ...readWebAddressState(),
      renewFailed: thrownErrorOf(error).message,
    });
    const wait = existsSync(WEB_ADDRESS_CERT)
      ? null
      : certificateRetryMsOf(certificateTries);
    if (wait !== null && !certificateRetry) {
      certificateTries += 1;
      certificateRetry = setTimeout(() => {
        certificateRetry = undefined;
        onRetry().catch((retryError: unknown) => {
          process.stderr.write(
            `Life: the web address's certificate: ${thrownErrorOf(retryError).message}\n`
          );
        });
      }, wait);
      certificateRetry.unref();
    }
    throw error;
  }
}

const CertSpotterIssuances = z.array(
  z.object({
    id: z.string(),
    not_before: z.string(),
    pubkey_sha256: z.string(),
  })
);

export async function watchTransparency() {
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
      strangers.push(
        ...strangersOf(
          CertSpotterIssuances.parse(await res.json()),
          ours,
          since
        )
      );
    }
  }
  if (strangers.length > 0) {
    process.stderr.write(
      `Life: a certificate for this Mac's web address was made by someone else: ${strangers.join(", ")}\n`
    );
  }
  writeWebAddressState({ ...readWebAddressState(), strangers });
}

export function isCertificateStillValid(address: string): boolean {
  const { originalAddress, domain } = readWebAddressState();
  return (
    existsSync(WEB_ADDRESS_CERT) &&
    (originalAddress === undefined ||
      coversNames(readFileSync(WEB_ADDRESS_CERT, "utf-8"), [
        address,
        originalAddress,
        ...(domain !== undefined ? [domain] : []),
      ])) &&
    !certificateStateOf(
      acmeCrypto.readCertificateInfo(readFileSync(WEB_ADDRESS_CERT, "utf-8"))
    ).isDue
  );
}

let watchedAt = 0;

export const watchTransparencyIfDue = async (
  priorFailure: unknown
): Promise<void> => {
  if (clock().getTime() - watchedAt < DAY) {
    return;
  }
  try {
    await watchTransparency();
    watchedAt = clock().getTime();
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
