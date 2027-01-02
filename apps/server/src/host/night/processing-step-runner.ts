import { SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { appointments } from "../../memory/appointments/build-appointments";
import type { communicationStyles } from "../../memory/communication-styles/communication-styles";
import type { dayRecords } from "../../memory/day-records";
import type { episodes } from "../../memory/episodes/episodes";
import type { collectHistorical } from "../../memory/historical-collection";
import type { extract } from "../../memory/observations/extract";
import type { learnSkills } from "../../memory/observer/learn-skills-writer";
import type { pages } from "../../memory/pages/pages";
import type {
  projectSituations,
  situations,
} from "../../memory/pages/situations";
import type {
  closeness,
  conversationSummaries,
  exchangeReads,
  writeContactPeople,
  writeExchangeCounts,
  writeMentions,
} from "../../memory/people/mentions-writer";
import type { voiceNaming } from "../../memory/people/voice-naming";
import { withCallsAlone } from "../../memory/runs/run";
import { unlockedFor } from "../../memory/store/memory-lock";
import type {
  Evidence,
  hearChatVoiceNotes,
  rebuildPassages,
  writeRecordedDays,
} from "../../memory/units/gather";
import { gather } from "../../memory/units/gather";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { ADD_ON_STEPS } from "../../personal/personal-add-ons";
import type { prepareFirstMessage } from "../life-thread/first-message";
import type { whatIsNew } from "./night-reads";
import type {
  NightProcessingContext,
  ProcessingStepOptions,
} from "./processing-step-context";
import { peopleIn } from "./processing-step-context";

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
  "first-message": Awaited<ReturnType<typeof prepareFirstMessage>>;
  gather: Evidence;
  "hear-voice-notes": Awaited<ReturnType<typeof hearChatVoiceNotes>>;
  "historical-units": Awaited<ReturnType<typeof collectHistorical>>;
  icons: { failed: number };
  index: { failed: number };
  "learned-skills": Awaited<ReturnType<typeof learnSkills>>;
  "matter-episodes": { failed: number };
  "matter-records": { failed: number };
  matters: { failed: number };
  mentions: ReturnType<typeof writeMentions>;
  pages: Awaited<ReturnType<typeof pages>>;
  passages: Awaited<ReturnType<typeof rebuildPassages>>;
  "project-situations": Awaited<ReturnType<typeof projectSituations>>;
  "recorded-days": Awaited<ReturnType<typeof writeRecordedDays>>;
  "report-facts": Awaited<ReturnType<typeof whatIsNew>>;
  situations: Awaited<ReturnType<typeof situations>>;
  units: { failed: number };
  "voice-naming":
    | Awaited<ReturnType<typeof voiceNaming>>
    | { conversations?: number; failed: number; parts?: number };
  "year-work": { failed: number };
}

export type ProcessingStepName = keyof ProcessingStepResults;

export interface ProcessingStep<
  K extends ProcessingStepName = ProcessingStepName,
> {
  inNight?: boolean;
  enrichment?: boolean;
  /** When set, a failure is caught and logged under this step name instead of stopping the run. */
  logStep?: string;
  metered?: boolean;
  name: K;
  nightName?: string;
  nightWhen?: (ctx: NightProcessingContext) => boolean;
  /** What the step reads on one night at ten years of data, in one sentence (`scripts/gates/night-cursors.test.ts`). */
  perNight?: string;
  prepare?: (ctx: NightProcessingContext) => Promise<void>;
  run: (
    ctx: NightProcessingContext,
    opts?: ProcessingStepOptions
  ) => Promise<ProcessingStepResults[K]>;
  trackNight?: boolean;
}

export interface NightStepTracker {
  at: string;
  step: <T extends { failed: number }>(
    name: string,
    work: () => Promise<T>
  ) => Promise<T>;
}

export type NightOutcome<T> =
  | { state: "ok"; result: T }
  | { state: "failed"; error: string };

export type NightOutcomes = {
  [K in ProcessingStepName]?: NightOutcome<ProcessingStepResults[K]>;
};

const hasFailedCount = (
  value: ProcessingStepResults[ProcessingStepName]
): value is Extract<
  ProcessingStepResults[ProcessingStepName],
  { failed: number }
> => "failed" in value && typeof value.failed === "number";

export async function runNightStep(
  step: ProcessingStep,
  tracker: NightStepTracker,
  ctx: NightProcessingContext
): Promise<NightOutcome<ProcessingStepResults[ProcessingStepName]>> {
  const label = step.nightName ?? step.name;
  if (step.trackNight !== false) {
    tracker.at = label;
  }
  try {
    const result = await (step.metered === true
      ? tracker.step(label, async () => {
          const out = await step.run(ctx);
          return hasFailedCount(out) ? out : { failed: 0 };
        })
      : step.run(ctx));
    return {
      result,
      state: "ok",
    };
  } catch (error) {
    rethrowModelPause(error);
    if (step.logStep === undefined || step.logStep === "") {
      throw error;
    }
    log("run.error", { ...errorOf(error), step: step.logStep });
    return { error: errorOf(error).error, state: "failed" };
  }
}

/** What the day pass runs, in order: from what arrived to the index, then the situations, which readers check against it, and Life's first message. */
const DAY_STEPS = [
  "units",
  "episodes",
  "extract",
  // Before the situations: a reader shows a part once the episodes it cites are in the index.
  "index",
  "project-situations",
  "situations",
  // After the pages: its calls are slow, and none waits for them.
  "matter-episodes",
  // Last: it is shown his situation and the matters as this pass left them, those just made true included.
  "first-message",
] as const satisfies readonly ProcessingStepName[];

/**
 * The steps of the day pass, over one gathering of its window.
 */
export async function runDayProcessingWith(
  lookup: <K extends ProcessingStepName>(name: K) => ProcessingStep<K>,
  steps: Pick<NightStepTracker, "step">,
  ctx: NightProcessingContext & Required<Pick<NightProcessingContext, "window">>
) {
  return await withCallsAlone(
    (call) =>
      unlockedFor(call, {
        everyMs: SECOND,
        waitMs: Number.POSITIVE_INFINITY,
      }),
    async () => {
      ctx.evidence = await gather(ctx.window, await peopleIn(ctx), {
        files: false,
      });
      let failed = 0;
      for (const name of DAY_STEPS) {
        try {
          await steps.step(
            name,
            () => lookup(name).run(ctx) as Promise<{ failed: number }>
          );
        } catch (error) {
          rethrowModelPause(error);
          failed += 1;
          log("run.error", { ...errorOf(error), step: `memory.day.${name}` });
        }
      }
      return { failed };
    }
  );
}
