import { join } from "node:path";
import { z } from "zod";
import { readJson } from "../core/files";
import { OUT } from "./memory-files";

// The one-to-one chats he has written in, by chat key: rebuilt whole each night with the exchange counts
// (`hisChatsOf`, `writeExchangeCounts`), read by the matter gates (`matterGatesOf`, `isOneOfHisOf`). Its own small
// file, so the desk's tick never parses the counts.

export const HIS_CHATS = join(OUT, "his-chats.json");

/** The chats `hisChatsOf` wrote last night; none before the first night (then a reply owed is his by its people only). */
export const readHisChats = () =>
  new Set(z.array(z.string()).safeParse(readJson(HIS_CHATS)).data ?? []);
