import { createCipheriv, createDecipheriv, createHmac } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_STATE_DIR } from "./paths";
import { secretIn } from "./secret";

// A chat file token (glossary): what the phone fetches a chat message's file by (`/chat-files/<token>`). Sealed, so the
// route reads back what it names with no stored map, across restarts; it reveals nothing without the key, and a token
// changed by one byte fails to open (AES-256-GCM's tag). Its key is its own (`chatFileKey`), never the push id's.

/** The cache of a chat file's converted forms (`derived/chat-files/`, `host/http/chat-files-routes.ts`): rebuildable, never exported. */
export const CHAT_FILES = join(LIFE_STATE_DIR, "chat-files");

/** Which file of a message: its nth file, its link preview's image, or the sticker it is. */
export type FilePart = { file: number } | "preview" | "sticker";

/** What a token names: a message's source, chat key, read id and part. */
export interface ChatFileNamed {
  c: string;
  i: string;
  p: FilePart;
  s: string;
}

const Named = z
  .object({
    c: z.string(),
    i: z.string(),
    p: z.union([
      z.object({ file: z.int().min(0) }).strict(),
      z.enum(["preview", "sticker"]),
    ]),
    s: z.string(),
  })
  .strict();

const PREFIX = "cf_";
const IV = 12;
const TAG = 16;

const keyOf = (hex: string) => Buffer.from(hex, "hex");

/** The token naming `named`, sealed under `key` (the chat file key by default). */
export function chatFileTokenOf(
  named: ChatFileNamed,
  key = secretIn("chatFileKey")
) {
  const canonical = JSON.stringify({
    c: named.c,
    i: named.i,
    p: typeof named.p === "object" ? { file: named.p.file } : named.p,
    s: named.s,
  });
  // The domain-separated nonce depends on every plaintext byte, so only identical plaintext reuses it.
  const iv = createHmac("sha256", keyOf(key))
    .update("chat-file-iv-v1\0")
    .update(canonical)
    .digest()
    .subarray(0, IV);
  const cipher = createCipheriv("aes-256-gcm", keyOf(key), iv);
  const sealed = Buffer.concat([cipher.update(canonical), cipher.final()]);
  return (
    PREFIX +
    Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url")
  );
}

/** What `token` names; none when it is not one Life sealed under `key` (tampered, path-shaped, another key's). */
export function parseChatFileToken(
  token: string,
  key = secretIn("chatFileKey")
): ChatFileNamed | undefined {
  if (!token.startsWith(PREFIX)) {
    return undefined;
  }
  const bytes = Buffer.from(token.slice(PREFIX.length), "base64url");
  if (bytes.length <= IV + TAG) {
    return undefined;
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyOf(key),
      bytes.subarray(0, IV)
    );
    decipher.setAuthTag(bytes.subarray(-TAG));
    const text = Buffer.concat([
      decipher.update(bytes.subarray(IV, -TAG)),
      decipher.final(),
    ]).toString("utf8");
    const named = Named.safeParse(JSON.parse(text));
    return named.success ? named.data : undefined;
  } catch {
    // Tampered, or sealed under another key: GCM's tag fails.
  }
  return undefined;
}
