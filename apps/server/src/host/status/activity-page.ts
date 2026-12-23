import { setImmediate } from "node:timers/promises";

import { z } from "zod";

import { LAYERS } from "../../core/life-processes";
import { LOG_DIR } from "../../core/log";
import { shownRecipientOf } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { readHiddenSteps } from "../../memory/matters/matter-hidden-sources";
import { readMatterTitles } from "../../memory/matters/matter-titles";
import { isOwnerComposedMessage } from "../../memory/owner-requests/submitted-request-events";
import { isHiddenByDeletion } from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import type { ActivityPage, ActivityWords } from "../../wire/overview";
import { hostPlatform } from "../platform/host-platform";
import type { ActivityNames, CardNames, Line } from "./activity-words";
import { cardIdOf, sweepWordsOf, wordsOfLine } from "./activity-words";
import { ActivityQuery, readActivityEvents } from "./host-activity";
import { withoutDetails } from "./overview-words";

// Activity in plain words, a page at a time (`GET /status/overview/activity`): the log's lines and what Life did on his
// word, each said by `activity-words.ts`. The names they need are looked up as they are now, through the readers that
// leave out what he deleted and hid, and nothing is stored.

/** Enough lines to fill a screen. */
const ENOUGH = 25;
/** How many lines of the log one read takes: most say nothing. */
const LINES = 200;
/** `layer=full`: every line, so fewer at a time. */
const FULL_LINES = 100;
/** A page comes back short, with a cursor, rather than late. */
const MAX_MS = 1500;

export const ActivityWordsQuery = ActivityQuery.pick({ cursor: true })
  .extend({ layer: z.enum([...LAYERS, "full"]).optional() })
  .strict();

const isCardKind = (kind: string) =>
  kind === "draft.send" || kind.startsWith("requestForOwner.");

/** Who a message goes to, when Life has a name: never the address or number it was sent to. */
const nameOfRecipient = (to: string) => {
  const name = withoutDetails(to);
  return name === to.replaceAll(/\s+/g, " ").trim() ? name : undefined;
};

/** What `lines` name, as it may be shown now. A read that fails leaves its lines with their plain words alone. */
async function readNames(lines: readonly Line[]): Promise<ActivityNames> {
  const hidden = hiddenSourcesNow();
  const idsOf = (list: unknown[]) => [
    ...new Set(
      list.filter((x): x is string => typeof x === "string" && x !== "")
    ),
  ];
  const cardIds = idsOf(lines.filter((l) => isCardKind(l.kind)).map(cardIdOf));
  const deletions = deletionsNow();
  const cards = unlessItFails(() => {
    const found = readSubmittedRequestsByIds(cardIds, undefined, {
      includeOwnerComposedMessages: true,
    });
    const isHidden = readHiddenSteps(found.length === 0 ? [] : hidden);
    return found.filter(
      (c) =>
        !isHiddenByDeletion(deletions.refs, c) &&
        !hidden.some((source) => source === c.draft?.channel) &&
        !(c.subject !== undefined && isHidden({ ref: c.subject }))
    );
  }, []);
  const matters = idsOf([
    ...lines.map((l) => l.matter),
    ...cards.map((c) => c.matter),
  ]);
  const titles =
    matters.length === 0
      ? new Map<string, string>()
      : await readPeople()
          .then((people) => readMatterTitles(matters, people))
          .catch(() => new Map<string, string>());
  return {
    cards: new Map(
      cards
        .filter((c) => c.matter === undefined || titles.has(c.matter))
        .map((c): [string, CardNames] => {
          const to = c.draft && nameOfRecipient(shownRecipientOf(c.draft));
          return [
            c.id,
            {
              isHisOwn: isOwnerComposedMessage(c),
              isMessage: c.draft !== undefined,
              question: c.question,
              ...(to !== undefined && to !== "" && { to }),
            },
          ];
        })
    ),
    computer: hostPlatform.computerWord,
    hidden,
    titles,
  };
}

/** Never logged: a page of the log would add to the log it shows. */
const unlessItFails = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

type Events = Awaited<ReturnType<typeof readActivityEvents>>["events"];

const lineOf = (e: Events[number]): Line =>
  "line" in e ? e.line : { act: e.act, at: e.at, kind: e.kind };

/** Adds `events` in words to `lines`, the same thing done again right before folded into one line with how many times. */
function addWords(
  lines: ActivityWords[],
  events: Events,
  names: ActivityNames,
  isFull: boolean
) {
  let sweep: string[] = [];
  for (const e of events) {
    const raw = lineOf(e);
    const said = wordsOfLine(raw, names, isFull);
    if (said === undefined) {
      continue;
    }
    const { isAlone, read, ...words } = said;
    const newer = lines.at(-1);
    if (newer && !isFull && read !== undefined && sweep.length > 0) {
      if (!sweep.includes(read)) {
        sweep.push(read);
      }
      newer.words = sweepWordsOf(sweep);
      continue;
    }
    sweep = read === undefined ? [] : [read];
    if (
      newer &&
      !isFull &&
      !isAlone &&
      newer.words === words.words &&
      newer.detail === words.detail
    ) {
      newer.times += 1;
      newer.opens.push(
        ...words.opens.filter((unit) => !newer.opens.includes(unit))
      );
      continue;
    }
    lines.push({ ...words, at: e.at, id: e.id, layer: e.layer, raw, times: 1 });
  }
}

/** A page of Activity in words, newest first: read on until enough lines say something, the log ends or time is up. */
export async function readActivityWords(
  { cursor, layer }: z.infer<typeof ActivityWordsQuery>,
  dir = LOG_DIR
): Promise<ActivityPage> {
  const isFull = layer === "full";
  const until = performance.now() + MAX_MS;
  const lines: ActivityWords[] = [];
  let at = cursor;
  for (;;) {
    // The phone's requests let in between two reads of the log.
    await setImmediate();
    const page = await readActivityEvents(
      {
        ...(at && { cursor: at }),
        ...(layer && layer !== "full" && { layer }),
        limit: isFull ? FULL_LINES : LINES,
      },
      dir
    );
    addWords(
      lines,
      page.events,
      await readNames(page.events.map(lineOf)),
      isFull
    );
    if (page.cursor === null) {
      return { cursor: null, lines };
    }
    at = ActivityQuery.shape.cursor.parse(page.cursor);
    if (lines.length >= ENOUGH || performance.now() > until) {
      return { cursor: page.cursor, lines };
    }
  }
}
