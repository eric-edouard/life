import { hostname, userInfo } from "node:os";

import { z } from "zod";

import { execOk } from "../../core/proc";
import { hostPlatform } from "../platform/host-platform";

// Compact single-use pairing key (`LIFE1-<base64url>`) so a pairing credential never looks like a clickable
// browser URL. Holds the primary's HTTPS origin, friendly Mac name, 5-minute OAuth pairing code, and proof.

export const SATELLITE_KEY_PREFIX = "LIFE1-";

const PairKeyPayload = z
  .object({
    c: z.string().min(1).max(64),
    n: z.string().trim().min(1).max(80).optional(),
    o: z.url({ protocol: /^https$/ }),
    p: z.string().min(1).max(128),
  })
  .strict();

export interface SatellitePairKey {
  code: string;
  name?: string;
  origin: string;
  proof: string;
}

export function encodeSatellitePairKey(input: SatellitePairKey): string {
  const origin = new URL(input.origin).origin;
  const payload = PairKeyPayload.parse({
    c: input.code.trim(),
    ...(input.name !== undefined && input.name.trim() !== ""
      ? { n: input.name.trim().slice(0, 80) }
      : {}),
    o: origin,
    p: input.proof.trim(),
  });
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  return `${SATELLITE_KEY_PREFIX}${encoded}`;
}

export function parseSatellitePairKey(
  raw: string
): SatellitePairKey | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(SATELLITE_KEY_PREFIX)) {
    return { error: "Invalid pairing key format" };
  }
  const encoded = trimmed.slice(SATELLITE_KEY_PREFIX.length);
  if (encoded === "" || !/^[A-Za-z0-9_-]+$/u.test(encoded)) {
    return { error: "Invalid pairing key encoding" };
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { error: "Invalid pairing key payload" };
  }
  const parsed = PairKeyPayload.safeParse(json);
  if (!parsed.success) {
    return { error: "Pairing key is missing or has invalid fields" };
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(parsed.data.o);
  } catch {
    return { error: "Pairing key must contain a valid https:// address" };
  }
  if (parsedUrl.protocol !== "https:") {
    return { error: "Pairing key must use https://" };
  }
  return {
    code: parsed.data.c,
    ...(parsed.data.n !== undefined ? { name: parsed.data.n } : {}),
    origin: parsedUrl.origin,
    proof: parsed.data.p,
  };
}

/** Strips `.local`/`.lan` suffixes and an optional leading `<Owner Name>'s ` possessive prefix. */
export function cleanComputerName(raw: string, ownerName?: string): string {
  let cleaned = raw
    .trim()
    .replace(/\.(local|lan)$/iu, "")
    .trim();
  const owner = ownerName?.trim();
  if (owner !== undefined && owner !== "") {
    const escaped = owner.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    cleaned = cleaned
      .replace(new RegExp(`^${escaped}['’]s\\s+`, "iu"), "")
      .trim();
  }
  return (cleaned === "" ? "Mac" : cleaned).slice(0, 80);
}

let cachedFriendlyName: string | undefined;

export async function detectFriendlyComputerName(): Promise<string> {
  if (cachedFriendlyName !== undefined) {
    return cachedFriendlyName;
  }
  let ownerName: string | undefined;
  if (hostPlatform.asksFullDiskAccess) {
    try {
      const full = (await execOk(["/usr/bin/id", "-F"])).trim();
      if (full !== "") {
        ownerName = full;
      }
    } catch {
      // Fall back to os.userInfo below.
    }
  }
  if (ownerName === undefined) {
    try {
      const u = userInfo().username.trim();
      if (u !== "") {
        ownerName = u;
      }
    } catch {
      // Ignore if unavailable.
    }
  }
  if (hostPlatform.asksFullDiskAccess) {
    try {
      const out = (
        await execOk(["/usr/sbin/scutil", "--get", "ComputerName"])
      ).trim();
      if (out !== "") {
        cachedFriendlyName = cleanComputerName(out, ownerName);
        return cachedFriendlyName;
      }
    } catch {
      // Fall back to hostname below.
    }
  }
  cachedFriendlyName = cleanComputerName(hostname(), ownerName);
  return cachedFriendlyName;
}
