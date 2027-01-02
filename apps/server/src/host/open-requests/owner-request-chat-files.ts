import { chatFileTokenOf } from "../../core/chat-file-token";
import type { RecentMessage, StoredDraft } from "../../memory/asks/draft";
import { shownRecentFileNameOf } from "../../memory/asks/draft";

/** A request read mints tokens for archived chat files and cleans opaque UUID filenames; the asked line and approved draft remain untouched. */
export function withRequestChatFiles<C extends object>(
  requestForOwner: C & { draft?: StoredDraft | null },
  token = chatFileTokenOf
): C & { draft?: StoredDraft | null } {
  const { draft } = requestForOwner;
  if (
    draft === undefined ||
    draft === null ||
    draft.channel === undefined ||
    draft.channel === "" ||
    draft.chat === undefined ||
    draft.chat === ""
  ) {
    return requestForOwner;
  }
  const source = draft.channel;
  const { chat } = draft;
  const fileOf = (file: RecentMessage["file"], id?: string) => {
    if (!file) {
      return file;
    }
    const cleaned = {
      ...file,
      name: shownRecentFileNameOf(file.name, file.kind),
    };
    return id !== undefined && id !== ""
      ? {
          ...cleaned,
          token: token({ c: chat, i: id, p: { file: 0 }, s: source }),
        }
      : cleaned;
  };
  return {
    ...requestForOwner,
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
