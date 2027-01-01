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
  type CanonOf,
  hasAnyHidden,
  type HiddenSubjects,
  type HiddenVisibilityNow,
  hiddenSubjectsOf,
  isChatHidden,
  isGroupSenderHidden,
  isMatterHidden,
  isPersonHidden,
  isRefHidden,
  isRequestHidden,
  NO_HIDDEN,
  readHiddenSubjectsNow,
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

/** A chat as a Settings page lists it (its person's name on a 1:1, else the chat's own, else its members'), and that person. */
export function listedChatOf(
  ref: string,
  people: Pick<Awaited<ReturnType<typeof readPeople>>, "partyOf" | "resolve">,
  messagingOf: ReturnType<typeof readOnceEach>,
  now: Date
): {
  chat: Omit<HiddenInLifeSummary["chats"][number], "waitingCount">;
  person: string | null;
} {
  const { chat: key, source } = chatOf(ref);
  const summary = messagingOf(source)
    ?.chatList(now, undefined, { chats: [key], only: true })
    .find((c) => c.chat === key);
  const onlyMember =
    summary !== undefined && !summary.isGroup && summary.members.length === 1
      ? summary.members[0]
      : undefined;
  const person =
    onlyMember === undefined ? null : people.resolve(onlyMember, source);
  const party = person === null ? undefined : people.partyOf(person);
  const members = summary?.members.join(", ") ?? "";
  return {
    chat: {
      isGroup: summary?.isGroup === true,
      name: party?.name ?? summary?.name ?? (members === "" ? key : members),
      ...(party === undefined ? {} : { partyKind: party.kind }),
      picture: party?.picture ?? null,
      ref,
      source,
    },
    person,
  };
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
      const waitingCount = countFor({
        chats: new Set([ref]),
        matters: new Set(),
        people: new Set(),
      });
      return {
        ...listedChatOf(ref, people, messagingOf, now).chat,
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
