import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { settings } from "../../core/settings";
import { appointments } from "../../memory/appointments/appointments";
import { communicationStyles } from "../../memory/communication-styles/communication-styles";
import { sentDraftsNow } from "../../memory/decisions/agent-questions";
import { shownClipsOf } from "../../memory/decisions/voice-decisions";
import { episodes, episodesStep } from "../../memory/episodes/episodes";
import { collectHistorical } from "../../memory/historical-collection";
import { endStepsOnRecords } from "../../memory/matters/matter-controls";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readMattersSinceIndexed } from "../../memory/matters/matter-index-reads";
import { openAgentQuestions } from "../../memory/matters/matter-list";
import { isRunning } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import {
  matterBookAgain,
  nextStepNow,
  readMatterRecords,
} from "../../memory/matters/matters";
import { extract } from "../../memory/observations/extract";
import { pages } from "../../memory/pages/pages";
import { projectSituations } from "../../memory/pages/project-situations";
import { situations } from "../../memory/pages/situations";
import { closeness, readWithPeople } from "../../memory/people/closeness";
import { writeContactPeople } from "../../memory/people/contact-people";
import type { ConversationSummaryWork } from "../../memory/people/conversation-summaries";
import {
  conversationSummaries,
  NIGHT_CALLS,
  readConversationSummaryWork,
} from "../../memory/people/conversation-summaries";
import { writeExchangeCounts } from "../../memory/people/exchange-counts";
import type { ExchangeReadWork } from "../../memory/people/exchange-reads";
import {
  EXCHANGE_READ_SLACK,
  exchangeReads,
  readExchangeReadWork,
} from "../../memory/people/exchange-reads";
import { writeMentions } from "../../memory/people/mentions";
import { readPeople } from "../../memory/people/read-people";
import {
  readVoiceNamingWork,
  VOICE_NAMING_CALLS,
  voiceNaming,
} from "../../memory/people/voice-naming";
import { dayRecords } from "../../memory/reads/day-records";
import { reindex } from "../../memory/search/index-writer";
import { dayStart, lastDays } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { isDay } from "../../memory/time/zone-time";
import { readChatDirectory } from "../../memory/units/changed-periods";
import type { Evidence } from "../../memory/units/gather";
import { DAYS, gather, hearChatVoiceNotes } from "../../memory/units/gather";
import { rebuildPassages } from "../../memory/units/passage-rebuild";
import { writeRecordedDays } from "../../memory/units/recorded-days";
import { listening } from "../../memory/units/sources";
import { publishUnits } from "../../memory/units/unit-writer";
import type { AddOnStepContext } from "../../personal/personal-add-ons";
import {
  ADD_ON_STEPS,
  situationReadingsNow,
} from "../../personal/personal-add-ons";

// One declarative inventory of Life's processing steps (`docs/glossary.md`, "processing step"), ordered in night
// order and read by the nightly (`host/night/nightly.ts`), the memory CLI (`host/commands/memory-command.ts`), and the backfill
// (`host/night/backfill.ts`). Matters steps stay out of this table while the matters rebuild is in flight.

type People = Awaited<ReturnType<typeof readPeople>>;
type MatterRecords = Awaited<ReturnType<typeof readMatterRecords>>;

/** Shared per-run inputs for a batch of processing steps: each heavy read runs once and is reused by later steps. */
export interface ProcessingStepContext extends AddOnStepContext {
  closedDays?: string[];
  engine?: Engine;
  evidence?: Evidence;
  exchangeReadWork?: ExchangeReadWork;
  now: Date;
  people?: People;
  records?: MatterRecords;
  summaryWork?: ConversationSummaryWork;
  window?: Window;
}

export interface ProcessingStepOptions {
  again?: boolean;
  days?: string;
  engine?: Engine;
  force?: boolean;
  from?: string;
  /** Backfill gathers text only (no files, no voice), independent of whether `engine` is set. */
  gatherTextOnly?: boolean;
  limit?: number;
  only?: string;
  publishUnits?: boolean;
  rebuild?: boolean;
  refuseWhenOff?: boolean;
  to?: string;
  window?: Window;
  zones?: Parameters<typeof collectHistorical>[1];
}

