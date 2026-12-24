import { clock } from "../../core/clock";
import type { Party } from "../../memory/identity/party";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { readPeople } from "../../memory/people/read-people";
import {
  hasAnyHidden,
  hiddenSubjectsOf,
  isRequestHidden,
  type HiddenSubjects,
  type RequestVisibilityTarget,
} from "../../memory/reads/hidden-visibility";
import { chatRefOf } from "../../memory/refs/refs";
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
  hiddenStampOf,
  hiddenSubjectsOf,
  isChatHidden,
  isGroupSenderHidden,
  isMatterHidden,
  isPersonHidden,
  isRefHidden,
  isRequestHidden,
  type MatterVisibilityTarget,
  NO_HIDDEN,
  readHiddenSubjectsNow,
  type RequestVisibilityResolvers,
  type RequestVisibilityTarget,
} from "../../memory/reads/hidden-visibility";

/** One hidden item listed inside Settings → Privacy → Hidden. */
export interface HiddenInLifeSummary {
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
  now = clock()
): Promise<HiddenInLifeSummary> {
  const marks = readChatMarks(now);
  const rawHidden = hiddenSubjectsOf(marks);
  if (!hasAnyHidden(rawHidden)) {
    return { chats: [], matters: [], people: [] };
  }
  const people = await readPeople();
  const hidden = hiddenSubjectsOf(marks, people.canon);
  const messagingOf = readOnceEach(messagingNow);

  const chatRefOfDraft = (channel: string, chat: string) => {
    const m = messagingOf(channel);
    return chatRefOf(channel, m !== undefined ? m.readChatKeyOf()(chat) : chat);
  };

  const countFor = (sub: HiddenSubjects) =>
    openRequests.filter((r) =>
      isRequestHidden(sub, people.canon, r, { chatRefOfDraft })
    ).length;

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
    chats: hiddenChats,
    matters: hiddenMatters,
    people: hiddenPeople,
  };
}
