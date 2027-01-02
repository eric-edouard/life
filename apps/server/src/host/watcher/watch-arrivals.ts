import { readOpenMeaningWaitsNow } from "../../agent-service-reads/meaning-wait-reads";
import { isMeasuredCopy, MIN, SECOND } from "../../core/clock";
import { fileAt, foldersOf, onFileChange } from "../../core/file-trigger";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  CHAT_CHANGES_WRITTEN,
  MESSAGE_TRANSLATIONS_WRITTEN,
} from "../../core/paths";
import { settings } from "../../core/settings";
import type { Truth } from "../../memory/identity/read-truth";
import type { RecentVoice } from "../../memory/intake/arrival-intake";
import {
  nameVoicesOnArrival,
  readRecentVoice,
} from "../../memory/intake/arrival-intake";
import { pickIconsOnArrival } from "../../memory/ledger/pick-icons";
import { askItemsOf, ICON_PICKS } from "../../memory/ledger/read-ledger";
import { findRef, readsOnce } from "../../memory/lookups/find-refs";
import { recordShownWithoutAgents } from "../../memory/matters/matter-delivery";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  matterBookStampOf,
  readMatterBook,
} from "../../memory/matters/matters";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answer-owner-request";
import {
  shownClipsForQueueOf,
  shownClipsOf,
} from "../../memory/needs-owner/matter-list";
import { runMatterArrival } from "../../memory/observer/matter-sweep";
import { backfillOpenAskVisuals } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { readPeople } from "../../memory/people/read-people";
import {
  arrivalsGate,
  headroomEveryFiveMinutes,
} from "../../memory/runs/schedule";
import { isLocked } from "../../memory/store/memory-lock";
import { dayNow } from "../../memory/time/zone-store";
import type { gather } from "../../memory/units/gather";
import { describeFilesOnArrival } from "../../memory/units/message-files";
import { listening } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import { supervisedJob } from "../health/job-status";
import { writeMatterBriefingsNow } from "../matters/matter-briefing-inputs";
import {
  hostObserverReaders,
  meaningFilterMatcherOf,
} from "../matters/observer-readers";
import { writePersonNowPages } from "../matters/person-now-inputs";
import { writePersonPortraits } from "../matters/person-portrait-inputs";
import { readOpenRequests } from "../open-requests/open-requests";
import {
  OWNER_REQUESTS_TRIGGER,
  pushNewRequestsIfChanged,
} from "../owner-requests/owner-request-push";
import { publishToday } from "./watch-index";
import { appointmentsEvery, receivedMessages } from "./watch-jobs";

// Reactive arrival pipelines and supervised background jobs driven by archive, chat, and owner-request triggers.

/** How often today's units from every source but the voice server are built (`gather`) without news: a message archived (`MESSAGES_ARRIVED`) builds them sooner. */
const TODAY_EVERY = 5 * MIN;
/** A burst of messages archived builds today's units once. */
const TODAY_SETTLE_MS = 5000;
/** How soon a new request line runs the card push: its appends come in bursts. */
const OWNER_REQUESTS_SETTLE_MS = 50;
/**
 * How often the draft cards he answered in their chat himself are looked for without news (iMessage and Apple Mail,
 * never archived, have only this): a message archived (`MESSAGES_ARRIVED`) looks at once. The card push's trigger then
 * takes them off his phone. ponytail: each look reads each channel holding an open draft card from its earliest card's
 * asking, as far back as its deadline allows; a cursor per channel if a busy one ever costs.
 */
const WITHDRAW_EVERY = 30_000;
/** A message archived looks for his answers after this: a burst, once. */
const WITHDRAW_SETTLE_MS = 1000;
/** How long a burst of messages settles before it is translated, one call for all of it. */
const TRANSLATE_SETTLE_MS = SECOND;

const withdrawJob = supervisedJob({
  every: WITHDRAW_EVERY,
  name: "watch.withdraw",
  run: () => withdrawDraftsAnsweredInChat(),
});
const todayJob = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.today",
  run: () => syncToday(),
});

/**
 * What a message the archive copied (`MESSAGES_ARRIVED`) starts, each on its own trigger (runs never overlap) with its
 * old timer the fallback: draft cards he answered in the chat itself withdrawn, today's units built. Their stops.
 */
