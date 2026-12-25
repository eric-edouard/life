import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { canOpenRefWith, readsOnce } from "../../memory/lookups/find-refs";
import {
  allowedMatterRefsOf,
  isMatterBriefed,
  matterToldOf,
  visibleMatterBookOf,
} from "../../memory/matters/matter-direct";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import { requestsOnMatterOf } from "../../memory/needs-owner/owner-request-model";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import type { MatterBriefingInput } from "../../memory/pages/pages";
import {
  readMatterBriefing,
  writeMatterBriefings,
} from "../../memory/pages/pages";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import {
  cachedMessagingOf,
  foldChatRef,
  foldStoredChatRef,
  hasAnyHidden,
  hiddenStampOf,
  hiddenSubjectsOf,
  type HiddenVisibilityNow,
  isPersonHidden,
  isRefHidden,
  isRequestHidden,
  personOfChatKey,
  readChatMarksFileNow,
  readHiddenSubjectsNow,
  type RequestVisibilityResolvers,
} from "../../memory/reads/hidden-visibility";
import { mayAskEngine } from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import { idPartsOfSource } from "../../memory/units/sources";
import { readOpenRequestsAndKey } from "../open-requests/open-requests";

// The matter briefing's edge (`memory/pages/matter-briefing-pass.ts`): the one function that says what a matter's page
// opens from, its open requests included, the pass over every matter, and what his own read of a matter carries.

type BriefingVisibility = Pick<
  HiddenVisibilityNow,
  "hidden" | "isPersonHidden" | "isRefHidden" | "isRequestHidden" | "stamp"
>;

function syncHiddenVisibilityOf(
  people: Partial<Pick<People, "canon" | "resolve">>
): BriefingVisibility {
  const marks = readChatMarksFileNow();
  const stamp = hiddenStampOf(marks);
  const raw = hiddenSubjectsOf(marks);
  if (!hasAnyHidden(raw)) {
    return {
      hidden: raw,
      isPersonHidden: () => false,
      isRefHidden: () => false,
      isRequestHidden: () => false,
      stamp,
    };
  }
  const canon = people.canon ?? ((ref: string) => ref);
  const messagingOf = cachedMessagingOf();
  const foldChat = (ref: string) => foldStoredChatRef(messagingOf, ref);
  const hidden = hiddenSubjectsOf(marks, canon, foldChat);
  const now = clock();
  const resolve = people.resolve;
  const resolvers: RequestVisibilityResolvers = {
    chatRefOfDraft: (channel, chat) => foldChatRef(messagingOf, channel, chat),
    chatRefOfMessage: (source, id) => {
      const chat =
        idPartsOfSource(source, id)?.chat ??
        messagingOf(source)?.chatOfMessage?.(id);
      return chat !== undefined && chat !== ""
        ? foldChatRef(messagingOf, source, chat)
        : null;
    },
    foldChatRef: foldChat,
    ...(resolve
      ? {
          personOfDraft: (channel: string, chat: string) =>
            personOfChatKey(channel, chat, { resolve }, messagingOf, now),
        }
      : {}),
  };
  return {
    hidden,
    isPersonHidden: (ref) => isPersonHidden(hidden, canon, ref),
    isRefHidden: (ref) => isRefHidden(hidden, canon, ref, resolvers),
    isRequestHidden: (card) => isRequestHidden(hidden, canon, card, resolvers),
    stamp,
  };
}

