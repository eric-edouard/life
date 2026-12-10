import { addOnOf } from "../core/add-ons";
import { clock } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { Engine } from "../core/names";
import { isOn } from "../core/outputs";
import { settings } from "../core/settings";
import { appointments } from "../memory/appointments";
import { closeness, lastYearsOf, readWithPeople } from "../memory/closeness";
import { communicationStyles } from "../memory/communication-styles";
import { writeContactPeople } from "../memory/contact-people";
import {
  type ConversationSummaryWork,
  conversationSummaries,
  NIGHT_CALLS,
  readConversationSummaryWork,
} from "../memory/conversation-summaries";
import { dayRecords } from "../memory/day-records";
import { episodes, episodesStep } from "../memory/episodes";
import { writeExchangeCounts } from "../memory/exchange-counts";
import {
  type ExchangeReadWork,
  exchangeReads,
  readExchangeReadWork,
} from "../memory/exchange-reads";
import { extract } from "../memory/extract";
import {
  DAYS,
  type Evidence,
  gather,
  hearChatVoiceNotes,
} from "../memory/gather";
import { collectHistorical } from "../memory/historical-collection";
import { reindex } from "../memory/index-writer";
import type { readMatterRecords } from "../memory/matters/matters";
import { writeMentions } from "../memory/mentions";
import { pages } from "../memory/pages";
import { rebuildPassages } from "../memory/passage-rebuild";
import { projectSituations } from "../memory/project-situations";
import { writeRecordedDays } from "../memory/recorded-days";
import { situations } from "../memory/situations";
import { publishUnits } from "../memory/unit-writer";
import {
  readVoiceNamingWork,
  VOICE_NAMING_CALLS,
  voiceNaming,
} from "../memory/voice-naming";
import { readPeople } from "../memory/who";
import {
  dayNow,
  isDay,
  lastDays,
  localDate,
  type Window,
} from "../memory/zones";
import {
  type HistoryWork,
  histories,
  readHistoryWork,
  storyTextOf,
} from "../personal/histories";
import { personaReadingsOf, personas } from "../personal/personas";
import type { SourceEvent } from "../records/source";

// One declarative inventory of Life's processing steps (`docs/glossary.md`, "processing step"), ordered in night
// order and read by the nightly (`host/nightly.ts`), the memory CLI (`host/memory-command.ts`), and the backfill
// (`host/backfill.ts`). Matters steps stay out of this table while the matters rebuild is in flight.

type People = Awaited<ReturnType<typeof readPeople>>;
type WithPeople = Awaited<ReturnType<typeof readWithPeople>>;
type MatterRecords = Awaited<ReturnType<typeof readMatterRecords>>;

/** Shared per-run inputs for a batch of processing steps: each heavy read runs once and is reused by later steps. */
export interface ProcessingStepContext {
  addOns?: {
    histories?: ReturnType<typeof addOnOf>;
    personas?: boolean;
  };
  chats?: SourceEvent[];
  closedDays?: string[];
  engine?: Engine;
  everyYear?: WithPeople;
  evidence?: Evidence;
  exchangeReadWork?: ExchangeReadWork;
  historyWork?: HistoryWork | null;
  lastYears?: WithPeople;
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
  limit?: number;
  only?: string;
  publishUnits?: boolean;
  rebuild?: boolean;
  to?: string;
  window?: Window;
  zones?: Parameters<typeof collectHistorical>[1];
}

export interface ProcessingStep {
  cli: boolean;
  cliOptions?: readonly string[];
  inBackfill?: boolean;
  inNight?: boolean;
  /** When set, a failure is caught and logged under this step name instead of stopping the run. */
  logStep?: string;
  metered?: boolean;
  name: string;
  nightName?: string;
  noLock?: boolean;
  run: (
    ctx: ProcessingStepContext,
    opts?: ProcessingStepOptions
  ) => Promise<unknown>;
}

const peopleIn = async (ctx: ProcessingStepContext) => {
  ctx.people ??= await readPeople();
  return ctx.people;
};

