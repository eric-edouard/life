import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJsonIfThere } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { SECRET_DIRS, writePrivate } from "../../core/secret";

const pathOf = (grant: string) =>
  join(SECRET_DIRS.activityBindings, `direct-${sha256Hex(grant)}`);

const DirectGrant = z.strictObject({
  activityProof: z.base64url().length(43),
  counter: z.int().nonnegative(),
  origin: z.string(),
  pendingUntil: z.int().positive().optional(),
});
const Envelope = z.strictObject({
  box: z.base64().min(40),
  counter: z.int().positive(),
});

const Confirmation = z.strictObject({ confirm: z.literal(true) });

export function needsActivityProof(grant: string) {
  try {
    const raw = readJsonIfThere<unknown>(pathOf(grant));
    return (
      raw === undefined || DirectGrant.parse(raw).pendingUntil !== undefined
    );
  } catch {
    // An unreadable credential proves neither eligibility nor successful confirmation.
    return undefined;
  }
}

/** Reopening setup during the five minutes must not invalidate an in-flight confirmation. */
export function stageActivityProof(
  grant: string,
  origin: string,
  lifetime: number
) {
  const path = pathOf(grant);
  const now = clock().getTime();
  const previous = DirectGrant.optional().parse(readJsonIfThere<unknown>(path));
  if (previous) {
    if (previous.pendingUntil === undefined) return undefined;
    if (previous.pendingUntil > now && previous.origin === origin)
      return {
        activityProof: previous.activityProof,
        pendingUntil: previous.pendingUntil,
      };
  }
  const pending = {
    activityProof: randomBytes(32).toString("base64url"),
    counter: 0,
    origin,
    pendingUntil: now + lifetime,
  };
  writePrivate(path, JSON.stringify(pending));
  return pending;
}

/** Only the local QR carries this credential. OAuth and HTTPS can both be visible to a terminating proxy. */
export function createActivityProof(
  grant: string,
  origin: string,
  activityProof: string
) {
  writePrivate(
    pathOf(grant),
    JSON.stringify({ activityProof, counter: 0, origin })
  );
}

export function forgetActivityProof(grant: string) {
  try {
    rmSync(pathOf(grant), { force: true });
  } catch {
    // The grant is already gone. Never block revocation on cleanup.
    log("voice.write", { phase: "failed", what: "forgetActivityProof" });
  }
}

/** Under the OAuth writer lock, consume a fresh authenticated counter before any side effect. */
export function openActivityRequest(
  grant: string,
  clientId: string,
  method: string,
  raw: unknown,
  confirmationOrigin?: string
) {
  const parsed = Envelope.safeParse(raw);
  if (!parsed.success) return undefined;
  const { counter, box } = parsed.data;
  const path = pathOf(grant);
  const credential = DirectGrant.safeParse(readJsonIfThere<unknown>(path));
  if (!credential.success || counter <= credential.data.counter)
    return undefined;
  const { origin, activityProof, pendingUntil } = credential.data;
  if (method === "POST") {
    if (origin !== confirmationOrigin) return undefined;
  } else if (pendingUntil !== undefined) return undefined;
  const key = Buffer.from(activityProof, "base64url");
  const bytes = Buffer.from(box, "base64");
  if (bytes.toString("base64") !== box) return undefined;
  const context = ["activity-v1", method, origin, clientId, counter];
  let input: unknown;
  try {
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    cipher.setAuthTag(bytes.subarray(-16));
    input = JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(12, -16)),
        cipher.final(),
      ]).toString("utf8")
    );
  } catch {
    return undefined;
  }
  if (method === "POST" && !Confirmation.safeParse(input).success)
    return undefined;
  // Promotion and counter advance are one atomic write. Retrying a lost reply uses the same proof.
  const expired =
    pendingUntil !== undefined && pendingUntil <= clock().getTime();
  writePrivate(
    path,
    JSON.stringify({
      activityProof,
      origin,
      counter,
      ...(expired && { pendingUntil }),
    })
  );
  return {
    expired,
    input,
    seal(status: number, reply: object) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify([...context, box, status])));
      const bytes = Buffer.concat([
        nonce,
        cipher.update(JSON.stringify(reply)),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return { box: bytes.toString("base64") };
    },
  };
}
