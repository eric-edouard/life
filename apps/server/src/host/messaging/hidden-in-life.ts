import { clock } from "../../core/clock";
import { SourceName } from "../../core/source-name";
import type { Party } from "../../memory/identity/party";
import {
  readMatterById,
  readMergedInto,
  readUnmergedMatters,
} from "../../memory/matters/matter-index-reads";
import { readPeople } from "../../memory/people/read-people";
import type {
  HiddenSubjects,
  MatterLinkContext,
  RequestVisibilityTarget,
} from "../../memory/reads/hidden-visibility";
import {
  affectedMatterIdsOf,
  foldChatRef,
  foldStoredChatRef,
  hasAnyHidden,
  hiddenSubjectsOf,
  isRequestHidden,
  personOfChatKey,
} from "../../memory/reads/hidden-visibility";
import { idPartsOfSource } from "../../memory/units/sources";
import {
  chatOf,
  messagingNow,
  readChatMarks,
  readOnceEach,
} from "./chat-marks";

export {
  affectedMatterIdsOf,
  type CanonOf,
  foldChatKey,
  foldChatRef,
  foldStoredChatRef,
  hasAnyHidden,
  type HiddenSubjects,
  type HiddenVisibilityNow,
  hiddenStampOf,
  hiddenSubjectsOf,
  isChatHidden,
  isGroupSenderHidden,
  isMatterHidden,
  isMatterIdHiddenOf,
  isPersonHidden,
  isRefHidden,
  isRequestHidden,
  isStoredMatterLinkedToHidden,
  type MatterLinkContext,
  type MatterVisibilityTarget,
  NO_HIDDEN,
  personOfChatKey,
  readHiddenSubjectsNow,
  type RequestVisibilityResolvers,
  type RequestVisibilityTarget,
} from "../../memory/reads/hidden-visibility";

/** One hidden item listed inside Settings → Privacy → Hidden. */
export interface HiddenInLifeSummary {
  /** Raw IDs of non-explicit matters linked to hidden people or hidden chats (separate from explicit `matters`). */
  readonly affectedMatters: string[];
  readonly chats: {
    readonly isGroup: boolean;
    readonly name: string;
    readonly partyKind?: Party["kind"];
    readonly picture: { readonly id: string } | null;
    readonly ref: string;
    readonly source: string;
    readonly waitingCount: number;
  }[];
  readonly matters: {
    readonly id: string;
    readonly name: string;
    readonly waitingCount: number;
  }[];
  readonly people: {
    readonly name: string;
    readonly partyKind?: Party["kind"];
    readonly picture: { readonly id: string } | null;
    readonly ref: string;
    readonly waitingCount: number;
  }[];
}

/**
 * Builds the Settings → Privacy → Hidden summary from current marks, people, matters and optional open requests.
 * Returns empty lists in O(1) when nothing is hidden.
 */
export async function readHiddenInLifeSummary(
  openRequests: readonly RequestVisibilityTarget[] = [],
  now = clock(),
  messaging = messagingNow
): Promise<HiddenInLifeSummary> {
  const marks = readChatMarks(now, messaging);
  const rawHidden = hiddenSubjectsOf(marks);
  if (!hasAnyHidden(rawHidden)) {
    return { affectedMatters: [], chats: [], matters: [], people: [] };
  }
  const people = await readPeople();
  const messagingOf = readOnceEach(messaging);
  const foldChat = (ref: string) => foldStoredChatRef(messagingOf, ref);
  const hidden = hiddenSubjectsOf(marks, people.canon, foldChat);
  const mergedInto = readMergedInto();
  const unmerged =
    hidden.people.size > 0 || hidden.chats.size > 0
      ? readUnmergedMatters()
      : [];
  const matterCtx: MatterLinkContext = {
    canon: people.canon,
    messagingOf,
    now,
    resolve: people.resolve,
  };
  const affectedMatters = [
    ...affectedMatterIdsOf(hidden, unmerged, matterCtx),
  ].toSorted((a, b) => a.localeCompare(b));

  const baseResolvers = {
    chatRefOfDraft: (channel: string, chat: string) =>
      foldChatRef(messagingOf, channel, chat),
    chatRefOfMessage: (source: SourceName, id: string) => {
      const chat =
        idPartsOfSource(source, id)?.chat ??
        messagingOf(source)?.chatOfMessage?.(id);
      return chat !== undefined && chat !== ""
        ? foldChatRef(messagingOf, source, chat)
        : null;
    },
    foldChatRef: foldChat,
    mergedInto,
    personOfDraft: (channel: string, chat: string) =>
      personOfChatKey(channel, chat, people, messagingOf, now),
    resolveMailAddress: (channel: string, address: string) => {
      const parsed = SourceName.safeParse(channel);
      return parsed.success ? people.resolve(address, parsed.data) : null;
    },
  };

  const countFor = (sub: HiddenSubjects) => {
    const subAffected = affectedMatterIdsOf(sub, unmerged, matterCtx);
    return openRequests.filter((r) =>
      isRequestHidden(sub, people.canon, r, {
        ...baseResolvers,
        affectedMatters: subAffected,
      })
    ).length;
  };

  const hiddenPeople = [...hidden.people]
    .map((ref) => {
      const party = people.partyOf(ref);
      const waitingCount = countFor({
        chats: new Set(),
        matters: new Set(),
        people: new Set([ref]),
      });
      return {
        name: party.name,
        partyKind: party.kind,
        picture: party.picture ?? null,
        ref,
        waitingCount,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));

  const hiddenChats = [...hidden.chats]
    .map((ref) => {
      const { chat: key, source } = chatOf(ref);
      const m = messagingOf(source);
      const summary = m
        ?.chatList(now, undefined, { chats: [key], only: true })
        .find((c) => c.chat === key);
      const firstMember =
        summary !== undefined &&
        !summary.isGroup &&
        summary.members.length === 1
          ? summary.members[0]
          : undefined;
      const directPerson =
        firstMember !== undefined ? people.resolve(firstMember, source) : null;
      const party =
        directPerson !== null ? people.partyOf(directPerson) : undefined;
      const membersJoined = summary?.members.join(", ");
      const fallbackName =
        membersJoined !== undefined && membersJoined !== ""
          ? membersJoined
          : key;
      const name = party?.name ?? summary?.name ?? fallbackName;
      const waitingCount = countFor({
        chats: new Set([ref]),
        matters: new Set(),
        people: new Set(),
      });
      return {
        isGroup: summary?.isGroup === true,
        name,
        ...(party !== undefined ? { partyKind: party.kind } : {}),
        picture: party?.picture ?? null,
        ref,
        source,
        waitingCount,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));

  const hiddenMatters = [...hidden.matters]
    .map((id) => {
      const stored = readMatterById(id);
      const waitingCount = countFor({
        chats: new Set(),
        matters: new Set([id]),
        people: new Set(),
      });
      return {
        id,
        name: stored?.title ?? id,
        waitingCount,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));

  return {
    affectedMatters,
    chats: hiddenChats,
    matters: hiddenMatters,
    people: hiddenPeople,
  };
}
