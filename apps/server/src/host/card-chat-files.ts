import { chatFileTokenOf } from "../core/chat-file-token";
import type { Decision } from "../memory/decisions/life-decisions";
import type { RecentMessage } from "../memory/draft";

/** A card read mints tokens for archived chat files; the asked line and approved draft remain untouched. */
export function withCardChatFiles<C extends Partial<Decision>>(
  card: C,
  token = chatFileTokenOf
): C {
  const { draft } = card;
  if (!(draft?.channel && draft.chat)) {
    return card;
  }
  const source = draft.channel;
  const { chat } = draft;
  const fileOf = (file: RecentMessage["file"], id?: string) =>
    file && id
      ? { ...file, token: token({ c: chat, i: id, p: { file: 0 }, s: source }) }
      : file;
  return {
    ...card,
    draft: {
      ...draft,
      ...(draft.recent
        ? {
            recent: draft.recent.map((m) => ({
              ...m,
              file: fileOf(m.file, m.id),
            })),
          }
        : {}),
      ...(draft.quoted
        ? {
            quoted: {
              ...draft.quoted,
              file: fileOf(draft.quoted.file, draft.onMessage),
            },
          }
        : {}),
    },
  };
}
