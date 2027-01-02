import { clock, MIN } from "../../core/clock";
import { fileAt, foldersOf, onFileChange } from "../../core/file-trigger";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import type { SourceName } from "../../core/source-name";
import { deletionsNow } from "../../memory/corrections/corrections";
import { indexChatsOnce } from "../../memory/search/search";
import { FILES } from "../../memory/store/memory-paths";
import { filesReadSince } from "../../memory/units/gather";
import { readFiles } from "../../memory/units/read-files";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import {
  CHATS_CHANGED,
  COPY_NOW_DIR,
  MESSAGES_ARRIVED,
} from "../../sources/archive/archived";
import {
  joinMatrixRoom,
  matrixService,
  readMatrixSync,
} from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import { healBridges } from "../bridges/bridges";
import { PORTAL_JOINS } from "../bridges/portal-joins";
import { supervisedJob } from "../health/job-status";
import { readNetworkIntegrationReads } from "../integrations/integrations";
import type { ChatChangedFact } from "./chat-changes";
import { readChatLeases } from "./chat-leases";
import { CHAT_MARKS, CHAT_READ_THROUGH, chatOf } from "./chat-marks";
import type { ChatSyncDeps } from "./chat-sync-passes";
import {
  applySyncAnswer,
  changedPass,
  expireTyping,
  filesPass,
  IMESSAGE_TYPING_EVERY_MS,
  imessageTypingPass,
  inPlacePass,
  joinInvitedPortals,
  MATRIX_SYNC_CURSOR,
  openChatChanges,
  reachPass,
  recordChatChanges,
  refsHeard,
  syncCursorOf,
  translationsPass,
} from "./chat-sync-passes";
import {
  messageNotifyControllerOf,
  messageNotifyDepsNow,
} from "./message-notify";
import { readLandedChats } from "./message-translations";
import { networkReachesOf } from "./network-reach";

export {
  applySyncAnswer,
  changedPass,
  expireTyping,
  filesPass,
  freshenChannel,
  IMESSAGE_TYPING_EVERY_MS,
  imessageTypingPass,
  inPlacePass,
  joinInvitedPortals,
  openChatChanges,
  reachPass,
  recordChatChanges,
  translationsPass,
  TYPING_MS,
} from "./chat-sync-passes";
export type { ChatSyncDeps } from "./chat-sync-passes";

// `chat-sync` (`bun life chat-sync`, supervised on both systems, on Windows once a messaging server is there): the one writer of `chat-changes.sqlite`, the
// `chat.changed` facts his app's held poll reads. Its producers, each on its own trigger so none waits on another:
// - Matrix `/sync` as him: typing and receipts of the bridged rooms he joined, and a copy ask for a room whose timeline
//   moved (the archive alone copies: this never calls a store's `copy()`). Rooms become chats through each source's
//   `chatOfRoom`. Resumes from the stored `next_batch`. After each answer joins his invited portals, read at the
//   homeserver, only behind the portal joins gate.
// - Each source's `changed`, on the archive's stamps; an in-place store's (`inPlaceFiles`) read by stat, its `changed`
//   and `inPlace` fingerprints diffed against the stored ones.
// - What Life read off files (`memory/files.jsonl`): a voice note heard, so its chat's open page shows its words.
// - The messages translated for him (`message-translations.ts`): the chats whose translations landed.
// - Network reach on a 30 s timer; the search index's build on its own, sliced, never awaited by the `/sync` loop.
// After each commit it rewrites `CHAT_CHANGES_WRITTEN`, the stamp the held poll waits on.

const {
  HOMESERVER_URL,
  memberNamesOf,
  OWNER,
  readInvitedRooms,
  readOwnerAccount,
} = matrixService;
const typingSource = () =>
  SOURCES.find((d) => Boolean(d.messaging?.readTyping));

export const account = () => {
  const { token } = readOwnerAccount();
  return token !== undefined && token !== ""
    ? { homeserver: HOMESERVER_URL, token }
    : undefined;
};

/** The messaging sources he turned on. */
const messagingSources = () =>
  enabledSources().flatMap((d) =>
    d.messaging ? [{ messaging: d.messaging, name: d.name }] : []
  );

/**
 * A file's ref names no chat on most networks, so its source's recent messages are read for it: a few files a day.
 * An older file is read only by hand; its page has its words when next opened.
 */
export const chatsOfFilesIn = (
  sources: readonly Pick<Descriptor, "messaging" | "name">[],
  refs: ReadonlySet<string>,
  readOf: (s: { name: SourceName }) => Pick<SourceEvent, "chat" | "files">[]
): { chat: string; source: SourceName }[] =>
  sources.flatMap((s) => {
    if (!(s.messaging && [...refs].some((r) => r.startsWith(`${s.name}:`)))) {
      return [];
    }
    const keyOf = s.messaging.readChatKeyOf();
    const chats = readOf(s)
      .filter((e) => (e.files ?? []).some((f) => refs.has(f.ref)))
      .map((e) => keyOf(e.chat));
    return [...new Set(chats)].map((chat) => ({ chat, source: s.name }));
  });

