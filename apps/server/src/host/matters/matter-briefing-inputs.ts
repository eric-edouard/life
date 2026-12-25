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
import { readPeople } from "../../memory/people/read-people";
import { mayAskEngine } from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import { readOpenRequestsAndKey } from "../open-requests/open-requests";

// The matter briefing's edge (`memory/pages/matter-briefing-pass.ts`): the one function that says what a matter's page
// opens from, its open requests included, the pass over every matter, and what his own read of a matter carries.

/** What `view`'s briefing is written from now; undefined for a matter that gets none (`isMatterBriefed`). */
export function matterBriefingInputOf(
  view: MatterView,
  open: readonly RequestForOwner[]
): MatterBriefingInput | undefined {
  const stored = readMatterById(view.id);
  if (!isMatterBriefed(stored, view)) {
    return undefined;
  }
  const requests = requestsOnMatterOf(open, view.id);
  return {
    shownUnder: {
      hiddenSources: [...hiddenSourcesNow()],
      requestRefs: requests.map((r) => r.ref),
    },
    told: {
      ...matterToldOf(stored, view),
      allowedRefs: allowedMatterRefsOf(stored, view).map((r) => `life:${r}`),
      requests: requests.map((r) => ({
        deadline: r.deadline,
        isDraft: r.draft !== null,
        question: r.question,
        title: r.title,
        why: r.context,
      })),
    },
  };
}

type Book = Promise<Map<string, MatterView>>;
/** The book read for `key`: read again only once a file it rests on, his day or a hidden source changed. */
let kept: { book: Book; key: string } | undefined;

async function readBookAndRequests() {
  const { generation, key, requestsForOwner } = await readOpenRequestsAndKey({
    forMatters: true,
  });
  const hidden = hiddenSourcesNow();
  const now = JSON.stringify([generation, key, hidden]);
  if (kept?.key !== now) {
    const book = (async () => {
      const all = await readMatterBook(await readPeople(), dayNow());
      return new Map(visibleMatterBookOf(all, hidden).map((v) => [v.id, v]));
    })();
    kept = { book, key: now };
    book.catch(() => {
      kept = undefined;
    });
  }
  return { book: await kept.book, open: requestsForOwner };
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
      return view && matterBriefingInputOf(view, now.open);
    },
    subjects: [...book.keys()],
  });
}

/** What his own read of a matter carries beside it: its briefing and drawing, or neither when none may show or it can't be told. */
export function matterBriefingPartsOf(
  view: MatterView | undefined,
  open: readonly RequestForOwner[]
) {
  try {
    const input = view && matterBriefingInputOf(view, open);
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