/** Each step add-on's result, by its step's name (`ADD_ON_STEPS`). */
type AddOnStepResults = {
  [S in (typeof ADD_ON_STEPS)[number] as S["name"]]: Awaited<
    ReturnType<S["run"]>
  >;
};

export interface ProcessingStepResults extends AddOnStepResults {
  appointments: Awaited<ReturnType<typeof appointments>>;
  closeness: Awaited<ReturnType<typeof closeness>>;
  "communication-styles": Awaited<ReturnType<typeof communicationStyles>>;
  "contact-people": Awaited<ReturnType<typeof writeContactPeople>>;
  "conversation-summaries":
    | Awaited<ReturnType<typeof conversationSummaries>>
    | { calls: number; conversations: number; failed: number; parts: number };
  "day-records": Awaited<ReturnType<typeof dayRecords>> | { failed: number };
  episodes: Awaited<ReturnType<typeof episodes>>;
  "exchange-counts": ReturnType<typeof writeExchangeCounts>;
  "exchange-reads":
    | Awaited<ReturnType<typeof exchangeReads>>
    | { calls: number; exchanges: number; failed: number }
    | { failed: number };
  extract: Awaited<ReturnType<typeof extract>>;
  gather: Evidence;
  "hear-voice-notes": Awaited<ReturnType<typeof hearChatVoiceNotes>>;
  "historical-units": Awaited<ReturnType<typeof collectHistorical>>;
  index: { failed: number };
  mentions: ReturnType<typeof writeMentions>;
  pages: Awaited<ReturnType<typeof pages>>;
  passages: Awaited<ReturnType<typeof rebuildPassages>>;
  "project-situations": Awaited<ReturnType<typeof projectSituations>>;
  "recorded-days": Awaited<ReturnType<typeof writeRecordedDays>>;
  situations: Awaited<ReturnType<typeof situations>>;
  units: { failed: number };
  "voice-naming":
    | Awaited<ReturnType<typeof voiceNaming>>
    | { conversations?: number; failed: number; parts?: number };
}

export type ProcessingStepName = keyof ProcessingStepResults;

export interface ProcessingStep<
  K extends ProcessingStepName = ProcessingStepName,
> {
  cli: boolean;
  cliOptions?: readonly string[];
  /** When true, CLI invocation publishes gathered units before running this step (`episodes`). */
  cliPublishUnits?: boolean;
  /** When true, CLI invocation prints no JSON summary (`index`). */
  cliSilent?: boolean;
  inNight?: boolean;
  /** When set, a failure is caught and logged under this step name instead of stopping the run. */
  logStep?: string;
  metered?: boolean;
  name: K;
  nightName?: string;
  noLock?: boolean;
  /** What the step reads on one night at ten years of data, in one sentence (`scripts/gates/night-cursors.test.ts`). */
  perNight?: string;
  run: (
    ctx: ProcessingStepContext,
    opts?: ProcessingStepOptions
  ) => Promise<ProcessingStepResults[K]>;
  /** When true, a CLI run waits on `spendGuard` first (the night checks its own). */
  spendsOnCli?: boolean;
}

const peopleIn = async (ctx: ProcessingStepContext) => {
  ctx.people ??= await readPeople();
  return ctx.people;
};

/**
 * The exchange reads' work from the window `from` back a week (`EXCHANGE_READ_SLACK`) and the chat directory, never
 * every year.
 */
const exchangeReadWorkIn = async (ctx: ProcessingStepContext, from: string) => {
  const people = await peopleIn(ctx);
  return readExchangeReadWork(
    await readWithPeople(
      new Date(dayStart(from).getTime() - EXCHANGE_READ_SLACK)
    ),
    readChatDirectory(people.resolve),
    people,
    ctx.now,
    from
  );
};

