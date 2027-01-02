import { existsSync, readFileSync } from "node:fs";

import type { MacRequest } from "@life/web-relay/wire";
import { AddressLabel } from "@life/web-relay/wire";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { setSettings } from "../../core/settings";
import { text } from "../connector/connector-http";
import { macLinkAddress } from "../connector/mac-link";
import { recordOwnerChange } from "../health/owner-changes";
import { writeConnectorOriginPolicy } from "../health/update-checks-policy";
import { isBeforeWriteBoundary } from "../updates/recovery-handshake";
import type { Admitted } from "./auth";
import { isHisPhone } from "./sign-in-routes";
import {
  askRelay,
  coversNames,
  installCertificate,
  isCertificateStillValid,
  isWebAddressAnswering,
  nameToAsk,
  randomNameOf,
  readAccountUri,
  readWebAddressCertInfo,
  readWebAddressState,
  serveSafely,
  setWebAddressServer,
  TLS_PORT_FAILED,
  watchTransparencyIfDue,
  WEB_ADDRESS_CERT,
  withCertificate,
  writeWebAddressState,
} from "./web-address-acme";
import type { ParsedRelayAnswer } from "./web-address-rules";
import {
  aliasRefusalOf,
  certificateStateOf,
  isSignUpDueOf,
  originalRandomLabelOf,
  originToWriteOf,
  Proof,
  relayErrorTextOf,
} from "./web-address-rules";

export {
  askRelay,
  randomNameOf,
  readWebAddressState,
} from "./web-address-acme";

// The web address: `https://<name>.hostedbyme.app`, this install's own public address for Claude.ai and ChatGPT, with
// nothing to set up. The Mac signs up with the web relay (`apps/web-relay`) over the Mac link, once the paired phone
// proved the install (`POST /web-address/proof`, App Attest); it then holds its own Let's Encrypt certificate, so TLS
// ends here: the relay only passes bytes it cannot read. The address becomes the connector's origin when unset or replacing
// its own random origin. A tunnel or separate origin stays.

const HOUR_MS = 3_600_000;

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

const isSameProof = (a: Proof | undefined, b: Proof | undefined): boolean => {
  if (a === undefined || b === undefined) {
    return false;
  }
  if ("kind" in a || "kind" in b) {
    return (
      "kind" in a &&
      "kind" in b &&
      a.challenge === b.challenge &&
      a.chain.length === b.chain.length &&
      a.chain.every((cert, i) => cert === b.chain[i])
    );
  }
  return (
    a.attestation === b.attestation &&
    a.challenge === b.challenge &&
    a.keyId === b.keyId
  );
};

/** The phone's proof, kept, then the sign-up tried immediately with the existing pick or a fresh random name. */
async function receiveProof(proof: Proof) {
  const current = readWebAddressState();
  if (current.address !== undefined) {
    return { done: `https://${current.address}` };
  }
  const randomPick =
    current.pick !== undefined
      ? {}
      : { isRandomPick: true, pick: randomNameOf() };
  writeWebAddressState({
    ...current,
    ...randomPick,
    isPicked: true,
    proof,
  });
  return await signUp();
}

/** A stage of the sign-up as it passes, for setup's ticks: the name kept, the certificate, the address answering. */
type OnStage = (stage: "certificate" | "name" | "reachable") => void;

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
    writeWebAddressState({ ...state, isRandomPick: false, pick: name });
  } else if (state.isRandomPick === false) {
    writeWebAddressState({
      ...state,
      isRandomPick: true,
      pick: randomNameOf(),
    });
  } else {
    nameToAsk();
  }
  writeWebAddressState({ ...readWebAddressState(), isPicked: true });
  return readWebAddressState().proof !== undefined
    ? await signUp(onStage)
    : { waiting: "the phone's proof" };
}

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

const renew = () => withCertificate(() => installCertificate(() => hourly()));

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
  writeWebAddressState({
    ...current,
    ...(shouldReplaceRandom
      ? { isRandomPick: true, pick: randomNameOf() }
      : {}),
    ...(shouldDropProof ? { proof: undefined } : {}),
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
  writeWebAddressState({
    ...current,
    address,
    isRandomPick:
      current.isRandomPick === true &&
      address === `${current.pick}.hostedbyme.app`,
    ...(shouldDropProof ? { proof: undefined } : {}),
    refused: undefined,
  });
  onStage("name");
  await renew();
  onStage("certificate");
  const origin = `https://${address}`;
  if (await isWebAddressAnswering(origin)) {
    onStage("reachable");
  }
  takeAsOrigin(origin);
  return { done: origin };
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
  writeWebAddressState({
    ...readWebAddressState(),
    domain: routed,
    domainSince: clock().toISOString(),
  });
  await renew();
  return routed;
}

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
  writeConnectorOriginPolicy({ off: false, origin: written });
  recordOwnerChange({
    act: "setting",
    allowedBy: "web-address setup",
    from: "setup",
    ref: "connector.origin",
    what: `connector.origin set to ${written}`,
  });
}

