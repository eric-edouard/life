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
import { episodes } from "../memory/episodes";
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
// order and read by the nightly (`host/nightly.ts`), the memory CLI (`host/command.ts`), and the backfill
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

export interface ProcessingStepOptionSpec {
  description: string;
  flags: string;
}

export interface ProcessingStep {
  /** Whether the memory CLI exposes this step as `bun life memory <name>`. */
  cli: boolean;
  /** Per-step CLI option declarations registered by `command.ts`. */
  cliOptions?: readonly ProcessingStepOptionSpec[];
  /** Short plain description for CLI help. */
  description: string;
  /** Whether a night failure stops the run or logs and continues. */
  errorPolicy: "log" | "stop";
  /** Whether the backfill runs this step. */
  inBackfill?: boolean;
  /** Whether `runNight` runs this step. */
  inNight?: boolean;
  /** Step name logged on `run.error` when `errorPolicy === "log"`. */
  logStep?: string;
  /** Whether `runNight` wraps this step in `steps.step(...)` for metered summary reporting. */
  metered?: boolean;
  /** Canonical CLI and step identifier. */
  name: string;
  /** Label written to `steps.at` / `steps.step` in `runNight` when it differs from `name`. */
  nightName?: string;
  /** Whether the CLI runs this step without taking the memory lock. */
  noLock?: boolean;
  /** Runs the step with shared context and options. */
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

/**
 * Every processing step in night order (followed by CLI/backfill-only steps). `runNight`, `memoryCommand`, and
 * `backfill` read from this one list.
 */
export const PROCESSING_STEPS: readonly ProcessingStep[] = [
  {
    cli: true,
    description: "Name senders known in Contacts",
    errorPolicy: "stop",
    inNight: true,
    name: "contact-people",
    run: () => writeContactPeople(),
  },
  {
    cli: false,
    description: "Gather source evidence for a window",
    errorPolicy: "stop",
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
    description: "Publish gathered units",
    errorPolicy: "stop",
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
    cliOptions: [
      { description: "number of recent days to gather", flags: "--days <n>" },
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "end day (YYYY-MM-DD)", flags: "--to <day>" },
    ],
    description: "Cut gathered evidence into episodes",
    errorPolicy: "stop",
    inBackfill: true,
    inNight: true,
    metered: true,
    name: "episodes",
    run: async (ctx, opts = {}) => {
      const evidence = await evidenceIn(ctx, opts);
      if (opts.publishUnits && evidence.failed.length === 0) {
        await publishUnits(evidence);
      }
      return episodes(evidence);
    },
  },
  {
    cli: true,
    cliOptions: [
      { description: "number of recent days to gather", flags: "--days <n>" },
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "end day (YYYY-MM-DD)", flags: "--to <day>" },
    ],
    description: "Extract observations from gathered evidence",
    errorPolicy: "stop",
    inBackfill: true,
    inNight: true,
    metered: true,
    name: "extract",
    run: async (ctx, opts = {}) => extract(await evidenceIn(ctx, opts)),
  },
  {
    cli: true,
    description: "Write project situations from open matters",
    errorPolicy: "log",
    inNight: true,
    logStep: "memory.project-situations",
    name: "project-situations",
    nightName: "project situations",
    run: async (ctx) => projectSituations(await peopleIn(ctx), ctx.records),
  },
  {
    cli: true,
    description: "Record days captured by the pendant",
    errorPolicy: "stop",
    inNight: true,
    name: "recorded-days",
    run: () => writeRecordedDays(),
  },
  {
    cli: true,
    description: "Count every exchange of every year",
    errorPolicy: "stop",
    inNight: true,
    name: "exchange-counts",
    run: async (ctx) =>
      Promise.resolve(
        writeExchangeCounts(
          await everyYearIn(ctx),
          (await peopleIn(ctx)).resolve
        )
      ),
  },
  {
    cli: false,
    description: "Write kept mentions from all years",
    errorPolicy: "stop",
    inNight: true,
    name: "mentions",
    run: async (ctx) => Promise.resolve(writeMentions(await everyYearIn(ctx))),
  },
  {
    cli: true,
    description: "Judge who is close personally",
    errorPolicy: "stop",
    inNight: true,
    metered: true,
    name: "closeness",
    run: async (ctx) => closeness(await lastYearsIn(ctx)),
  },
  {
    cli: true,
    cliOptions: [
      { description: "rebuild only one page id", flags: "--only <id>" },
      {
        description: "rebuild matching pages from scratch",
        flags: "--rebuild",
      },
    ],
    description: "Write person and area pages",
    errorPolicy: "stop",
    inNight: true,
    metered: true,
    name: "pages",
    run: (_ctx, opts = {}) =>
      pages({ only: opts.only, rebuild: opts.rebuild ?? false }),
  },
  {
    cli: true,
    description: "Write communication styles per paged person",
    errorPolicy: "log",
    inNight: true,
    logStep: "memory.communication-style",
    name: "communication-styles",
    nightName: "communication styles",
    run: async (ctx) => communicationStyles(await everyYearIn(ctx)),
  },
  {
    cli: true,
    description: "Write person situations",
    errorPolicy: "stop",
    inNight: true,
    name: "situations",
    run: () =>
      situations({ personaOf: personaReadingsOf, storyOf: storyTextOf }),
  },
  {
    cli: true,
    description: "Extract appointments for the calendar",
    errorPolicy: "stop",
    inNight: true,
    name: "appointments",
    run: () => appointments(),
  },
  {
    cli: true,
    description: "Write personas for paged people",
    errorPolicy: "stop",
    inNight: true,
    name: "personas",
    run: async (ctx) => personas(await everyYearIn(ctx)),
  },
  {
    cli: true,
    cliOptions: [
      { description: "first month (YYYY-MM)", flags: "--from <month>" },
      { description: "run model calls instead of counting", flags: "--force" },
    ],
    description: "Count or write closed-month histories",
    errorPolicy: "log",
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
    cliOptions: [
      { description: "window in days", flags: "--days <n>" },
      { description: "run model calls instead of counting", flags: "--force" },
    ],
    description: "Count or run mentions reads over finished exchanges",
    errorPolicy: "log",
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
    cliOptions: [
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "run model calls instead of counting", flags: "--force" },
    ],
    description: "Count or write spoken conversation summaries",
    errorPolicy: "log",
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
    cliOptions: [
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "run model calls instead of counting", flags: "--force" },
      { description: "re-ask parts with stored replies", flags: "--again" },
    ],
    description: "Count or guess unnamed voices in spoken conversations",
    errorPolicy: "log",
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
    description: "Rebuild the search index",
    errorPolicy: "stop",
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
    description: "Write day records for closed days",
    errorPolicy: "log",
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
  {
    cli: false,
    description: "Read nightly report actions and to-do checks",
    errorPolicy: "stop",
    inNight: true,
    name: "actions",
    run: () => Promise.resolve({ failed: 0 }),
  },
  {
    cli: false,
    description: "Commit memory and truth in the data repo",
    errorPolicy: "stop",
    inNight: true,
    name: "commit",
    run: () => Promise.resolve({ failed: 0 }),
  },
  {
    cli: false,
    description: "Update daily spending totals",
    errorPolicy: "stop",
    inNight: true,
    name: "spending",
    run: () => Promise.resolve({ failed: 0 }),
  },
  {
    cli: true,
    cliOptions: [
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "end day (YYYY-MM-DD)", flags: "--to <day>" },
    ],
    description: "Transcribe chat voice notes for a day range",
    errorPolicy: "stop",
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
    cliOptions: [
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "end day (YYYY-MM-DD)", flags: "--to <day>" },
    ],
    description: "Collect historical units without a model",
    errorPolicy: "stop",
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
    cliOptions: [
      { description: "start day (YYYY-MM-DD)", flags: "--from <day>" },
      { description: "end day (YYYY-MM-DD)", flags: "--to <day>" },
    ],
    description: "Rebuild search passages for a day range",
    errorPolicy: "stop",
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

/** Runs `name` with `ctx` and `opts`, catching and logging errors when `errorPolicy === "log"`. */
export async function runProcessingStep<T = unknown>(
  name: string,
  ctx: ProcessingStepContext,
  opts?: ProcessingStepOptions
): Promise<T | undefined> {
  const step = processingStepOf(name);
  if (step.errorPolicy === "log") {
    try {
      return (await step.run(ctx, opts)) as T;
    } catch (e) {
      log("run.error", {
        ...errorOf(e),
        step: step.logStep ?? `memory.${step.name}`,
      });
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
