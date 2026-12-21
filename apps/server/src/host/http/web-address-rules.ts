import {
  createPrivateKey,
  createPublicKey,
  X509Certificate,
} from "node:crypto";

import type { RelayAnswer } from "@life/web-relay/wire";
import { AddressLabel, SignupRequest } from "@life/web-relay/wire";
import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import type { Settings } from "../../core/settings";
import { isConnectorOn } from "../../core/settings";

/** How long a proof waits for setup's pick before the sign-up takes the random name (a setup that never shows it). */
const PICK_WAIT_MS = 3_600_000;
/** Within this of its end, the certificate is a warning in the status. */
const WARN_MS = 10 * DAY;

/** The phone's App Attest proof: the sign-up's own fields, as the relay's wire has them. */
export const Proof = SignupRequest.pick({
  attestation: true,
  challenge: true,
  keyId: true,
}).strict();
export type Proof = z.infer<typeof Proof>;

export const WebAddressState = z.object({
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
  originalAddress: z.string().optional(),
  pendingName: AddressLabel.optional(),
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
export type WebAddressState = z.infer<typeof WebAddressState>;
export type ParsedRelayAnswer = z.infer<typeof RelayAnswer>;

export const relayErrorTextOf = (error: unknown, fallback: string): string =>
  typeof error === "string" ? error : fallback;

/** How long a first certificate that failed waits before its `tries`-th retry: minutes, doubling; then the hourly check. */
export const certificateRetryMsOf = (tries: number) =>
  tries < 5 ? 2 ** tries * 60_000 : null;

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

export const certificateCoversNames = (
  pem: string,
  keyPem: Buffer,
  names: string[]
): boolean => {
  try {
    const cert = new X509Certificate(pem);
    const now = clock().getTime();
    return (
      Date.parse(cert.validFrom) <= now &&
      now < Date.parse(cert.validTo) &&
      cert.checkPrivateKey(createPrivateKey(keyPem)) &&
      names.every(
        (name) =>
          cert.checkHost(name, { subject: "never", wildcards: false }) === name
      )
    );
  } catch {
    return false;
  }
};

/** Returns the original random label when `state` is eligible for a one-time rename to `name`, else undefined. */
export const originalRandomLabelOf = (
  state: WebAddressState,
  name: string
): string | undefined => {
  const original = state.address?.split(".")[0];
  const isValid =
    original !== undefined &&
    state.address === `${original}.hostedbyme.app` &&
    state.isRandomPick === true &&
    state.originalAddress === undefined &&
    original !== name &&
    (state.pendingName === undefined || state.pendingName === name);
  return isValid ? original : undefined;
};

/** Extracts refusal text and pending-name retention when an alias relay reply does not confirm `address`. */
export const aliasRefusalOf = (
  answer: ParsedRelayAnswer,
  name: string,
  address: string
): { pendingName: string | undefined; refused: string } | undefined => {
  if (
    "address" in answer &&
    "name" in answer &&
    answer.address === address &&
    answer.name === name
  ) {
    return undefined;
  }
  const refused = relayErrorTextOf(
    "error" in answer ? answer.error : undefined,
    "Unexpected relay response"
  );
  // Only a definitive refusal frees the choice. A lost reply might already have allocated it.
  const isDefinitive =
    "error" in answer &&
    typeof answer.error === "string" &&
    refused !== "too many requests" &&
    refused !== "refused";
  return { pendingName: isDefinitive ? undefined : name, refused };
};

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

/** Whether a proof has waited past `PICK_WAIT_MS` for a pick that never came: the random name is taken then. */
export const isPickOverdueOf = (
  {
    isPicked,
    proof,
    proofAt,
  }: Pick<WebAddressState, "isPicked" | "proof" | "proofAt">,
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
}: Pick<WebAddressState, "address" | "isPicked" | "proof">) =>
  proof !== undefined && isPicked === true && address === undefined;
