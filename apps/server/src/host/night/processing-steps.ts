import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { settings } from "../../core/settings";
import { appointments } from "../../memory/appointments/build-appointments";
import { communicationStyles } from "../../memory/communication-styles/communication-styles";
import { recordCorrections } from "../../memory/corrections/record-corrections";
import { dayRecords } from "../../memory/day-records";
import { episodes, episodesStep } from "../../memory/episodes/episodes";
import { collectHistorical } from "../../memory/historical-collection";
import { pickIcons } from "../../memory/ledger/pick-icons";
import { askItemsOf, matterItemOf } from "../../memory/ledger/read-ledger";
import { endStepsOnRecords } from "../../memory/matters/matter-controls";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readMattersSince } from "../../memory/matters/matter-index-reads";
import { isOpenAndNotDormant } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import {
  liveMatterBook,
  nextStepNow,
  readMatterRecords,
} from "../../memory/matters/matters";
import {
  openAgentQuestions,
  shownClipsForQueueOf,
  shownClipsOf,
} from "../../memory/needs-owner/matter-list";
import { extract } from "../../memory/observations/extract";
import { learnSkills } from "../../memory/observer/learn-skills-writer";
import { sentDraftsNow } from "../../memory/owner-requests/submitted-requests";
import { pages } from "../../memory/pages/pages";
import { projectSituations, situations } from "../../memory/pages/situations";
import { NIGHT_CALLS } from "../../memory/people/conversation-summaries";
import {
  closeness,
  conversationSummaries,
  exchangeReads,
  writeContactPeople,
  writeExchangeCounts,
  writeMentions,
} from "../../memory/people/mentions-writer";
import {
  VOICE_CARD_CALLS,
  VOICE_NAMING_CALLS,
  readVoiceCardParts,
  readVoiceNamingWork,
  voiceNaming,
} from "../../memory/people/voice-naming";
import { reindex } from "../../memory/search/index-writer";
import { unlockedFor } from "../../memory/store/memory-lock";
import { dayNow, lastDays } from "../../memory/time/zone-store";
import { isDay } from "../../memory/time/zone-time";
import {
  DAYS,
  hearChatVoiceNotes,
  rebuildPassages,
  writeRecordedDays,
} from "../../memory/units/gather";
import { listening } from "../../memory/units/sources";
import { publishUnits } from "../../memory/units/unit-writer";
import { rethrowModelPause } from "../../models/runtime-auth";
import {
  ADD_ON_STEPS,
  situationReadingsNow,
} from "../../personal/personal-add-ons";
import { prepareFirstMessage } from "../life-thread/first-message";
import {
  openMattersForIcons,
  runNightlyMatterSweep,
  showDayToMatters,
} from "./matter-night";
import { readRequestsForNightReport, whatIsNew } from "./night-reads";
import type { NightProcessingContext } from "./processing-step-context";
import {
  evidenceIn,
  exchangeReadWorkIn,
  peopleIn,
  summaryWorkIn,
} from "./processing-step-context";
import type {
  NightOutcomes,
  NightStepTracker,
  ProcessingStep,
  ProcessingStepName,
} from "./processing-step-runner";
import { runDayProcessingWith, runNightStep } from "./processing-step-runner";

// One declarative inventory of Life's processing steps (`docs/glossary.md`, "processing step"), ordered in night
// order and read by the nightly (`host/night/nightly.ts`), the memory CLI (`host/commands/memory-command.ts`), and the backfill
// (`host/night/backfill.ts`). Nightly matter phases use the same inventory and keep their existing labels.

/** Prepares exchange counts, mentions, each step add-on's own work (`prepare`) and the exchange reads once per night. */
async function prepareYearWork(ctx: NightProcessingContext, from: string) {
  for (const step of PROCESSING_STEPS) {
    if (step.prepare) {
      await step.prepare(ctx);
    }
  }
  ctx.exchangeReadWork = await exchangeReadWorkIn(ctx, from).catch(
    (error: unknown) => {
      log("run.error", { ...errorOf(error), step: "memory.exchange-reads" });
      return null;
    }
  );
  return ctx.exchangeReadWork;
}

/** Host's reads an add-on's step takes: the night's people, read once. */
const addOnDepsOf = (ctx: NightProcessingContext) => ({
  people: () => peopleIn(ctx),
});

type AddOnStep = (typeof ADD_ON_STEPS)[number];
const addOnStepOf = (step: AddOnStep): ProcessingStep<AddOnStep["name"]> => ({
  inNight: true,
  logStep: "logStep" in step ? step.logStep : undefined,
  name: step.name,
  perNight: step.perNight,
  ...("prepare" in step
    ? {
        prepare: (ctx: NightProcessingContext) =>
          step.prepare(ctx, addOnDepsOf(ctx)),
      }
    : {}),
  run: (ctx, opts = {}) => step.run(ctx, opts, addOnDepsOf(ctx)),
});

