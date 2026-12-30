import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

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
});
const Envelope = z.strictObject({
  box: z.base64().min(40),
  counter: z.int().positive(),
});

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
  raw: unknown
) {
  const parsed = Envelope.safeParse(raw);
  if (!parsed.success) return undefined;
  const { counter, box } = parsed.data;
  const path = pathOf(grant);
  const credential = DirectGrant.safeParse(readJsonIfThere<unknown>(path));
  if (!credential.success || counter <= credential.data.counter)
    return undefined;
  const { origin, activityProof } = credential.data;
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
  writePrivate(path, JSON.stringify({ ...credential.data, counter }));
  return {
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
