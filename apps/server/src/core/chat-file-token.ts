import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { LIFE_STATE_DIR } from "./paths";
import { secretIn } from "./secret";

// A chat file token (glossary): what the phone fetches a chat message's file by (`/chat-files/<token>`). Sealed, so the
// route reads back what it names with no stored map, across restarts; it reveals nothing without the key, and a token
// changed by one byte fails to open (AES-256-GCM's tag). Its key is its own (`chatFileKey`), never the push id's.

/** The cache of a chat file's converted forms (`derived/chat-files/`, `host/http/chat-files-routes.ts`): rebuildable, never exported. */
export const CHAT_FILES = join(LIFE_STATE_DIR, "chat-files");

/** Which file of a message: its nth file, its link preview's image, its thumbnail, or the sticker it is. */
export type FilePart = { file: number } | "preview" | "thumbnail" | "sticker";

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
      z.enum(["preview", "thumbnail", "sticker"]),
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
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", keyOf(key), iv);
  const sealed = Buffer.concat([
    cipher.update(JSON.stringify(named)),
    cipher.final(),
  ]);
  return (
    PREFIX +
    Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString("base64url")
  );
}

/** What `token` names; none when it is not one Life sealed under `key` (tampered, path-shaped, another key's). */
export function chatFileOf(
  token: string,
  key = secretIn("chatFileKey")
): ChatFileNamed | undefined {
  if (!token.startsWith(PREFIX)) {
    return;
  }
  const bytes = Buffer.from(token.slice(PREFIX.length), "base64url");
  if (bytes.length <= IV + TAG) {
    return;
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
}
