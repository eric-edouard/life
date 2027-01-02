// Mints a token; only its hash goes into the server env. Rotate by minting again.
//   bun run mint-token              the local proxy token, DEVICE_TOKEN_HASH
//   bun run mint-token life         Life's own token (its secrets.json), LIFE_TOKEN_HASH: only the routes Life calls
//   bun run mint-token read         a reader's token, READ_TOKEN_HASH: the contract's reads
//   bun run mint-token corrections  a reader's token, CORRECTIONS_TOKEN_HASH: reads and corrections
//                                   (docs/voice-source.md)
import { randomBytes } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";

import { parseScriptArgs } from "../../../scripts/shared/script-cli";

const KINDS = {
  corrections: ["the reader's settings", "CORRECTIONS_TOKEN_HASH"],
  device: ["the local connector only", "DEVICE_TOKEN_HASH"],
  life: ["Life's secrets.json", "LIFE_TOKEN_HASH"],
  map: ["the voice map URL fragment", "MAP_TOKEN_HASH"],
  read: ["the reader's settings", "READ_TOKEN_HASH"],
} as const;

const KINDS_MAP = new Map<string, readonly [string, string]>(
  Object.entries(KINDS)
);

export function mintToken(kind: string) {
  const entry = KINDS_MAP.get(kind);
  if (!entry) {
    throw new Error(`mint-token ${Object.keys(KINDS).join("|")}`);
  }
  const [where, variable] = entry;
  const token = randomBytes(32).toString("base64url");
  return { hash: sha256Hex(token), token, variable, where };
}

if (import.meta.main) {
  const {
    positionals: [kind = "device"],
  } = parseScriptArgs({ allowPositionals: true });
  const { hash, token, variable, where } = mintToken(kind);
  process.stdout.write(
    `token (put it in ${where}, store it nowhere else): ${token}\n`
  );
  process.stdout.write(`${variable}=${hash}\n`);
}
