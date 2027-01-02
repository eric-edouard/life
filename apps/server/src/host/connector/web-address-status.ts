import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readJson } from "../../core/files";
import { SECRET_DIRS } from "../../core/secret";
import { isLoopbackOrigin } from "./connector-http";

// The gateway owns the address and renews its certificate. Setup and the overview only read them.
export const WEB_ADDRESS_CERT = join(SECRET_DIRS.webAddress, "cert.pem");
export const WEB_ADDRESS_STATE = join(SECRET_DIRS.webAddress, "state.json");

export const readWebAddressName = () =>
  readJson<{ address?: string }>(WEB_ADDRESS_STATE)?.address ?? null;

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
