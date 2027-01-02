import type { FilePart } from "../../core/chat-file-token";
import type { ChatFile, ChatMessage } from "../../wire/chat-message";
import type { Deletions } from "./deletions";
import {
  blankCuts,
  cutsOn,
  fileRefOf,
  isGone,
  messageRefOf,
} from "./deletions";

// What he deleted, applied to what Messaging shows (glossary "chat message"): the one applier of the chat reads, as
// `deletedEventsOf` is of `read`. A message he deleted is gone (never shown as "deleted"); a cut blanks its words and
// shows nothing built beside it (no earlier versions, no link, no file names: `isCut`'s rule); a file deleted on its
// own is gone while its message stays. A cut is offsets on `read`'s text, which the chat readers give byte for byte.

/** The refs a deletion may name a chat message by: its `msg:` ref and its bare read id. */
const refsOf = (source: string, id: string) => [messageRefOf(source, id), id];

/** Whether he deleted a message. Pure. */
export const isChatMessageGone = (source: string, id: string, d: Deletions) =>
  refsOf(source, id).some((ref) => isGone(ref, d));

const cutsOf = (source: string, id: string, d: Deletions) =>
  refsOf(source, id).flatMap((ref) => cutsOn(ref, d));

/** Whether he cut words from a message: then nothing built beside it shows (a voice note's transcript or words). Pure. */
export const isChatMessageCut = (source: string, id: string, d: Deletions) =>
  cutsOf(source, id, d).length > 0;

/** Whether he deleted a message or cut words from it: what was read from it holds no more. Pure. */
export const isChatMessageTouched = (
  source: string,
  id: string,
  d: Deletions
) => isChatMessageGone(source, id, d) || isChatMessageCut(source, id, d);

/** `messages` as he may see them: deletions applied at read, nothing stored. Pure. */
export const chatMessagesShownOf = (
  source: string,
  messages: ChatMessage[],
  d: Deletions
): ChatMessage[] =>
  d.refs.size === 0 && d.cuts.size === 0
    ? messages
    : messages.flatMap((m) => {
        if (isChatMessageGone(source, m.id, d)) {
          return [];
        }
        const cuts = cutsOf(source, m.id, d);
        const files = m.files.filter((f) => !isGone(fileRefOf(f.ref), d));
        if (!cuts.length) {
          return [{ ...m, files }];
        }
        return [
          {
            ...m,
            files: files.map(({ name: _, ...f }) => f),
            link: null,
            // A sticker's words are its alt (its text is ""): a cut on it blanks there.
            sticker: m.sticker && {
              ...m.sticker,
              alt:
                typeof m.sticker.alt === "string" && m.sticker.alt !== ""
                  ? blankCuts(m.sticker.alt, cuts)
                  : m.sticker.alt,
            },
            text: blankCuts(m.text, cuts),
          },
        ];
      });

/**
 * The file a chat file token names, as he may see it now: none once its message is gone, the file deleted on its own, or
 * (a link preview's image) its message cut, as `chatMessagesShownOf` drops the link. Pure.
 */
export const chatFileShownOf = (
  source: string,
  id: string,
  file: ChatFile,
  part: FilePart,
  d: Deletions
): ChatFile | undefined =>
  isChatMessageGone(source, id, d) ||
  isGone(fileRefOf(file.ref), d) ||
  (part === "preview" && isChatMessageCut(source, id, d))
    ? undefined
    : file;

/** A message's versions as he may see them: none once it is gone or cut (a cut's digest matches only the text it was made on). Pure. */
export const chatVersionsShownOf = <V>(
  source: string,
  id: string,
  versions: V[],
  d: Deletions
): V[] => (isChatMessageTouched(source, id, d) ? [] : versions);

/**
 * The quote of the message a reply names: gone when he deleted it (shown "Deleted"), else its shown text, none when it
 * is cut or unread here. Pure.
 */
export function replyShownOf(
  source: string,
  parentId: string,
  parent: ChatMessage | undefined,
  d: Deletions
): { gone: true; id: string } | { id: string; preview: string | null } {
  if (isChatMessageGone(source, parentId, d)) {
    return { gone: true, id: parentId };
  }
  return {
    id: parentId,
    preview:
      parent && !isChatMessageCut(source, parentId, d) ? parent.text : null,
  };
}