const everyYearIn = async (ctx: ProcessingStepContext) => {
  ctx.everyYear ??= await readWithPeople(new Date(0));
  return ctx.everyYear;
};

const lastYearsIn = async (ctx: ProcessingStepContext) => {
  if (!ctx.lastYears) {
    ctx.lastYears = ctx.everyYear
      ? lastYearsOf(ctx.everyYear)
      : await readWithPeople();
  }
  return ctx.lastYears;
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

/** Prepares `everyYear`, `lastYears`, exchange counts, mentions, and pending history/exchange-read work once per night. */
export async function prepareYearWork(
  ctx: ProcessingStepContext,
  from: string
) {
  const everyYear = await everyYearIn(ctx);
  const people = await peopleIn(ctx);
  writeExchangeCounts(everyYear, people.resolve);
  writeMentions(everyYear);
  const history = ctx.addOns?.histories;
  ctx.historyWork = history
    ? await readHistoryWork(everyYear, people, {
        from: history.from,
        today: localDate(ctx.now.toISOString()),
      }).catch((e: Error) => {
        log("run.error", { ...errorOf(e), step: "memory.history" });
        return null;
      })
    : null;
  ctx.exchangeReadWork = null;
  try {
    ctx.exchangeReadWork = readExchangeReadWork(
      everyYear,
      people,
      ctx.now,
      from
    );
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "memory.exchange-reads" });
  }
  ctx.lastYears = lastYearsOf(everyYear);
  return {
    everyYear,
    lastYears: ctx.lastYears,
    pending: ctx.historyWork,
    reads: ctx.exchangeReadWork,
  };
}

const WINDOW_OPTS = ["--days <n>", "--from <day>", "--to <day>"];
const RANGE_OPTS = ["--from <day>", "--to <day>"];
const nightMark = (name: string): ProcessingStep => ({
  cli: false,
  inNight: true,
  name,
  run: () => Promise.resolve({ failed: 0 }),
});

/**
 * Every processing step in night order (followed by CLI/backfill-only steps). `runNight`, `memoryCommand`, and
 * `backfill` read from this one list.
 */