export const chatSyncDepsNow = (): ChatSyncDeps => ({
  chatsOfFiles: (refs) =>
    chatsOfFilesIn(enabledSources(), refs, ({ name }) => {
      const d = SOURCES.find((x) => x.name === name);
      return d && "read" in d ? (d.read?.(filesReadSince()) ?? []) : [];
    }),
  copyNowDir: COPY_NOW_DIR,
  elapsed: () => performance.now(),
  files: readFiles,
  imessageTyping: (chat) =>
    typingSource()?.messaging?.readTyping?.(chat) ?? Promise.resolve(false),
  index: () => indexChatsOnce(messagingSources(), deletionsNow()),
  invited: (): string[] => readInvitedRooms(OWNER),
  join: (room) => {
    const at = account();
    return at
      ? joinMatrixRoom(room, at)
      : Promise.reject(new Error("no homeserver account"));
  },
  leases: readChatLeases,
  messageNotify: messageNotifyControllerOf(
    messageNotifyDepsNow(messagingSources)
  ),
  namesOf: (room, users) => memberNamesOf(room, users),
  now: (): number => clock().getTime(),
  onProofChanged: () => healBridges(),
  owner: OWNER,
  path: CHAT_CHANGES,
  portalJoins: PORTAL_JOINS,
  reaches: async () =>
    networkReachesOf(await readNetworkIntegrationReads(clock())),
  sources: messagingSources,
  stamp: CHAT_CHANGES_WRITTEN,
  sync: (since) => {
    const at = account();
    return at ? readMatrixSync(since, at) : Promise.resolve(undefined);
  },
  translations: (after) => readLandedChats(after),
});

/** How often typing is checked for its lapse, and network reach read. */
const TYPING_EVERY_MS = 1000;
const REACH_EVERY_MS = 30_000;
/** How long the `/sync` loop waits after a failed call, or while he has no homeserver account. */
const SYNC_RETRY_MS = 30_000;
/** How often one portal is joined at most: Synapse takes one join per 10 s of a user (`rc_joins.local`). */
const JOIN_EVERY_MS = 12_000;
/** How often an in-place store's files are stat'ed, and the fallback beside it. */
const IN_PLACE_STAT_MS = 500;
const IN_PLACE_FALLBACK_MS = 5000;

/**
 * Starts every producer; returns its stop. The `/sync` loop, the archive's stamps, each in-place store's stat trigger,
 * the typing lapse, network reach and the search index each run on their own, none awaited by another.
 */