/** Validates `--from` / `--to` day bounds, or defaults to the last `--days` days. */
export function windowFromOptions(
  now: Date,
  opts: Pick<ProcessingStepOptions, "days" | "from" | "to" | "window"> = {}
): Window {
  if (opts.window) {
    return opts.window;
  }
  const to = opts.to ?? opts.from;
  if (
    (opts.from || opts.to) &&
    !(opts.from && isDay(opts.from) && to && isDay(to))
  ) {
    throw new Error("--from is a day (YYYY-MM-DD), and --to one only with it");
  }
  return opts.from && to
    ? { from: opts.from, to }
    : lastDays(now, Number(opts.days ?? DAYS));
}

const evidenceIn = async (
  ctx: ProcessingStepContext,
  opts: ProcessingStepOptions = {}
) => {
  if (ctx.evidence) {
    return ctx.evidence;
  }
  const window = ctx.window ?? windowFromOptions(ctx.now, opts);
  ctx.evidence = await gather(window, await peopleIn(ctx));
  return ctx.evidence;
};

const summaryWorkIn = async (
  ctx: ProcessingStepContext,
  opts: ProcessingStepOptions = {}
) => {
  if (ctx.summaryWork && !opts.from) {
    return ctx.summaryWork;
  }
  const work = await readConversationSummaryWork(
    ctx.now,
    await peopleIn(ctx),
    opts.from ? { from: opts.from } : undefined
  );
  if (!opts.from) {
    ctx.summaryWork = work;
  }
  return work;
};

/** Prepares exchange counts, mentions, each step add-on's own work (`prepare`) and the exchange reads once per night. */
export async function prepareYearWork(
  ctx: ProcessingStepContext,
  from: string
) {
  await runProcessingStep("exchange-counts", ctx);
  await runProcessingStep("mentions", ctx);
  for (const step of ADD_ON_STEPS) {
    if ("prepare" in step) {
      // biome-ignore lint/performance/noAwaitInLoops: the add-ons prepare in night order
      await step.prepare(ctx, addOnDepsOf(ctx));
    }
  }
  ctx.exchangeReadWork = await exchangeReadWorkIn(ctx, from).catch(
    (e: Error) => {
      log("run.error", { ...errorOf(e), step: "memory.exchange-reads" });
      return null;
    }
  );
  return ctx.exchangeReadWork;
}

/** Host's reads an add-on's step takes: the night's people, read once. */
const addOnDepsOf = (ctx: ProcessingStepContext) => ({
  people: () => peopleIn(ctx),
});

/** A step add-on's one descriptor (`ADD_ON_STEPS`) as the processing step the night and the CLI run. */
const addOnStepOf = (step: (typeof ADD_ON_STEPS)[number]) =>
  ({
    cli: true,
    inNight: true,
    ...step,
    run: (ctx: ProcessingStepContext, opts: ProcessingStepOptions = {}) =>
      step.run(ctx, opts, addOnDepsOf(ctx)),
  }) as ProcessingStep;

const WINDOW_OPTS = ["--days <n>", "--from <day>", "--to <day>"];
const RANGE_OPTS = ["--from <day>", "--to <day>"];

const defineStep = <K extends ProcessingStepName>(step: ProcessingStep<K>) =>
  step as ProcessingStep;

/**
 * Every processing step in night order (followed by CLI/backfill-only steps). `runNight`, `buildMemoryCommand`, and
 * `backfill` read from this one list.
 */