export const PROCESSING_STEPS: readonly ProcessingStep[] = [
  {
    cli: true,
    inNight: true,
    name: "contact-people",
    run: () => writeContactPeople(),
  },
  {
    cli: false,
    inBackfill: true,
    inNight: true,
    name: "gather",
    run: async (ctx, opts = {}) => {
      const window =
        opts.window ?? ctx.window ?? windowFromOptions(ctx.now, opts);
      const evidence = await gather(
        window,
        await peopleIn(ctx),
        opts.engine === undefined
          ? undefined
          : { engine: opts.engine, files: false, voice: false }
      );
      ctx.evidence = evidence;
      return evidence;
    },
  },
  {
    cli: false,
    inNight: true,
    name: "units",
    run: async (ctx) => {
      const evidence = await evidenceIn(ctx);
      if (evidence.failed.length === 0) {
        await publishUnits(evidence);
      }
      return { failed: 0 };
    },
  },
  {
    cli: true,
    cliOptions: WINDOW_OPTS,
    inBackfill: true,
    inNight: true,
    metered: true,
    name: "episodes",
    run: async (ctx, opts = {}) => {
      const evidence = await evidenceIn(ctx, opts);
      return opts.publishUnits ? episodesStep(evidence) : episodes(evidence);
    },
  },
  {
    cli: true,
    cliOptions: WINDOW_OPTS,
    inBackfill: true,
    inNight: true,
    metered: true,
    name: "extract",
    run: async (ctx, opts = {}) => extract(await evidenceIn(ctx, opts)),
  },
  {
    cli: true,
    inNight: true,
    logStep: "memory.project-situations",
    name: "project-situations",
    nightName: "project situations",
    run: async (ctx) => projectSituations(await peopleIn(ctx), ctx.records),
  },
  {
    cli: true,
    inNight: true,
    name: "recorded-days",
    run: () => writeRecordedDays(),
  },
  {
    cli: true,
    inNight: true,
    name: "exchange-counts",
    run: async (ctx) =>
      writeExchangeCounts(
        await everyYearIn(ctx),
        (await peopleIn(ctx)).resolve
      ),
  },
  {
    cli: false,
    inNight: true,
    name: "mentions",
    run: async (ctx) => writeMentions(await everyYearIn(ctx)),
  },
  {
    cli: true,
    inNight: true,
    metered: true,
    name: "closeness",
    run: async (ctx) => closeness(await lastYearsIn(ctx)),
  },
  {
    cli: true,
    cliOptions: ["--only <id>", "--rebuild"],
    inNight: true,
    metered: true,
    name: "pages",
    run: (_ctx, opts = {}) =>
      pages({ only: opts.only, rebuild: opts.rebuild ?? false }),
  },
  {
    cli: true,
    inNight: true,
    logStep: "memory.communication-style",
    name: "communication-styles",
    nightName: "communication styles",
    run: async (ctx) => communicationStyles(await everyYearIn(ctx)),
  },
  {
    cli: true,
    inNight: true,
    name: "situations",
    run: () =>
      situations({ personaOf: personaReadingsOf, storyOf: storyTextOf }),
  },
  {
    cli: true,
    inNight: true,
    name: "appointments",
    run: () => appointments(),
  },
  {
    cli: true,
    inNight: true,
    name: "personas",
    run: async (ctx) => personas(await everyYearIn(ctx)),
  },
  {
    cli: true,
    cliOptions: ["--from <month>", "--force"],
    inNight: true,
    logStep: "memory.history",
    name: "histories",
    run: async (ctx, opts = {}) => {
      if (ctx.historyWork !== undefined) {
        return ctx.historyWork ? histories(ctx.historyWork) : { failed: 0 };
      }
      const from = opts.from ?? addOnOf("histories")?.from;
      if (!from) {
        throw new Error(
          "histories needs --from YYYY-MM, or the `histories` add-on"
        );
      }
      const pending = await readHistoryWork(
        await everyYearIn(ctx),
        await peopleIn(ctx),
        { from, today: dayNow() }
      );
      if (!pending) {
        return { failed: 1 };
      }
      return opts.force ? histories(pending) : { ...pending.counts, failed: 0 };
    },
  },
  {
    cli: true,
    cliOptions: ["--days <n>", "--force"],
    inNight: true,
    logStep: "memory.exchange-reads",
    name: "exchange-reads",
    nightName: "exchange reads",
    run: async (ctx, opts = {}) => {
      if (ctx.exchangeReadWork !== undefined) {
        return ctx.exchangeReadWork
          ? exchangeReads(ctx.exchangeReadWork)
          : { failed: 0 };
      }
      const pending = readExchangeReadWork(
        await everyYearIn(ctx),
        await peopleIn(ctx),
        ctx.now,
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
  },
  {
    cli: true,
    cliOptions: ["--from <day>", "--force"],
    inBackfill: true,
    inNight: true,
    logStep: "memory.conversation-summaries",
    name: "conversation-summaries",
    nightName: "conversation summaries",
    run: async (ctx, opts = {}) => {
      const found = await summaryWorkIn(ctx, opts);
      if (opts.force === false) {
        return { ...found.counts, failed: 0 };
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
  },
  {
    cli: true,
    cliOptions: ["--from <day>", "--force", "--again"],
    inNight: true,
    logStep: "memory.voice-naming",
    name: "voice-naming",
    run: async (ctx, opts = {}) => {
      const found = await summaryWorkIn(ctx, opts);
      const work = await readVoiceNamingWork(
        found,
        await peopleIn(ctx),
        undefined,
        undefined,
        {
          ...(opts.again !== undefined && { again: opts.again }),
          ...(ctx.chats !== undefined && { chats: ctx.chats }),
        }
      );
      if (opts.force === false) {
        return { ...work.counts, failed: 0 };
      }
      const limit =
        opts.limit ??
        (opts.from ? Number.POSITIVE_INFINITY : VOICE_NAMING_CALLS);
      return voiceNaming(work, limit);
    },
  },
  {
    cli: true,
    inNight: true,
    name: "index",
    noLock: true,
    run: async () => {
      await reindex();
      return { failed: 0 };
    },
  },
  {
    cli: false,
    inNight: true,
    logStep: "memory.day-records",
    name: "day-records",
    nightName: "day records",
    run: async (ctx) =>
      ctx.closedDays && ctx.closedDays.length > 0
        ? dayRecords(ctx.closedDays, {
            people: await peopleIn(ctx),
            records: ctx.records,
          })
        : { failed: 0 },
  },
  nightMark("actions"),
  nightMark("commit"),
  nightMark("spending"),
  {
    cli: true,
    cliOptions: RANGE_OPTS,
    inBackfill: true,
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
  },
  {
    cli: true,
    cliOptions: RANGE_OPTS,
    inBackfill: true,
    name: "historical-units",
    run: (_ctx, opts = {}) =>
      collectHistorical(
        opts.window ? { from: opts.window.from, to: opts.window.to } : opts,
        opts.zones
      ),
  },
  {
    cli: true,
    cliOptions: RANGE_OPTS,
    name: "passages",
    run: (_ctx, opts = {}) => rebuildPassages(opts),
  },
];

const STEPS_BY_NAME = new Map(PROCESSING_STEPS.map((s) => [s.name, s]));

/** Looks up one processing step by its canonical name. */
export function processingStepOf(name: string): ProcessingStep {
  const step = STEPS_BY_NAME.get(name);
  if (!step) {
    throw new Error(`unknown processing step: ${name}`);
  }
  return step;
}

/** Runs `name` with `ctx` and `opts`, catching and logging errors when `logStep` is set. */
export async function runProcessingStep<T = unknown>(
  name: string,
  ctx: ProcessingStepContext,
  opts?: ProcessingStepOptions
): Promise<T | undefined> {
  const step = processingStepOf(name);
  if (step.logStep) {
    try {
      return (await step.run(ctx, opts)) as T;
    } catch (e) {
      log("run.error", { ...errorOf(e), step: step.logStep });
      return undefined;
    }
  }
  return (await step.run(ctx, opts)) as T;
}

/**
 * The night's reads of the long conversations recorded in person: summaries, then voice naming while `voiceNaming` is
 * on. Shared by `nightly.ts` and its tests through `PROCESSING_STEPS`.
 */
export async function runSpokenConversations(
  now: Date,
  chats: SourceEvent[],
  existing?: ProcessingStepContext
) {
  const ctx: ProcessingStepContext = existing
    ? { ...existing, chats, now }
    : { chats, now };
  await runProcessingStep("conversation-summaries", ctx, { force: true });
  if (ctx.summaryWork && settings().voiceNaming) {
    await runProcessingStep("voice-naming", ctx, { force: true });
  }
}

export type EpisodesResult = Awaited<ReturnType<typeof episodes>>;
export type ExtractResult = Awaited<ReturnType<typeof extract>>;
export type PagesResult = Awaited<ReturnType<typeof pages>>;

interface NightStepTracker {
  at: string;
  step: <T extends { failed: number }>(
    name: string,
    work: () => Promise<T>
  ) => Promise<T>;
}

/**
 * Runs one night processing step through `steps` (`trackProcessingSteps`), using its declared night label, metering
 * (`metered: true`), and error policy (`errorPolicy: "log" | "stop"`).
 */
export async function runNightStep<T = unknown>(
  steps: NightStepTracker,
  name: string,
  ctx: ProcessingStepContext,
  opts?: ProcessingStepOptions
): Promise<T | undefined> {
  const step = processingStepOf(name);
  const label = step.nightName ?? step.name;
  if (step.metered) {
    return (await steps.step(
      label,
      () => step.run(ctx, opts) as Promise<{ failed: number }>
    )) as T;
  }
  steps.at = label;
  return await runProcessingStep<T>(name, ctx, opts);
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
