import { z } from "zod";

import { AGENT_WORD } from "./life-names";
import { PLUGIN_ID_PATTERN } from "./plugin-id";

const SOURCED_CHAT = "chat:";
const MESSAGE = "msg:";

/** Every source's name in schema/wire order (the one dependency-safe source inventory driving `SourceName` and `Settings`). */
export const SOURCE_NAMES = [
  "voice",
  "line",
  "instagram",
  "messenger",
  "linkedin",
  "telegram",
  "whatsapp",
  "imessage",
  "phone",
  "mail",
  "gmail",
  "github",
  "git",
  "screen",
  "apple-health",
  "photos",
  "notes",
  "claude",
  "chatgpt",
  "told-life",
  AGENT_WORD,
] as const;

/** Where a unit or an observation comes from (built-in or plugin source id). */
export const SourceName = z.string().regex(PLUGIN_ID_PATTERN);

export type SourceName = z.infer<typeof SourceName>;

/**
 * A message ref (`msg:<source>|<id>`) or chat ref (`chat:<source>|<chat key>`): split at the first `|`, so the id
 * or key may hold anything.
 */
export function parseSourcedRef(
  id: string
):
  | { chat: string; id: string; kind: "chat"; source: SourceName }
  | { id: string; kind: "message"; message: string; source: SourceName }
  | { error: string } {
  const isChat = id.startsWith(SOURCED_CHAT);
  const prefix = isChat ? SOURCED_CHAT : MESSAGE;
  if (!id.startsWith(prefix)) {
    return { error: `"${id}" is not a sourced ref` };
  }
  const at = id.indexOf("|");
  const source = SourceName.safeParse(id.slice(prefix.length, at));
  if (!(at > 0 && source.success && at < id.length - 1)) {
    return isChat
      ? { error: `"${id}" is not a chat ref (chat:<source>|<chat key>)` }
      : { error: `"${id}" is not a message ref (msg:<source>|<message id>)` };
  }
  const rest = id.slice(at + 1);
  return isChat
    ? { chat: rest, id, kind: "chat", source: source.data }
    : { id, kind: "message", message: rest, source: source.data };
}
