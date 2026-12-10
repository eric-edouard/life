import { chatFileTokenOf } from "../../core/chat-file-token";
import type { RecentMessage, StoredDraft } from "../../memory/asks/draft";

/** A decision read mints tokens for archived chat files; the asked line and approved draft remain untouched. */
export function withDecisionChatFiles<C extends object>(
  decision: C & { draft?: StoredDraft | null },
  token = chatFileTokenOf
): C & { draft?: StoredDraft | null } {
  const { draft } = decision;
  if (!(draft?.channel && draft.chat)) {
    return decision;
  }
  const source = draft.channel;
  const { chat } = draft;
  const fileOf = (file: RecentMessage["file"], id?: string) =>
    file && id
      ? { ...file, token: token({ c: chat, i: id, p: { file: 0 }, s: source }) }
      : file;
  return {
    ...decision,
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