export const watchMessagesArrived = () => [
  onFileChange({
    debounceMs: WITHDRAW_SETTLE_MS,
    fallbackMs: WITHDRAW_EVERY,
    job: withdrawJob.name,
    ...fileAt(MESSAGES_ARRIVED),
    run: async () => {
      await withdrawJob.run();
    },
  }),
  onFileChange({
    debounceMs: TODAY_SETTLE_MS,
    fallbackMs: TODAY_EVERY,
    job: todayJob.name,
    ...fileAt(MESSAGES_ARRIVED),
    run: async () => {
      await todayJob.run();
    },
  }),
];

const translationsJob = supervisedJob({
  every: MIN,
  name: "watch.message-translations",
  persistRuns: false,
  run: () => receivedMessages.look(),
});

/**
 * What others wrote put in his language (`message-translator.ts`): once `chat-sync` told a chat moved, a page he opened
 * asked for more, or a minute passed. Its calls run on their own. Its stops.
 */
const watchReceivedMessages = () =>
  foldersOf([CHAT_CHANGES_WRITTEN, MESSAGE_TRANSLATIONS_WRITTEN]).map((f) =>
    onFileChange({
      debounceMs: TRANSLATE_SETTLE_MS,
      fallbackMs: MIN,
      job: translationsJob.name,
      ...f,
      run: async () => {
        await translationsJob.run();
      },
    })
  );

/**
 * When a message arrives (`watchMessagesArrived`), else on its timer, one at a time: today's units read outside the
 * lock, written (passages prepared) and indexed under it, then the files that arrived described un-awaited
 * (`fileDescriptions.start`): the next run shows them. When a run holds the lock this one is skipped; the other way
 * round, a night that finds the lock held waits for the next.
 */
async function syncToday() {
  // While a run holds the lock its reads would be thrown away.
  if (isLocked()) {
    return;
  }
  const { evidence, people } = await publishToday();
  fileDescriptions.start(evidence.fileEvents);
  const voice = voiceOnce(people.truth);
  startArrivalReader(evidence, people, voice);
  startVoiceNaming(people, voice);
  startIconPicks(people);
}

/**
 * The pass's one read of the watcher's store (`readRecentVoice`), made only when a reader asks for it and shared by
 * both; none while voice is not a source he turned on (`listening`), or when the voice server is unreadable (chats and mail are
 * still read).
 */
function voiceOnce(truth: Truth) {
  let read: Promise<RecentVoice | undefined> | undefined;
  return () => {
    read ??= listening()
      ? readRecentVoice(dayNow(), truth).catch((error: unknown): undefined => {
          log("run.error", { ...errorOf(error), step: "watch.arrivals.voice" });
        })
      : Promise.resolve(undefined);
    return read;
  };
}

/** Arrival work shares the same durable status and no-overlap guard as the timed jobs. */
export const fileDescriptions = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.files",
  run: (events: SourceEvent[]) => describeFilesOnArrival(events),
});

const headroom = headroomEveryFiveMinutes();
const mayScreenArrivals = arrivalsGate(headroom);
/** Drawing visuals can wait: none starts while memory's subscription is over its reserve. */
const unlessOverReserve = async (draw: () => Promise<unknown>) => {
  if ((await headroom()) !== "over") {
    await draw();
  }
};

const startArrivalReader = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.arrivals",
  run: async (
    evidence: Awaited<ReturnType<typeof gather>>,
    people: Awaited<ReturnType<typeof readPeople>>,
    voice: () => Promise<RecentVoice | undefined>
  ) => {
    const res = await runMatterArrival(
      { ...evidence, voice: await voice() },
      people,
      {
        matchesFilter: meaningFilterMatcherOf(people),
        mayStart: mayScreenArrivals,
        meaningWaits: readOpenMeaningWaitsNow(people),
        readers: hostObserverReaders(),
      }
    );
    if (!isOn("agentService")) {
      recordShownWithoutAgents();
    }
    matterBriefings.start();
    if (res.appointmentReads > 0) {
      await appointmentsEvery();
    }
  },
}).start;

