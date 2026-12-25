import { clock } from "../../core/clock";
import type { Engine } from "../../core/engine";
import type { collectHistorical } from "../../memory/historical-collection";
import type { readMatterRecords } from "../../memory/matters/matters";
import { readWithPeople } from "../../memory/people/closeness";
import type { ConversationSummaryWork } from "../../memory/people/conversation-summaries";
import { readConversationSummaryWork } from "../../memory/people/conversation-summaries";
import type { ExchangeReadWork } from "../../memory/people/exchange-counts";
import {
  EXCHANGE_READ_SLACK,
  readExchangeReadWork,
} from "../../memory/people/exchange-counts";
import type { People } from "../../memory/people/read-people";
import { readPeopleWithStamp } from "../../memory/people/read-people";
import { dayStart, lastDays } from "../../memory/time/zone-store";
import type { Window } from "../../memory/time/zone-time";
import { isDay } from "../../memory/time/zone-time";
import { readChatDirectory } from "../../memory/units/changed-periods";
import type { Evidence } from "../../memory/units/gather";
import { DAYS, gather } from "../../memory/units/gather";
import { refreshPeriodDirectory } from "../../memory/units/period-writer";
import type { AddOnStepContext } from "../../personal/personal-add-ons";

type MatterRecords = Awaited<ReturnType<typeof readMatterRecords>>;

interface ProcessingStepContext extends AddOnStepContext {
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

/** Shared per-run inputs for a batch of processing steps: each heavy read runs once and is reused by later steps. */
interface NightProcessingInputs {
  mayEnrich?: () => Promise<boolean>;
  evidenceRead?: Promise<Evidence>;
  isNight?: boolean;
  peopleRead?: Promise<People>;
  since?: string;
}

export type NightProcessingContext = ProcessingStepContext &
  NightProcessingInputs;

export const peopleIn = (ctx: NightProcessingContext): Promise<People> => {
  ctx.peopleRead ??= ctx.people
    ? Promise.resolve(ctx.people)
    : readPeopleWithStamp();
  return ctx.peopleRead;
};

/**
 * The exchange reads' work from the window `from` back a week (`EXCHANGE_READ_SLACK`) and the chat directory, never
 * every year.
 */
export const exchangeReadWorkIn = async (
  ctx: NightProcessingContext,
  from: string
) => {
  const people = await peopleIn(ctx);
  const readAt = clock();
  const read = await readWithPeople(
    new Date(dayStart(from).getTime() - EXCHANGE_READ_SLACK)
  );
  return readExchangeReadWork(
    { ...read, readAt },
    readChatDirectory(people.resolve, refreshPeriodDirectory()),
    people,
    ctx.now,
    from
  );
};

/** Validates `--from` / `--to` day bounds, or defaults to the last `--days` days. */
function windowFromOptions(
  now: Date,
  opts: Pick<ProcessingStepOptions, "days" | "from" | "to" | "window"> = {}
): Window {
  if (opts.window) {
    return opts.window;
  }
  const { from } = opts;
  const to = opts.to ?? from;
  if ((from !== undefined && from !== "") || (to !== undefined && to !== "")) {
    if (from === undefined || to === undefined || !isDay(from) || !isDay(to)) {
      throw new Error(
        "--from is a day (YYYY-MM-DD), and --to one only with it"
      );
    }
    return { from, to };
  }
  return lastDays(now, Number(opts.days ?? DAYS));
}

export const evidenceIn = (
  ctx: NightProcessingContext,
  opts: ProcessingStepOptions = {}
): Promise<Evidence> => {
  const window = ctx.window ?? windowFromOptions(ctx.now, opts);
  ctx.evidenceRead ??= ctx.evidence
    ? Promise.resolve(ctx.evidence)
    : Promise.resolve(peopleIn(ctx)).then((people) =>
        gather(
          window,
          people,
          opts.gatherTextOnly === true
            ? { engine: opts.engine, files: false, voice: false }
            : undefined
        )
      );
  return ctx.evidenceRead;
};

export const summaryWorkIn = async (
  ctx: NightProcessingContext,
  opts: ProcessingStepOptions = {}
) => {
  const hasFrom = opts.from !== undefined && opts.from !== "";
  if (ctx.summaryWork && !hasFrom) {
    return ctx.summaryWork;
  }
  const work = await readConversationSummaryWork(
    ctx.now,
    await peopleIn(ctx),
    hasFrom ? { from: opts.from } : undefined
  );
  if (!hasFrom) {
    ctx.summaryWork = work;
  }
  return work;
};

/** Default `now` context for standalone CLI or backfill step calls. */
export const stepContext = (
  extra: Partial<NightProcessingContext> = {}
): NightProcessingContext => ({
  now: clock(),
  ...extra,
});
