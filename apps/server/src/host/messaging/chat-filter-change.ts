import { z } from "zod";

import { digest, newId } from "../../core/hash";
import { notDone } from "../../core/refused";
import type { ChatFilter, ChatMarksFile } from "../../records/chat-mark";
import {
  CHAT_FILTERS_MAX,
  DEFAULT_CHAT_FILTERS,
  FILTER_WORDS_MAX,
} from "../../records/chat-mark";

// His changes to his chat filters (glossary), as `changeLocalChatState` applies them. Pure: nothing here reads a meaning
// into his words.

/** One change of one filter: with no `id` it adds `words`; with one it rewords it, turns it on or off, or removes it. */
export const ChatFilterChange = z
  .object({
    id: z.string().startsWith("cf_").optional(),
    on: z.boolean().optional(),
    remove: z.literal(true).optional(),
    words: z.string().trim().min(1).max(FILTER_WORDS_MAX).optional(),
  })
  .strict();
export type ChatFilterChange = z.infer<typeof ChatFilterChange>;

/** His filters now: his own once he changed one, else the default. */
export const chatFiltersOf = (
  file: Pick<ChatMarksFile, "filters">
): readonly ChatFilter[] => file.filters ?? DEFAULT_CHAT_FILTERS;

/** A filter's words as a reading names them: other words are a filter no chat was judged by yet. */
export const filterDigestOf = (f: Pick<ChatFilter, "words">) =>
  digest("sha256", f.words, 12);

const addedTo = (
  filters: readonly ChatFilter[],
  { on = true, remove, words }: ChatFilterChange
) => {
  if (words === undefined || words === "" || remove === true) {
    throw notDone("a new filter needs its words.");
  }
  if (filters.length >= CHAT_FILTERS_MAX) {
    throw notDone(`${CHAT_FILTERS_MAX} filters at most; remove one first.`);
  }
  return {
    filters: [...filters, { id: newId("cf"), on, words }],
    line: `added the chat filter "${words}"${on ? "" : ", off"}`,
  };
};

/** The filters after `c`, and the action log's line for it; refused with words when it names no filter or says nothing. */
export function filtersAfter(
  filters: readonly ChatFilter[],
  c: ChatFilterChange
): { filters: readonly ChatFilter[]; line: string } {
  const isTaken = filters.some(
    (f) => f.id !== c.id && f.words.toLowerCase() === c.words?.toLowerCase()
  );
  if (isTaken) {
    throw notDone("another filter already says that.");
  }
  if (c.id === undefined || c.id === "") {
    return addedTo(filters, c);
  }
  const was = filters.find((f) => f.id === c.id);
  if (!was) {
    throw notDone(`no chat filter "${c.id}".`);
  }
  if (c.remove === true) {
    if (c.on !== undefined || (c.words !== undefined && c.words !== "")) {
      throw notDone("remove takes no other field.");
    }
    return {
      filters: filters.filter((f) => f !== was),
      line: `removed the chat filter "${was.words}"`,
    };
  }
  if (c.on === undefined && (c.words === undefined || c.words === "")) {
    throw notDone("say the filter's words, on or remove.");
  }
  const now = { ...was, on: c.on ?? was.on, words: c.words ?? was.words };
  const said = [
    ...(now.words === was.words ? [] : [`reworded to "${now.words}"`]),
    ...(now.on === was.on ? [] : [`turned ${now.on ? "on" : "off"}`]),
  ];
  return {
    filters: filters.map((f) => (f === was ? now : f)),
    line: `chat filter "${was.words}" ${said.join(", ")}`,
  };
}