// The pending choice survives a lost reply and a crash between certificate and settings writes.
function changeAddress(name: string) {
  return withCertificate(async () => {
    const state = readWebAddressState();
    const original = originalRandomLabelOf(state, name);
    if (original === undefined || state.address === undefined) {
      throw new Error("Only the original random address can be changed once.");
    }
    writeWebAddressState({ ...state, pendingName: name });
    const answer = await askRelay({ name, op: "alias", original });
    const address = `${name}.hostedbyme.app`;
    const refusal = aliasRefusalOf(answer, name, address);
    if (refusal !== undefined) {
      writeWebAddressState({
        ...readWebAddressState(),
        pendingName: refusal.pendingName,
        refused: refusal.refused,
      });
      return { refused: refusal.refused };
    }
    const names = [
      state.address,
      address,
      ...(state.domain !== undefined ? [state.domain] : []),
    ];
    if (
      !existsSync(WEB_ADDRESS_CERT) ||
      !coversNames(readFileSync(WEB_ADDRESS_CERT, "utf-8"), names)
    ) {
      await installCertificate(() => hourly(), address);
    } else {
      serveSafely();
    }
    const current = readWebAddressState();
    if (current.renewFailed?.startsWith(TLS_PORT_FAILED) === true) {
      throw new Error(current.renewFailed);
    }
    const done = `https://${address}`;
    takeAsOrigin(done, `https://${state.address}`);
    writeWebAddressState({
      ...current,
      address,
      isRandomPick: false,
      originalAddress: state.address,
      pendingName: undefined,
      pick: name,
      refused: undefined,
      renewFailed: undefined,
    });
    return { done };
  });
}

const renewIfDue = async (address: string): Promise<unknown> => {
  try {
    if (isCertificateStillValid(address)) {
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

const DEFINITIVE_TRANSFER_ERRORS = new Set([
  "address retired",
  "invalid transfer signature",
  "malformed request",
  "no transferable address",
  "transfer cancelled or superseded",
  "transfer voucher already used",
  "transfer voucher expired",
]);

/**
 * Claims a pending signed relay transfer voucher restored from an encrypted move snapshot.
 * Falls back gracefully if talking to an older relay that replies `malformed request`.
 */
export async function claimPendingTransfer(
  ask: (request: MacRequest) => Promise<ParsedRelayAnswer> = askRelay
): Promise<{ address?: string; fallback?: boolean; refused?: string }> {
  const state = readWebAddressState();
  const voucher = state.pendingTransfer;
  if (voucher === undefined) {
    return {};
  }
  const accountUri = await readAccountUri(state);
  const answer = await ask({
    accountUri,
    epoch: voucher.epoch,
    fromMacId: voucher.fromMacId,
    issuedAt: voucher.issuedAt,
    name: voucher.name,
    nonce: voucher.nonce,
    op: "transfer",
    signature: voucher.signature,
  });
  if ("address" in answer && typeof answer.address === "string") {
    const current = readWebAddressState();
    const transferEpoch =
      "epoch" in answer && typeof answer.epoch === "number"
        ? answer.epoch
        : voucher.epoch + 1;
    writeWebAddressState({
      ...current,
      address: answer.address,
      ...(voucher.domain !== undefined ? { domain: voucher.domain } : {}),
      ...(voucher.domainSince !== undefined
        ? { domainSince: voucher.domainSince }
        : {}),
      ...(voucher.isRandomPick !== undefined
        ? { isRandomPick: voucher.isRandomPick }
        : {}),
      ...(voucher.originalAddress !== undefined
        ? { originalAddress: voucher.originalAddress }
        : {}),
      ...(voucher.pick !== undefined ? { pick: voucher.pick } : {}),
      pendingTransfer: undefined,
      refused: undefined,
      transferEpoch,
    });
    takeAsOrigin(
      `https://${answer.address}`,
      current.address !== undefined ? `https://${current.address}` : undefined
    );
    try {
      await renew();
    } catch (error) {
      log("run.error", {
        ...errorOf(error),
        step: "web-address.transfer.renew",
      });
    }
    return { address: answer.address };
  }
  const error = relayErrorTextOf(
    "error" in answer ? answer.error : undefined,
    "refused"
  );
  if (error === "malformed request") {
    // Older relay unaware of `transfer`: drop voucher quietly so normal phone-proof signup proceeds.
    writeWebAddressState({
      ...readWebAddressState(),
      pendingTransfer: undefined,
    });
    return { fallback: true };
  }
  if (DEFINITIVE_TRANSFER_ERRORS.has(error)) {
    writeWebAddressState({
      ...readWebAddressState(),
      pendingTransfer: undefined,
      refused: error,
    });
    return { refused: error };
  }
  return { refused: error };
}

const claimTransferIfDue = async (): Promise<unknown> => {
  const state = readWebAddressState();
  if (state.pendingTransfer === undefined) {
    return undefined;
  }
  try {
    await claimPendingTransfer();
    return undefined;
  } catch (error) {
    return error;
  }
};

export async function hourly(isBeforeBoundary = isBeforeWriteBoundary) {
  // An update may still put the previous app back: this check writes settings, so it waits for its next turn.
  if (isBeforeBoundary()) {
    return;
  }
  const initial = readWebAddressState();
  if (
    initial.address === undefined &&
    initial.pick === undefined &&
    initial.pendingTransfer === undefined
  ) {
    nameToAsk();
  }
  let failure = (await claimTransferIfDue()) ?? (await signUpIfDue());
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

/**
 * The web address's TLS end on `WEB_PORT`: `serve` listens with a certificate (again after each renewal), and the daily
 * renewal and watch start. Before any certificate, nothing listens.
 */
export function startWebAddress(
  serve: (tls: { cert: string; key: string }) => void
) {
  setWebAddressServer(serve);
  if (existsSync(WEB_ADDRESS_CERT)) {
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
  const info = readWebAddressCertInfo();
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
      if (!isHisPhone(c)) {
        return text(
          c.get("auth").extra?.macApp === true
            ? "a Mac app cannot prove a phone install"
            : "his phone's app only",
          403
        );
      }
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