const STEP_BY_NAME: {
  [K in Exclude<ProcessingStepName, AddOnStep["name"]>]: ProcessingStep<K>;
} = {
  appointments: {
    inNight: true,
    name: "appointments",
    nightWhen: () => isAppointmentsNightOn(),
    perNight:
      "The appointment events' file and the window's units, rewritten whole.",
    run: () => appointments(),
  },
  closeness: {
    inNight: true,
    metered: true,
    name: "closeness",
    perNight:
      "The chat directory's moved cells and only their months' messages within the 3-year window (`closeness_days`), the window's stored day cells summed per person, and the voice store's turns of the window: an unchanged night reads no chat or mail source.",
    run: () => closeness(),
  },
  "communication-styles": {
    inNight: true,
    logStep: "memory.communication-style",
    enrichment: true,
    name: "communication-styles",
    nightName: "communication styles",
    perNight:
      "The chat directory's moved cells, the moved months' messages for the paged people whose chats moved (a person's chats from the newest month back, until the sample is full, only when their stored one can't tell its newest), and the stored samples (`style_targets`): an unchanged night reads no source.",
    run: () => communicationStyles({ sentDrafts: sentDraftsNow }),
  },
  "contact-people": {
    inNight: true,
    name: "contact-people",
    trackNight: false,
    perNight: "His Contacts' people once: a directory read, not his years.",
    run: () => writeContactPeople(),
  },
  "conversation-summaries": {
    inNight: true,
    logStep: "memory.conversation-summaries",
    enrichment: true,
    name: "conversation-summaries",
    nightName: "conversation summaries",
    perNight:
      "The recorded conversations since the summaries' cursor, each part asked once by its turn keys.",
    run: async (ctx, opts = {}) => {
      if (ctx.isNight === true && !listening()) {
        return { calls: 0, conversations: 0, failed: 0, parts: 0 };
      }
      const found = await summaryWorkIn(ctx, opts);
      if (opts.force === false) {
        return { calls: 0, ...found.counts, failed: 0 };
      }
      const limit =
        opts.limit ??
        (opts.from !== undefined && opts.from !== ""
          ? Number.POSITIVE_INFINITY
          : NIGHT_CALLS);
      return await conversationSummaries(
        found,
        limit,
        undefined,
        undefined,
        undefined,
        opts.engine ?? ctx.engine
      );
    },
  },
  "day-records": {
    inNight: true,
    logStep: "memory.day-records",
    name: "day-records",
    nightWhen: (ctx) => Boolean(ctx.closedDays?.length),
    nightName: "day records",
    perNight:
      "The closed days of the window, each rewritten only when its evidence changed.",
    run: async (ctx) =>
      ctx.closedDays && ctx.closedDays.length > 0
        ? await dayRecords(ctx.closedDays, {
            people: await peopleIn(ctx),
            records: ctx.records,
          })
        : { failed: 0 },
  },
  episodes: {
    inNight: true,
    metered: true,
    name: "episodes",
    perNight:
      "The window's days whose units changed (their unit hashes), each day's units only.",
    run: async (ctx, opts = {}) => {
      const evidence = await evidenceIn(ctx, opts);
      return opts.publishUnits === true
        ? await episodesStep(evidence)
        : await episodes(evidence, opts.limit);
    },
  },
  "exchange-counts": {
    inNight: true,
    name: "exchange-counts",
    trackNight: false,
    perNight:
      "The chat directory's moved cells (`period-cursors.sqlite`) and, only for the (person, month)s whose digest moved, those months' messages: an unchanged night reads no source.",
    run: async (ctx) => writeExchangeCounts((await peopleIn(ctx)).resolve),
  },
  "exchange-reads": {
    inNight: true,
    logStep: "memory.exchange-reads",
    name: "exchange-reads",
    nightName: "exchange reads",
    perNight:
      "The window's days and the week before it from every with-people source, and the chat directory (each chat's person, whether both sides ever wrote): the exchanges finished in the window whose replies are missing.",
    run: async (ctx, opts = {}) => {
      if (ctx.exchangeReadWork !== undefined) {
        return ctx.exchangeReadWork
          ? await exchangeReads(ctx.exchangeReadWork)
          : { failed: 0 };
      }
      const pending = await exchangeReadWorkIn(
        ctx,
        lastDays(ctx.now, Number(opts.days ?? DAYS)).from
      );
      if (!pending) {
        return { failed: 1 };
      }
      return opts.force === true
        ? await exchangeReads(pending)
        : {
            calls: pending.length,
            exchanges: pending.reduce((n, p) => n + p.call.starts.length, 0),
            failed: 0,
          };
    },
  },
  extract: {
    inNight: true,
    metered: true,
    name: "extract",
    perNight:
      "The unread units of the episodes the night changed (`Extracted.lines` per lane), never the whole ledger.",
    run: async (ctx, opts = {}) =>
      await extract(
        await evidenceIn(ctx, opts),
        {
          endStepsOnRecords,
          mattersSince: (from) => readMattersSince(from),
        },
        opts.limit
      ),
  },
  "first-message": {
    inNight: true,
    logStep: "memory.first-message",
    enrichment: true,
    name: "first-message",
    nightName: "first message",
    perNight:
      "The open matters, his agents' open cards, what he owes on none, two days' unheld observations and a month of Life's own first messages: one call.",
    run: () => prepareFirstMessage(),
  },
  gather: {
    inNight: true,
    name: "gather",
    perNight:
      "The night's window of days (`--days`, 3 by default) from every source, never older years.",
    run: (ctx, opts = {}) => evidenceIn(ctx, opts),
  },
  "hear-voice-notes": {
    name: "hear-voice-notes",
    run: (_ctx, opts = {}) => {
      const window =
        opts.window ??
        (() => {
          const to = opts.to ?? opts.from;
          if (
            !(
              opts.from !== undefined &&
              opts.from !== "" &&
              isDay(opts.from) &&
              to !== undefined &&
              to !== "" &&
              isDay(to)
            )
          ) {
            throw new Error(
              "--from is a day (YYYY-MM-DD), --to too or left out"
            );
          }
          return { from: opts.from, to };
        })();
      return hearChatVoiceNotes(window);
    },
  },
  "historical-units": {
    name: "historical-units",
    run: (_ctx, opts = {}) =>
      collectHistorical(
        opts.window ? { from: opts.window.from, to: opts.window.to } : opts,
        opts.zones
      ),
  },
  icons: {
    inNight: true,
    logStep: "memory.icons",
    enrichment: true,
    name: "icons",
    perNight:
      "The open matters and open cards without icons, one bounded model call per pass.",
    run: async (ctx) => {
      const open = await openMattersForIcons(
        await peopleIn(ctx),
        ctx.records
      ).catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "memory.icons" });
        return [];
      });
      const asks = askItemsOf(
        await readRequestsForNightReport({
          error: (error, extra) =>
            log("run.error", { ...errorOf(error), ...extra }),
        })
      );
      await pickIcons([...open.map(matterItemOf), ...asks]);
      return { failed: 0 };
    },
  },
  index: {
    inNight: true,
    name: "index",
    perNight:
      "The memory files past the index's cursors (`projection_cursors`), and only the rows they touch.",
    run: async () => {
      await reindex();
      return { failed: 0 };
    },
  },
  "learned-skills": {
    inNight: true,
    logStep: "memory.learned-skills",
    enrichment: true,
    name: "learned-skills",
    nightName: "learned skills",
    perNight:
      "Submitted request events, recently changed matters and non-deleted corrections since its cursor (bounded to 7 days on a first run), at most one tool-free call when new feedback exists.",
    run: (ctx) => learnSkills({ now: ctx.now, since: ctx.since }),
  },
  "matter-episodes": {
    inNight: true,
    // No `logStep`, as for `matters`: a lock not taken back stops the night, never the night going on without it.
    // After the index: a look opens the episodes' words through it.
    name: "matter-episodes",
    nightName: "matter episodes",
    perNight:
      "The window's episodes and the open matters: one call per 20 matters, then one look at each matter behind.",
    run: async (ctx, opts = {}) => {
      const people = await peopleIn(ctx);
      const window = opts.window ?? ctx.window ?? lastDays(ctx.now, DAYS);
      const isWhole = ctx.isNight === true;
      const show = () =>
        showDayToMatters(window, people, { isWhole, now: ctx.now });
      await (isWhole
        ? unlockedFor(() =>
            show().catch((error: unknown) => {
              rethrowModelPause(error);
              log("run.error", {
                ...errorOf(error),
                step: "memory.matter-episodes",
              });
            })
          )
        : show());
      return { failed: 0 };
    },
  },
  "matter-records": {
    inNight: true,
    name: "matter-records",
    perNight:
      "The open matter records and their indexed reference closure, once per run.",
    run: async (ctx) => {
      const people = await peopleIn(ctx);
      ctx.records = await readMatterRecords(people).catch(
        (error: unknown): undefined => {
          log("run.error", {
            ...errorOf(error),
            step: "memory.matter-records",
          });
        }
      );
      return { failed: 0 };
    },
    trackNight: false,
  },
  matters: {
    inNight: true,
    name: "matters",
    perNight:
      "The owner steps new or changed since their last look (a digest each), in at most 10 groups, the last 30 days of unscreened arrivals in at most 25 bounded passes, then the open matter index.",
    run: async (ctx) => {
      await unlockedFor(() => runNightlyMatterSweep(ctx.now));
      return { failed: 0 };
    },
  },
  mentions: {
    inNight: true,
    name: "mentions",
    trackNight: false,
    perNight:
      "The months a moved cell or reply file touches (with their neighbours), their messages and reply files only: an unchanged night reads no source.",
    run: () => Promise.resolve(writeMentions()),
  },
  pages: {
    inNight: true,
    metered: true,
    enrichment: true,
    name: "pages",
    perNight:
      "The observations filed to each page due tonight (its cap), with their page files.",
    run: (_ctx, opts = {}) =>
      pages({
        only: opts.only,
        rebuild: opts.rebuild ?? false,
        recordCorrections,
      }),
  },
  passages: {
    name: "passages",
    run: (_ctx, opts = {}) => rebuildPassages(opts),
  },
  "project-situations": {
    inNight: true,
    logStep: "memory.project-situations",
    enrichment: true,
    name: "project-situations",
    nightName: "project situations",
    perNight:
      "Each project underway's matters and its stored digest: one row per project, redone only when what it was shown changed.",
    run: async (ctx) => {
      const people = await peopleIn(ctx);
      return await projectSituations<MatterView>(people, {
        book: async (today) =>
          liveMatterBook(
            ctx.records ?? (await readMatterRecords(people)),
            today
          ),
        requestsForOwner: openAgentQuestions,
        isOpenMatter,
        isOpenAndNotDormant,
        nextStepNow,
      });
    },
  },
  "recorded-days": {
    inNight: true,
    name: "recorded-days",
    trackNight: false,
    perNight:
      "The voice server's recorded days, closed months kept, asked only from the stored `built` day.",
    run: () => writeRecordedDays(),
  },
  "report-facts": {
    inNight: true,
    name: "report-facts",
    perNight:
      "Observations new since the prior run, their status closure and the window's unit ids, never the full ledger.",
    run: async (ctx) => {
      if (!(ctx.window && ctx.since !== undefined && ctx.since !== "")) {
        throw new Error("night report needs its window and prior run");
      }
      return await whatIsNew(
        ctx.since,
        ctx.window.from,
        (await evidenceIn(ctx)).built
      );
    },
    trackNight: false,
  },
  situations: {
    inNight: true,
    enrichment: true,
    name: "situations",
    perNight:
      "Each paged person's latest episodes and page, redone when its stored digest moved.",
    run: () => situations(situationReadingsNow()),
  },
  units: {
    inNight: true,
    name: "units",
    perNight: "The gathered window's units only, published by their unit ids.",
    run: async (ctx) => {
      const evidence = await evidenceIn(ctx);
      if (evidence.failed.length === 0) {
        await publishUnits(evidence);
      }
      return { failed: 0 };
    },
  },
  "voice-naming": {
    inNight: true,
    logStep: "memory.voice-naming",
    enrichment: true,
    name: "voice-naming",
    nightWhen: (ctx) =>
      Boolean(listening() && ctx.summaryWork && settings().voiceNaming),
    trackNight: false,
    perNight:
      "The summaries' work and the unnamed voices in it, each conversation once; the voice cards with no one to suggest, each recording once.",
    run: async (ctx, opts = {}) => {
      const found = await summaryWorkIn(ctx, opts);
      const people = await peopleIn(ctx);
      const work = await readVoiceNamingWork(found, people, {
        ...(opts.again !== undefined && { again: opts.again }),
        shownClipsForQueue: shownClipsForQueueOf,
        shownClipsOf,
      });
      const hasFrom = opts.from !== undefined && opts.from !== "";
      const cards = hasFrom
        ? { asked: [], counts: { calls: 0, parts: 0 } }
        : await readVoiceNamingWork(
            // The clock is read first: the parts are read after it.
            {
              readAt: clock(),
              parts: await readVoiceCardParts(ctx.now, people),
            },
            people,
            { shownClipsForQueue: shownClipsForQueueOf, shownClipsOf }
          );
      if (opts.force === false) {
        return {
          calls: work.counts.calls + cards.counts.calls,
          failed: 0,
          parts: work.counts.parts + cards.counts.parts,
        };
      }
      const limit =
        opts.limit ?? (hasFrom ? Number.POSITIVE_INFINITY : VOICE_NAMING_CALLS);
      const kept = Math.min(cards.asked.length, VOICE_CARD_CALLS, limit);
      const named = await voiceNaming(work, limit - kept);
      if (kept === 0) {
        return named;
      }
      // Last, so a card's newest guess is the one made from its own recording.
      const focused = await voiceNaming(cards, kept);
      return {
        ...focused,
        calls: named.calls + focused.calls,
        failed: named.failed + focused.failed,
        ms: named.ms + focused.ms,
        stored: named.stored + focused.stored,
      };
    },
  },
  "year-work": {
    inNight: true,
    name: "year-work",
    perNight:
      "Each add-on's own cursor and bounded work, then the window and preceding week for exchange reads.",
    run: async (ctx) => {
      await prepareYearWork(ctx, ctx.window?.from ?? dayNow(ctx.now));
      return { failed: 0 };
    },
    trackNight: false,
  },
};