export function startChatSync(deps: ChatSyncDeps = chatSyncDepsNow()) {
  const db = openChatChanges(deps.path);
  let isStopped = false;
  // The search index: sliced, yielding between slices so a `/sync` answer is never held behind a build.
  let isIndexing = false;
  let isIndexAgain = false;
  const indexSoon = (): void => {
    if (isIndexing) {
      isIndexAgain = true;
      return;
    }
    isIndexing = true;
    isIndexAgain = false;
    const slice = async (): Promise<void> => {
      if (isStopped) {
        isIndexing = false;
        return;
      }
      const result = await indexJob.run();
      if (result?.ok === true && !result.value.isDone) {
        setTimeout(() => {
          void slice();
        }, 0);
        return;
      }
      isIndexing = false;
      if (isIndexAgain) {
        indexSoon();
      }
    };
    setTimeout(() => {
      void slice();
    }, 0);
  };
  const indexJob = supervisedJob({
    every: MIN,
    name: "chat-sync.index",
    persistRuns: false,
    run: () => deps.index(),
  });

  // The service lock owns this producer; each long poll publishes its own outcome.
  const tried = new Set<string>();
  let joinedAt = Number.NEGATIVE_INFINITY;
  const syncJob = supervisedJob({
    every: SYNC_RETRY_MS,
    isQuietWhileFailing: true,
    name: "chat-sync.sync",
    run: async (): Promise<boolean> => {
      const answer = await deps.sync(syncCursorOf(db, MATRIX_SYNC_CURSOR));
      if (!isStopped && answer) {
        applySyncAnswer(db, deps, answer);
        if (deps.elapsed() - joinedAt >= JOIN_EVERY_MS) {
          joinInvitedPortals(deps, tried);
          joinedAt = deps.elapsed();
        }
      }
      return Boolean(answer);
    },
  });
  const isRunning = (): boolean => !isStopped;
  void (async (): Promise<void> => {
    while (isRunning()) {
      const result = await syncJob.run();
      if (isRunning() && !(result?.ok === true && result.value)) {
        await Bun.sleep(SYNC_RETRY_MS);
      }
    }
  })();

  const notifyForChats = (
    refs: readonly string[],
    changeKind: "edit" | "message"
  ): void => {
    const controller = deps.messageNotify;
    if (!controller || refs.length === 0) {
      return;
    }
    void controller
      .onChatsMoved(refs)
      .then((approved) => {
        if (isStopped || approved.size === 0) {
          return;
        }
        const facts: Omit<ChatChangedFact, "at">[] = [...approved].map(
          ([chat, notify]) => ({
            changes: [changeKind],
            chat,
            notify,
            source: chatOf(chat).source,
          })
        );
        recordChatChanges(db, deps, facts);
      })
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "chat-sync.notify" });
      });
  };
  const dismissSoon = (): void => {
    const controller = deps.messageNotify;
    if (!controller) {
      return;
    }
    void controller.checkDismissals().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "chat-sync.notify-dismiss" });
    });
  };

  const changed = supervisedJob({
    every: MIN,
    name: "chat-sync.changed",
    persistRuns: false,
    run: (): void => {
      const moved = changedPass(db, deps, deps.sources());
      notifyForChats(moved, "message");
      indexSoon();
    },
  }).run;
  let heard = refsHeard(deps.files());
  const filesRead = supervisedJob({
    every: MIN,
    name: "chat-sync.files",
    persistRuns: false,
    run: (): void => {
      heard = filesPass(db, deps, heard);
    },
  }).run;
  const translated = supervisedJob({
    every: MIN,
    name: "chat-sync.translations",
    persistRuns: false,
    run: (): void => {
      translationsPass(db, deps);
    },
  }).run;
  const stops = [
    ...foldersOf([MESSAGES_ARRIVED, CHATS_CHANGED]).map((f) =>
      onFileChange({
        debounceMs: 50,
        fallbackMs: MIN,
        job: "chat-sync.changed",
        ...f,
        run: async (): Promise<void> => {
          await changed();
        },
      })
    ),
    onFileChange({
      debounceMs: 50,
      fallbackMs: MIN,
      job: "chat-sync.files",
      ...fileAt(FILES),
      run: async (): Promise<void> => {
        await filesRead();
      },
    }),
    onFileChange({
      debounceMs: 50,
      fallbackMs: MIN,
      job: "chat-sync.translations",
      ...fileAt(MESSAGE_TRANSLATIONS_WRITTEN),
      run: async (): Promise<void> => {
        await translated();
      },
    }),
    // Cross-device dismissal: reads in Life, "Mark as read" from a notification, and new mutes/archives.
    ...foldersOf([CHAT_READ_THROUGH, CHAT_MARKS]).map((f) =>
      onFileChange({
        debounceMs: 50,
        fallbackMs: MIN,
        job: "chat-sync.notify-dismiss",
        ...f,
        run: (): Promise<void> => {
          dismissSoon();
          return Promise.resolve();
        },
      })
    ),
    // ponytail: the in-place stores are those on at start; a source turned on later is read at the next restart.
    ...deps.sources().flatMap((s) =>
      s.messaging.inPlace
        ? (() => {
            const pass = supervisedJob({
              every: IN_PLACE_FALLBACK_MS,
              name: `chat-sync.in-place.${s.name}`,
              run: (): void => {
                const res = inPlacePass(db, deps, s);
                notifyForChats(res.arrived, "message");
                // In-place edits cover reactions on iMessage/WhatsApp.
                notifyForChats(res.edited, "edit");
                if (res.receipts.length > 0) {
                  dismissSoon();
                }
                indexSoon();
              },
            });
            return foldersOf(s.messaging.inPlaceFiles ?? []).map((f) =>
              onFileChange({
                debounceMs: 50,
                fallbackMs: IN_PLACE_FALLBACK_MS,
                job: "chat-sync.in-place",
                ...f,
                run: async (): Promise<void> => {
                  await pass.run();
                },
                statEveryMs: IN_PLACE_STAT_MS,
              })
            );
          })()
        : []
    ),
  ];
  const typingJob = supervisedJob({
    every: TYPING_EVERY_MS,
    name: "chat-sync.typing",
    run: (): void => expireTyping(db, deps),
  });
  const typing = setInterval(() => {
    void typingJob.run();
  }, TYPING_EVERY_MS);
  const imessageTyping = new Map<string, boolean>();
  const readTypingJob = supervisedJob({
    every: IMESSAGE_TYPING_EVERY_MS,
    name: "chat-sync.imessage-typing",
    run: (): Promise<void> => imessageTypingPass(db, deps, imessageTyping),
  });
  const readTyping = setInterval(() => {
    void readTypingJob.run();
  }, IMESSAGE_TYPING_EVERY_MS);
  const reach = supervisedJob({
    every: REACH_EVERY_MS,
    name: "chat-sync.reach",
    run: (): Promise<void> => reachPass(db, deps),
  }).run;
  const reaches = setInterval(() => {
    void reach();
  }, REACH_EVERY_MS);
  void reach();
  indexSoon();
  // Seed on first run or run bounded 5-minute startup catch-up without blocking sync.
  void deps.messageNotify?.startupCatchUp().catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "chat-sync.notify-startup" });
  });
  return (): void => {
    isStopped = true;
    deps.messageNotify?.stop();
    clearInterval(typing);
    clearInterval(readTyping);
    clearInterval(reaches);
    for (const s of stops) {
      s();
    }
  };
}