export const PROCESSING_STEPS: readonly ProcessingStep[] = [
  defineStep({
    cli: true,
    inNight: true,
    name: "contact-people",
    perNight: "His Contacts' people once: a directory read, not his years.",
    run: () => writeContactPeople(),
  }),
  defineStep({
    cli: false,
    inNight: true,
    name: "gather",
    perNight:
      "The night's window of days (`--days`, 3 by default) from every source, never older years.",
    run: async (ctx, opts = {}) => {
      const window =
        opts.window ?? ctx.window ?? windowFromOptions(ctx.now, opts);
      const evidence = await gather(
        window,
        await peopleIn(ctx),
        opts.gatherTextOnly
          ? { engine: opts.engine, files: false, voice: false }
          : undefined
      );
      ctx.evidence = evidence;
      return evidence;
    },
  }),
  defineStep({
    cli: false,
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
  }),
  defineStep({
    cli: true,
    cliOptions: WINDOW_OPTS,
    cliPublishUnits: true,
    inNight: true,
    metered: true,
    name: "episodes",
    perNight:
      "The window's days whose units changed (their unit hashes), each day's units only.",
    run: async (ctx, opts = {}) => {
      const evidence = await evidenceIn(ctx, opts);
      return opts.publishUnits ? episodesStep(evidence) : episodes(evidence);
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliOptions: WINDOW_OPTS,
    inNight: true,
    metered: true,
    name: "extract",
    perNight:
      "The unread units of the episodes the night changed (`Extracted.lines` per lane), never the whole ledger.",
    run: async (ctx, opts = {}) =>
      extract(await evidenceIn(ctx, opts), {
        endStepsOnRecords,
        mattersSince: (from) => readMattersSinceIndexed(from),
      }),
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    inNight: true,
    logStep: "memory.project-situations",
    name: "project-situations",
    nightName: "project situations",
    perNight:
      "Each project underway's matters and its stored digest: one row per project, redone only when what it was shown changed.",
    run: async (ctx) => {
      const people = await peopleIn(ctx);
      return projectSituations<MatterView>(people, {
        book: async (today) =>
          matterBookAgain(
            ctx.records ?? (await readMatterRecords(people)),
            today
          ),
        decisions: openAgentQuestions,
        isOpenMatter,
        isRunning,
        nextStepNow,
      });
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    inNight: true,
    name: "recorded-days",
    perNight:
      "The voice server's recorded days, closed months kept, asked only from the stored `built` day.",
    run: () => writeRecordedDays(),
  }),
  defineStep({
    cli: true,
    inNight: true,
    name: "exchange-counts",
    perNight:
      "The chat directory's moved cells (`period-cursors.sqlite`) and, only for the (person, month)s whose digest moved, those months' messages: an unchanged night reads no source.",
    run: async (ctx) => writeExchangeCounts((await peopleIn(ctx)).resolve),
  }),
  defineStep({
    cli: false,
    inNight: true,
    name: "mentions",
    perNight:
      "The months a moved cell or reply file touches (with their neighbours), their messages and reply files only: an unchanged night reads no source.",
    run: async () => writeMentions(),
  }),
  defineStep({
    cli: true,
    inNight: true,
    metered: true,
    name: "closeness",
    perNight:
      "The chat directory's moved cells and only their months' messages within the 3-year window (`closeness_days`), the window's stored day cells summed per person, and the voice store's turns of the window: an unchanged night reads no chat or mail source.",
    run: () => closeness(),
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliOptions: ["--only <id>", "--rebuild"],
    inNight: true,
    metered: true,
    name: "pages",
    perNight:
      "The observations filed to each page due tonight (its cap), with their page files.",
    run: (_ctx, opts = {}) =>
      pages({ only: opts.only, rebuild: opts.rebuild ?? false }),
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    inNight: true,
    logStep: "memory.communication-style",
    name: "communication-styles",
    nightName: "communication styles",
    perNight:
      "The chat directory's moved cells, the moved months' messages for the paged people whose chats moved (every month of a person's chats only when their stored sample can't tell its newest), and the stored samples (`style_targets`): an unchanged night reads no source.",
    run: () => communicationStyles({ sentDrafts: sentDraftsNow }),
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    inNight: true,
    name: "situations",
    perNight:
      "Each paged person's latest episodes and page, redone when its stored digest moved.",
    run: () => situations(situationReadingsNow()),
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    inNight: true,
    name: "appointments",
    perNight:
      "The appointment events' file and the window's units, rewritten whole.",
    run: () => appointments(),
    spendsOnCli: true,
  }),
  ...ADD_ON_STEPS.map(addOnStepOf),
  defineStep({
    cli: true,
    cliOptions: ["--days <n>", "--force"],
    inNight: true,
    logStep: "memory.exchange-reads",
    name: "exchange-reads",
    nightName: "exchange reads",
    perNight:
      "The window's days and the week before it from every with-people source, and the chat directory (each chat's person, whether both sides ever wrote): the exchanges finished in the window whose replies are missing.",
    run: async (ctx, opts = {}) => {
      if (ctx.exchangeReadWork !== undefined) {
        return ctx.exchangeReadWork
          ? exchangeReads(ctx.exchangeReadWork)
          : { failed: 0 };
      }
      const pending = await exchangeReadWorkIn(
        ctx,
        lastDays(ctx.now, Number(opts.days ?? DAYS)).from
      );
      if (!pending) {
        return { failed: 1 };
      }
      return opts.force
        ? exchangeReads(pending)
        : {
            calls: pending.length,
            exchanges: pending.reduce((n, p) => n + p.call.starts.length, 0),
            failed: 0,
          };
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliOptions: ["--from <day>", "--force"],
    inNight: true,
    logStep: "memory.conversation-summaries",
    name: "conversation-summaries",
    nightName: "conversation summaries",
    perNight:
      "The recorded conversations since the summaries' cursor, each part asked once by its turn keys.",
    run: async (ctx, opts = {}) => {
      const found = await summaryWorkIn(ctx, opts);
      if (opts.force === false) {
        return { calls: 0, ...found.counts, failed: 0 };
      }
      const limit =
        opts.limit ?? (opts.from ? Number.POSITIVE_INFINITY : NIGHT_CALLS);
      return conversationSummaries(
        found,
        limit,
        undefined,
        undefined,
        undefined,
        opts.engine ?? ctx.engine
      );
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliOptions: ["--from <day>", "--force", "--again"],
    inNight: true,
    logStep: "memory.voice-naming",
    name: "voice-naming",
    perNight:
      "The summaries' work and the unnamed voices in it, each conversation once.",
    run: async (ctx, opts = {}) => {
      const found = await summaryWorkIn(ctx, opts);
      const work = await readVoiceNamingWork(found, await peopleIn(ctx), {
        ...(opts.again !== undefined && { again: opts.again }),
        shownClipsOf,
      });
      if (opts.force === false) {
        return { ...work.counts, failed: 0 };
      }
      const limit =
        opts.limit ??
        (opts.from ? Number.POSITIVE_INFINITY : VOICE_NAMING_CALLS);
      return voiceNaming(work, limit);
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliSilent: true,
    inNight: true,
    name: "index",
    noLock: true,
    perNight:
      "The memory files past the index's cursors (`projection_cursors`), and only the rows they touch.",
    run: async () => {
      await reindex();
      return { failed: 0 };
    },
  }),
  defineStep({
    cli: false,
    inNight: true,
    logStep: "memory.day-records",
    name: "day-records",
    nightName: "day records",
    perNight:
      "The closed days of the window, each rewritten only when its evidence changed.",
    run: async (ctx) =>
      ctx.closedDays && ctx.closedDays.length > 0
        ? dayRecords(ctx.closedDays, {
            people: await peopleIn(ctx),
            records: ctx.records,
          })
        : { failed: 0 },
  }),
  defineStep({
    cli: true,
    cliOptions: RANGE_OPTS,
    name: "hear-voice-notes",
    noLock: true,
    run: (_ctx, opts = {}) => {
      const window =
        opts.window ??
        (() => {
          const to = opts.to ?? opts.from;
          if (!(opts.from && isDay(opts.from) && to && isDay(to))) {
            throw new Error(
              "--from is a day (YYYY-MM-DD), --to too or left out"
            );
          }
          return { from: opts.from, to };
        })();
      return hearChatVoiceNotes(window);
    },
    spendsOnCli: true,
  }),
  defineStep({
    cli: true,
    cliOptions: RANGE_OPTS,
    name: "historical-units",
    run: (_ctx, opts = {}) =>
      collectHistorical(
        opts.window ? { from: opts.window.from, to: opts.window.to } : opts,
        opts.zones
      ),
  }),
  defineStep({
    cli: true,
    cliOptions: RANGE_OPTS,
    name: "passages",
    run: (_ctx, opts = {}) => rebuildPassages(opts),
  }),
];

const STEPS_BY_NAME = new Map<ProcessingStepName, ProcessingStep>(
  PROCESSING_STEPS.map((s) => [s.name, s])
);

/** Looks up one processing step by its canonical name, typed to its exact result. */
export function processingStepOf<K extends ProcessingStepName>(
  name: K
): ProcessingStep<K> {
  const step = STEPS_BY_NAME.get(name);
  if (!step) {
    throw new Error(`unknown processing step: ${name}`);
  }
  return step as ProcessingStep<K>;
}

/** Runs `name` with `ctx` and `opts`, catching and logging errors when `logStep` is set. */
export async function runProcessingStep<K extends ProcessingStepName>(
  name: K,
  ctx: ProcessingStepContext,
  opts?: ProcessingStepOptions
): Promise<ProcessingStepResults[K] | undefined> {
  const step = processingStepOf(name);
  if (step.logStep) {
    try {
      return await step.run(ctx, opts);
    } catch (e) {
      log("run.error", { ...errorOf(e), step: step.logStep });
      return undefined;
    }
  }
  return await step.run(ctx, opts);
}

/**
 * The night's reads of the long conversations recorded in person: skipped when no voice source is listening (#2958),
 * else summaries then voice naming while `voiceNaming` is on. Shared by `nightly.ts` and tests through `PROCESSING_STEPS`.
 */
export async function runSpokenConversations(
  now: Date,
  existing?: ProcessingStepContext
) {
  if (!listening()) {
    return;
  }
  const ctx: ProcessingStepContext = existing ? { ...existing, now } : { now };
  await runProcessingStep("conversation-summaries", ctx, { force: true });
  if (ctx.summaryWork && settings().voiceNaming) {
    await runProcessingStep("voice-naming", ctx, { force: true });
  }
}

interface NightStepTracker {
  at: string;
  step: <T extends { failed: number }>(
    name: string,
    work: () => Promise<T>
  ) => Promise<T>;
}

/**
 * Runs one night processing step through `steps` (`trackProcessingSteps`), using its declared night label, metering
 * (`metered: true`), and error policy (`logStep`).
 */
export async function runNightStep<K extends ProcessingStepName>(
  steps: NightStepTracker,
  name: K,
  ctx: ProcessingStepContext,
  opts?: ProcessingStepOptions
): Promise<ProcessingStepResults[K]> {
  const step = processingStepOf(name);
  const label = step.nightName ?? step.name;
  if (step.metered) {
    return (await steps.step(
      label,
      () => step.run(ctx, opts) as Promise<{ failed: number }>
    )) as ProcessingStepResults[K];
  }
  steps.at = label;
  return (await runProcessingStep(name, ctx, opts)) as ProcessingStepResults[K];
}

/** The step add-ons (`ADD_ON_STEPS`) in their night order, each through `runNightStep`. */
export async function runAddOnNightSteps(
  steps: NightStepTracker,
  ctx: ProcessingStepContext
) {
  for (const step of ADD_ON_STEPS) {
    // biome-ignore lint/performance/noAwaitInLoops: the add-ons run in night order
    await runNightStep(steps, step.name, ctx);
  }
}

/** Whether `appointments` runs during the night (its output switch). */
export const isAppointmentsNightOn = () => isOn("appointmentsCalendar");

/** Default `now` context for standalone CLI or backfill step calls. */
export const stepContext = (
  extra: Partial<ProcessingStepContext> = {}
): ProcessingStepContext => ({
  now: clock(),
  ...extra,
});
