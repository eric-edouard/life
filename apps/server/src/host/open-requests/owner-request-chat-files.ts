import { chatFileTokenOf } from "../../core/chat-file-token";
import { REMOVED_MARK } from "../../core/redact";
import type { RecentMessage, StoredDraft } from "../../memory/asks/draft";
import { shownRecentFileNameOf } from "../../memory/asks/draft";
import { isPaymentCard } from "../../memory/asks/needs";
import { mailLineOf } from "../../memory/owner-requests/draft-ask";
import { readMessageById } from "../../memory/units/message-by-id";
import { messageWordsOf } from "../../memory/units/read-files";
import type { SourceEvent } from "../../records/source";
import type { Caller } from "../connector/tool-call";
import { isOwnersApp } from "../connector/tool-call";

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

/**
 * A card with the chat lines beside its draft as the owner's chat has them, on his own phone and Mac app only: the
 * stored card, and so every model, keeps them redacted. A line he deleted since, or one no source can open, stays as stored.
 */
export const withOwnChatWords =
  (
    call: Pick<Caller, "isHisPhone" | "isMacApp">,
    read: typeof readMessageById = readMessageById
  ) =>
  <C extends object>(
    card: C & { draft?: StoredDraft | null } & Parameters<
        typeof isPaymentCard
      >[0]
  ): C & { draft?: StoredDraft | null } => {
    const { draft } = card;
    // A payment card names only the payee details its evidence proves (`payment-card-prose.ts`).
    if (
      !isOwnersApp(call) ||
      draft === undefined ||
      draft === null ||
      isPaymentCard(card)
    ) {
      return card;
    }
    const { channel, onMessage, quoted, recent } = draft;
    const ownOf = (
      text: string | undefined,
      id: string | undefined,
      wordsOf: (e: SourceEvent) => string
    ) => {
      if (
        text === undefined ||
        id === undefined ||
        channel === undefined ||
        !REMOVED_MARK.test(text)
      ) {
        return text;
      }
      const found = read({ message: id, source: channel });
      return found.found && found.event.deleted !== true
        ? wordsOf(found.event)
        : text;
    };
    const wholeOf = (e: SourceEvent) => messageWordsOf(e.text);
    return {
      ...card,
      draft: {
        ...draft,
        // A mail's one line is of the message it replies to, and has no id of its own.
        ...(recent && {
          recent: recent.map((m) => ({
            ...m,
            text:
              m.id === undefined
                ? ownOf(m.text, onMessage, mailLineOf)
                : ownOf(m.text, m.id, wholeOf),
          })),
        }),
        ...(quoted && {
          quoted: {
            ...quoted,
            subject: ownOf(quoted.subject, onMessage, (e) => e.chatName ?? ""),
            text:
              ownOf(quoted.text, onMessage, (e) =>
                draft.reaction === undefined
                  ? wholeOf(e).slice(0, 300)
                  : wholeOf(e)
              ) ?? quoted.text,
          },
        }),
      },
    };
  };
