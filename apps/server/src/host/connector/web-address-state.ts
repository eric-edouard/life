import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AddressLabel, Proof } from "@life/web-relay/wire";
import { z } from "zod";

import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR } from "../../core/paths";
import { SECRET_DIRS, writePrivate } from "../../core/secret";
import { isLoopbackOrigin } from "./connector-http";

/** Signed relay transfer voucher carried across a Move Life handoff and claimed once online. */
export const RelayTransferVoucher = z.object({
  domain: z.string().optional(),
  domainSince: z.string().optional(),
  epoch: z.number().int().min(0),
  fromMacId: z.string().regex(/^[0-9a-f]{64}$/),
  isRandomPick: z.boolean().optional(),
  issuedAt: z.number().int().min(0),
  name: AddressLabel,
  nonce: z.string().min(16).max(64),
  originalAddress: z.string().optional(),
  pick: z.string().optional(),
  signature: z.string().min(1).max(128),
});
export type RelayTransferVoucher = z.infer<typeof RelayTransferVoucher>;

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
  /** Signed relay transfer voucher restored from an encrypted move snapshot, claimed once online. */
  pendingTransfer: RelayTransferVoucher.optional(),
  pick: z.string().optional(),
  proof: Proof.optional(),
  /** The relay's last refusal of a sign-up, for the status. */
  refused: z.string().optional(),
  /** The last certificate request's failure, for the status; cleared by the next success. */
  renewFailed: z.string().optional(),
  /** Certificate Transparency entries for his names whose key isn't this Mac's (Cert Spotter ids). */
  strangers: z.array(z.string()).optional(),
  /** Incremented by `transfer-cancel` on `resumeMove()` and persisted by `claimPendingTransfer()` so later move vouchers sign the live relay epoch. */
  transferEpoch: z.number().int().min(0).optional(),
});
export type WebAddressState = z.infer<typeof WebAddressState>;

const webAddressStatePath = (stateDir?: string) =>
  join(
    stateDir === undefined || stateDir === LIFE_STATE_DIR
      ? SECRET_DIRS.webAddress
      : join(
          stateDir,
          pathInside(LIFE_STATE_DIR, SECRET_DIRS.webAddress) ?? "web-address"
        ),
    "state.json"
  );

export const readWebAddressState = (stateDir?: string): WebAddressState => {
  const path = webAddressStatePath(stateDir);
  return existsSync(path)
    ? WebAddressState.parse(JSON.parse(readFileSync(path, "utf-8")))
    : {};
};

export const writeWebAddressState = (
  next: WebAddressState,
  stateDir?: string
): void => {
  writePrivate(webAddressStatePath(stateDir), JSON.stringify(next, null, 2));
};

// The gateway owns the address and renews its certificate. Setup and the overview only read them.
export const WEB_ADDRESS_CERT = join(SECRET_DIRS.webAddress, "cert.pem");

export function readWebAddressCertInfo() {
  if (!existsSync(WEB_ADDRESS_CERT)) return undefined;
  const cert = new X509Certificate(readFileSync(WEB_ADDRESS_CERT));
  return {
    notAfter: new Date(cert.validTo),
    notBefore: new Date(cert.validFrom),
  };
}

export type ReadWebAddress = () => {
  address: string | null;
  expires: string | null;
};

/** A certificate only tells us about Life’s own address, never a separate tunnel. */
export function remoteOf(
  origin: string | undefined,
  { address, expires }: ReturnType<ReadWebAddress>,
  now: Date
): "none" | "on" | "stopped" | undefined {
  if (origin === undefined || isLoopbackOrigin(origin)) return "none";
  if (origin !== address || expires === null) return undefined;
  const until = Date.parse(expires);
  if (!Number.isFinite(until)) return undefined;
  return until > now.getTime() ? "on" : "stopped";
}