/** What `view`'s briefing is written from now; undefined for a matter that gets none (`isMatterBriefed`). */
export function matterBriefingInputOf(
  view: MatterView,
  open: readonly RequestForOwner[],
  people: Pick<People, "partyOf"> & Partial<Pick<People, "canon" | "resolve">>,
  visibility?: BriefingVisibility
): MatterBriefingInput | undefined {
  const stored = readMatterById(view.id);
  if (!isMatterBriefed(stored, view)) {
    return undefined;
  }
  const told = matterToldOf(stored, view);
  const vis = visibility ?? syncHiddenVisibilityOf(people);
  const hasHidden = hasAnyHidden(vis.hidden);
  const visiblePeople = hasHidden
    ? told.people.filter((ref) => !vis.isPersonHidden(ref))
    : told.people;
  const visibleSteps = hasHidden
    ? told.steps.filter((s) => !vis.isRefHidden(s.ref))
    : told.steps;
  const visibleSources = hasHidden
    ? told.sources.filter((s) => !vis.isRefHidden(s.ref))
    : told.sources;
  const requests = requestsOnMatterOf(open, view.id).filter(
    (r) => !hasHidden || !vis.isRequestHidden(r)
  );
  const allowedRefs = allowedMatterRefsOf(stored, view)
    .filter((r) => !hasHidden || !vis.isRefHidden(r))
    .map((r) => `life:${r}`);
  return {
    shownUnder: {
      hiddenSources: [...hiddenSourcesNow()],
      hiddenSubjects: vis.stamp,
      requestRefs: requests.map((r) => r.ref),
    },
    told: {
      ...told,
      allowedRefs,
      // Who each is to him: without it the notes' full name is all there is to call his father by.
      people: visiblePeople.map((ref) => {
        const { line, name } = people.partyOf(ref);
        return { line: line ?? null, name, ref };
      }),
      requests: requests.map((r) => ({
        deadline: r.deadline,
        isDraft: r.draft !== null,
        question: r.question,
        title: r.title,
        why: r.context,
      })),
      sources: visibleSources,
      steps: visibleSteps,
    },
  };
}

type Book = Promise<Map<string, MatterView>>;
/** The book read for `key`: read again only once a file it rests on, his day or a hidden source changed. */
let kept: { book: Book; key: string; people: Promise<People> } | undefined;

async function readBookAndRequests() {
  const [{ generation, key, requestsForOwner }, visibility] = await Promise.all(
    [readOpenRequestsAndKey({ forMatters: true }), readHiddenSubjectsNow()]
  );
  const hidden = hiddenSourcesNow();
  const now = JSON.stringify([generation, key, hidden, visibility.stamp]);
  if (kept?.key !== now) {
    const people = readPeople();
    const book = (async () => {
      const all = await readMatterBook(await people, dayNow());
      return new Map(visibleMatterBookOf(all, hidden).map((v) => [v.id, v]));
    })();
    const entry = { book, key: now, people };
    kept = entry;
    book.catch(() => {
      // Only its own: another read may have kept a newer one meanwhile.
      if (kept === entry) {
        kept = undefined;
      }
    });
  }
  const [book, people] = await Promise.all([kept.book, kept.people]);
  return { book, open: requestsForOwner, people, visibility };
}

/** Writes the briefing of every matter whose words or requests changed; an unchanged one costs no call. */
export async function writeMatterBriefingsNow({
  mayAsk = mayAskEngine,
}: { mayAsk?: () => Promise<boolean> } = {}) {
  const { book } = await readBookAndRequests();
  return await writeMatterBriefings({
    canOpenRef: canOpenRefWith(readsOnce()),
    isEveryone: true,
    mayAsk,
    readInput: async (id) => {
      const now = await readBookAndRequests();
      const view = now.book.get(id);
      return (
        view &&
        matterBriefingInputOf(view, now.open, now.people, now.visibility)
      );
    },
    subjects: [...book.keys()],
  });
}

/** What his own read of a matter carries beside it: its briefing and drawing, or neither when none may show or it can't be told. */
export function matterBriefingPartsOf(
  view: MatterView | undefined,
  open: readonly RequestForOwner[],
  people: Pick<People, "partyOf"> & Partial<Pick<People, "canon" | "resolve">>,
  visibility?: BriefingVisibility
) {
  try {
    const input = view && matterBriefingInputOf(view, open, people, visibility);
    const briefing = input && readMatterBriefing(view.id, input);
    if (!briefing) {
      return {};
    }
    const { visual, ...matterBriefing } = briefing;
    return { matterBriefing, ...(visual ? { visual } : {}) };
  } catch (error) {
    // The matter is what he came for: it is served whatever becomes of the rest.
    log("run.error", { ...errorOf(error), step: "read.matter-briefing" });
    return {};
  }
}