/**
 * Every processing step in night order (followed by CLI/backfill-only steps). `runNight`, `buildMemoryCommand`, and
 * `backfill` read from this one list.
 */
const PROCESSING_STEPS: readonly ProcessingStep[] = [
  STEP_BY_NAME["contact-people"],
  STEP_BY_NAME.gather,
  STEP_BY_NAME.units,
  STEP_BY_NAME.episodes,
  STEP_BY_NAME.extract,
  STEP_BY_NAME.matters,
  STEP_BY_NAME["matter-records"],
  STEP_BY_NAME.icons,
  STEP_BY_NAME["project-situations"],
  STEP_BY_NAME["recorded-days"],
  STEP_BY_NAME["exchange-counts"],
  STEP_BY_NAME.mentions,
  STEP_BY_NAME["year-work"],
  STEP_BY_NAME.closeness,
  STEP_BY_NAME["report-facts"],
  STEP_BY_NAME.pages,
  STEP_BY_NAME["communication-styles"],
  STEP_BY_NAME.situations,
  STEP_BY_NAME.appointments,
  ...ADD_ON_STEPS.map(addOnStepOf),
  STEP_BY_NAME["exchange-reads"],
  STEP_BY_NAME["conversation-summaries"],
  STEP_BY_NAME["voice-naming"],
  STEP_BY_NAME.index,
  STEP_BY_NAME["matter-episodes"],
  STEP_BY_NAME["day-records"],
  STEP_BY_NAME["first-message"],
  STEP_BY_NAME["learned-skills"],
  STEP_BY_NAME["hear-voice-notes"],
  STEP_BY_NAME["historical-units"],
  STEP_BY_NAME.passages,
];

