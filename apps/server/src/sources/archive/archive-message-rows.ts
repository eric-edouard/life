interface WhatsappSaying {
  at: string;
  chat: string | null;
  chatName: string | null;
  fromMe: number;
  senderName: string | null;
  text: string;
}

/** One version of a WhatsApp message (`shared`: its key names two of the store's rows, an old version never re-added). */
interface WhatsappMessageVersion extends WhatsappSaying {
  id: string;
  media: string;
  seenAt: string;
  sender: string | null;
  shared: number;
  type: number;
}

/** One version of a WhatsApp call's details (its length lands only once it ends). */
interface WhatsappCallVersion {
  chat: string | null;
  details: Uint8Array;
  id: string;
  seenAt: string;
}

/** One `message_details` row: a message version's details, `key` its message (a bridged `eventId`, WhatsApp's `id`). */
export interface MessageDetail {
  chat: string | null;
  editedAt: string | null;
  key: string;
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
  seenAt: string;
  stream: number;
  thumbnail: string | null;
}

/** An export's message row (`export:<hex>/<ms>/<n>`, chat `export:<hex>`). */
export type WhatsappExportMessage = Omit<WhatsappMessageVersion, "shared">;

/** What an export's import compares with: one held export row's saying (an export row always names its chat and sender). */
export interface WhatsappExportSaying extends WhatsappSaying {
  chat: string;
  senderName: string;
}

/** The WhatsApp archive's writes and the reads its copier and export import compare with. */
export interface WhatsappArchive {
  appendCalls: (
    calls: readonly WhatsappCallVersion[],
    isFull: boolean
  ) => number;
  appendDetails: (details: readonly MessageDetail[]) => number;
  appendExportMessages: (messages: readonly WhatsappExportMessage[]) => number;
  /** A routine pass adds a version unless it repeats its message's latest (#1928); an older store (`isFull`) fills gaps only. */
  appendMessages: (
    versions: readonly WhatsappMessageVersion[],
    isFull: boolean
  ) => number;
  /** The archive rowid of a message's first version (`message_details.stream`). */
  firstVersionStream: (chat: string | null, id: string) => number | undefined;
  hasCalls: () => boolean;
  hasExportSaying: (message: WhatsappExportSaying, within: number) => boolean;
  /** The earliest and newest copied (not exported) message's instant. */
  nativeSpan: () => { first?: string; last?: string };
}