/** Pruned by nameVoicesOnArrival to the current recent conversations. */
const examined = new Set<string>();
const startVoiceNaming = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => Boolean(settings().voiceNaming),
  name: "watch.voice-naming",
  run: async (
    people: Awaited<ReturnType<typeof readPeople>>,
    voice: () => Promise<RecentVoice | undefined>
  ) => {
    const v = await voice();
    return await (v &&
      nameVoicesOnArrival(v, people, examined, {
        shownClipsForQueue: shownClipsForQueueOf,
        shownClipsOf,
      }));
  },
}).start;

const requestsPush = supervisedJob({
  every: MIN,
  name: "watch.requests_for_owner",
  run: pushNewRequestsIfChanged,
});

/** Draws each open card with no visual yet; a card already drawn or judged plain costs no call. */
const cardVisuals = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.card-visuals",
  run: () =>
    unlessOverReserve(() =>
      backfillOpenAskVisuals(() => {
        const reads = readsOnce();
        return (ref) => findRef(ref, reads);
      })
    ),
});

/** Writes what each open matter's page opens with, once its words or requests changed; an unchanged one costs no call. */
const matterBriefings = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.matter-briefing",
  run: () => unlessOverReserve(writeMatterBriefingsNow),
});

/** Writes the top of each person's page whose texts changed; an unchanged one costs no call. */
const personNow = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.person-now",
  run: () => unlessOverReserve(writePersonNowPages),
});

/** Draws each person's portrait whose months, story or persona changed; its own engine's reserve is read by the pass. */
const personPortraits = supervisedJob({
  every: TODAY_EVERY,
  isOn: () => !isMeasuredCopy(),
  name: "watch.person-portrait",
  run: () => writePersonPortraits(),
});

const startIconPicks = supervisedJob({
  every: TODAY_EVERY,
  name: "watch.icons",
  run: async (people: Awaited<ReturnType<typeof readPeople>>) =>
    await pickIconsOnArrival(askItemsOf(await readOpenRequests()), {
      readOpen: async () =>
        (await readMatterBook(people, dayNow())).filter(isOpenMatter),
      stamp: matterBookStampOf([ICON_PICKS]),
    }),
}).start;

/** Starts the periodic person-page & portrait jobs and returns their intervals for watcher cleanup. */
export const startPersonPageJobs = () => {
  personNow.start();
  personPortraits.start();
  return [
    setInterval(personNow.start, personNow.every),
    setInterval(personPortraits.start, personPortraits.every),
  ];
};

/** Wires the reactive arrival file triggers (requests push, visuals, briefings, archive messages, translations). */
export const startArrivalTriggers = (stopTodoListRead: () => void) => [
  // A new request pushes at once, and so does his correction that settles a card (a guessed person named): its removal
  // reaches his phone at once. The minute look also opens a card waiting past `CONTEST_WAIT`, which writes no line.
  onFileChange({
    debounceMs: OWNER_REQUESTS_SETTLE_MS,
    ...OWNER_REQUESTS_TRIGGER,
    fallbackMs: MIN,
    job: requestsPush.name,
    run: async () => {
      await requestsPush.run();
    },
  }),
  // Drawn as the card is written (and at start), so it is there when he opens it.
  ...(isMeasuredCopy()
    ? []
    : [
        onFileChange({
          debounceMs: OWNER_REQUESTS_SETTLE_MS,
          fallbackMs: TODAY_EVERY,
          job: cardVisuals.name,
          ...fileAt(OWNER_REQUESTS),
          run: async () => {
            await cardVisuals.run();
          },
        }),
        // A matter's sentence may count a request he just answered: it is written again at once.
        onFileChange({
          debounceMs: OWNER_REQUESTS_SETTLE_MS,
          fallbackMs: TODAY_EVERY,
          job: matterBriefings.name,
          ...fileAt(OWNER_REQUESTS),
          // One already running (an arrival's) read the requests before this change: it runs again after it.
          run: async () =>
            (await matterBriefings.run()) ? undefined : { againInMs: MIN / 6 },
        }),
      ]),
  stopTodoListRead,
  ...watchMessagesArrived(),
  ...watchReceivedMessages(),
];