/** Looks up one processing step by its canonical name, typed to its exact result. */
function processingStepOf<K extends ProcessingStepName>(
  name: K
): ProcessingStep<K> {
  const step = PROCESSING_STEPS.find(
    (candidate): candidate is ProcessingStep<K> => candidate.name === name
  );
  if (!step) {
    throw new Error(`unknown processing step: ${name}`);
  }
  return step;
}

/** Whether `appointments` runs during the night (its output switch). */
const isAppointmentsNightOn = () => isOn("appointmentsCalendar");

/** The inventory is the night's only ordering list. Unmetered failures retain their declared log policy. */
async function runNightProcessing(
  steps: NightStepTracker,
  ctx: NightProcessingContext,
  inventory = PROCESSING_STEPS
) {
  const results: NightOutcomes = {};
  ctx.isNight = true;
  for (const entry of inventory) {
    if (entry.inNight !== true || (entry.nightWhen && !entry.nightWhen(ctx))) {
      continue;
    }
    if (
      entry.enrichment === true &&
      ctx.mayEnrich !== undefined &&
      !(await ctx.mayEnrich())
    ) {
      continue;
    }
    const result = await runNightStep(entry, steps, ctx);
    Object.assign(results, { [entry.name]: result });
  }
  return results;
}

const runDayProcessing = (
  steps: Pick<NightStepTracker, "step">,
  ctx: NightProcessingContext & Required<Pick<NightProcessingContext, "window">>
) => runDayProcessingWith(processingStepOf, steps, ctx);

export type {
  NightOutcome,
  ProcessingStep,
  ProcessingStepName,
} from "./processing-step-runner";

export type { ProcessingStepOptions } from "./processing-step-context";
export { stepContext } from "./processing-step-context";

export {
  isAppointmentsNightOn,
  PROCESSING_STEPS,
  prepareYearWork,
  processingStepOf,
  runDayProcessing,
  runNightProcessing,
};
