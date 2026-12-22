import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { clock, isMeasuredCopy } from "./clock";

/** The first `n` hex of a hash of `s`: how ids and content hashes are made. */
export const digest = (algo: string, s: string | Uint8Array, n: number) =>
  createHash(algo).update(s).digest("hex").slice(0, n);

/** SHA-256 hex shared by Life's host and the voice server's token authentication. */
export const sha256Hex = (data: string | ArrayBuffer | Uint8Array) =>
  sha256Hasher().update(data).digest("hex");

/** The one streaming SHA-256 constructor; multipart callers keep their existing byte order. */
export const sha256Hasher = () => new Bun.CryptoHasher("sha256");

/** How much of a file is hashed before anything else waiting in the process gets its turn. */
const HASH_TURN = 8_000_000;

/** A file's sha256, read as a stream; a large one never holds the server (Bun's file stream alone gives no other work a turn). */
export async function sha256Of(path: string) {
  const hasher = sha256Hasher();
  let since = 0;
  for await (const chunk of Bun.file(path).stream()) {
    hasher.update(chunk);
    since += chunk.length;
    if (since >= HASH_TURN) {
      since = 0;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
  }
  return hasher.digest("hex");
}

let idsMade = 0;
/**
 * A new id, `<prefix>_` and 12 hex: random, but in a measured copy (`isMeasuredCopy`) a hash of its instant, the prefix
 * and how many ids this process made before, so a frozen copy or a replay run again sees the same ids and its
 * requests replay.
 */
export function newId(prefix: string) {
  idsMade += 1;
  const hex = isMeasuredCopy()
    ? digest(
        "sha256",
        `${process.env.LIFE_NOW ?? clock().toISOString()} ${idsMade} ${prefix}`,
        12
      )
    : randomBytes(6).toString("hex");
  return `${prefix}_${hex}`;
}

/** Constant-time byte equality, never for an empty secret. */
export function sameSecret(
  given: string | Uint8Array,
  want: string | Uint8Array
) {
  const [x, y] = [Buffer.from(given), Buffer.from(want)];
  return y.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}
