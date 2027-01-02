import { z } from "zod";

import { clock } from "../../core/clock";
import {
  basePropertiesOf,
  Consent as SetupConsent,
  sendToDeveloper,
} from "../../core/developer-reporting";
import { isObject } from "../../core/json";
import { SyncLockTimeout } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { setSettings, settings } from "../../core/settings";
import { ALL_SETUP_PAGES } from "../../wire/settings/mac-step-catalog";
import { hasPairedPhone } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { isSetUp } from "./init";

// Optional setup reporting. Only an explicit enable at Start creates a consent. A step never grants it.

/** The setup commands as reported: an allowlisted command's fixed first words, never its arguments. */
const SETUP_REPORT_COMMANDS = [
  "ai",
  "backup-folders",
  "backup-start",
  "computer",
  "connect-google",
  "init",
  "install-speech",
  "other",
  "pair",
  "settings",
  "setup-languages",
  "sign-in-claude",
  "sign-in-claude-install",
  "sign-in-codex",
  "sign-in-codex-install",
  "sign-in-codex-model",
  "sign-in-codex-models",
  "sign-in-codex-remove",
  "sign-in-codex-update",
  "sign-in-openrouter",
  "voice-start",
  "voice-status",
] as const;
const SetupCommand = z.enum(SETUP_REPORT_COMMANDS);
type SetupCommand = z.infer<typeof SetupCommand>;

/** Setup's pages, by id (the setup catalog's), and Windows' closing screen (`done`): the only step a report names. A
 * paired phone finishes setup first (`setup_finished`, then silence), so `done` reaches the report only when he chose
 * to pair later. */
const SetupStep = z.enum([...ALL_SETUP_PAGES, "done"]);
type SetupStep = z.infer<typeof SetupStep>;

/** The supervisor's stages (`supervisor_stage`, each reached once per start) and the steps whose failure it reports
 * (`supervisor_error`): fixed words, never an error's text. */
const SupervisorStage = z.enum([
  "started",
  "page_served",
  "open_page",
  "tray_started",
  "first_reconcile",
  "menu_told",
  "gateway_started",
  "reconcile",
  "minute",
  "menu_read",
  "menu_timeout",
  "handoff_open",
  "handoff_write",
  "voice_switches",
  "quit",
]);
export type SupervisorStage = z.infer<typeof SupervisorStage>;

// Life.app passes only these operation names. No helper arguments or output cross this boundary.
const MacOperation = z.enum([
  "backup-folders",
  "connect-google",
  "sign-in-claude",
  "sign-in-codex",
  "sign-in-openrouter",
  "sources-save",
  "web-address-pick",
  "web-address-read",
  "whatsapp-qr",
]);
const MacStep = z.enum(ALL_SETUP_PAGES);
const MacReport = z.union([
  z.tuple([MacStep]),
  z.tuple([
    MacStep,
    MacOperation,
    z.enum(["ok", "failed", "cancelled", "stalled"]),
    z
      .string()
      .regex(/^[0-9]{1,8}$/u)
      .transform(Number),
  ]),
]);

const Seconds = z.int().nonnegative();
/** Every field an event may carry: fixed words and whole numbers alone, nothing he typed and nothing a command printed. */
const SetupProperties = z
  .object({
    command: z.union([SetupCommand, MacOperation]).optional(),
    error: z.enum(["job_refused"]).optional(),
    exit_code: z.int().optional(),
    outcome: z.enum(["ok", "failed", "cancelled"]).optional(),
    platform: z.enum(["windows", "macos"]),
    seconds: Seconds.optional(),
    stage: SupervisorStage.optional(),
    step: SetupStep.optional(),
  })
  .strict();
type SetupProperties = Omit<z.input<typeof SetupProperties>, "platform">;
const SetupEvent = z.enum([
  "setup_started",
  "setup_step",
  "setup_command",
  "setup_stalled",
  "setup_finished",
  "supervisor_stage",
  "supervisor_error",
]);
type SetupEvent = z.infer<typeof SetupEvent>;

/** A command's reported name: its longest run of first words on the list, else `other`. Pure. */
export const setupCommandOf = (args: readonly string[]): SetupCommand => {
  const named = [3, 2, 1]
    .map((n) => SetupCommand.safeParse(args.slice(0, n).join("-")).data)
    .find((command) => command !== undefined && command !== "other");
  return named ?? "other";
};

/**
 * One setup event as it leaves, for the switch's ID: the release, the platform and fixed fields alone; none when a field
 * is not one of the fixed ones. Pure.
 */
export const setupCaptureOf = (
  id: string,
  event: unknown,
  fields: unknown,
  platform: "windows" | "macos" = hostPlatform.windows ? "windows" : "macos"
): { event: string; properties: Record<string, unknown> } | undefined => {
  const named = SetupEvent.safeParse(event);
  const parsed = SetupProperties.safeParse(
    isObject(fields) ? { ...fields, platform } : undefined
  );
  if (!(named.success && parsed.success)) {
    return undefined;
  }
  return {
    event: named.data,
    properties: { ...basePropertiesOf(id), ...parsed.data },
  };
};

/** What the reporter reads and does, replaced in tests. */
interface SetupReportingDeps {
  everyStallMs: number;
  firstStallMs: number;
  /** Whether setup is finished: Life set up and a phone paired. */
  isFinished: () => boolean;
  now: () => number;
  /** `reporting.setup` as stored: only a valid ID and start enable events. */
  read: () => unknown;
  send: (payload: {
    event: string;
    properties: Record<string, unknown>;
  }) => void;
  write: (value: false) => void;
}

/** A command silent this long is reported stalled once, then again each `every` it stays silent. */
export const STALL_MS = { every: 600_000, first: 120_000 } as const;

/** Whether the last write found the settings lock busy: a busy streak is logged once. */
let isSettingsBusy = false;

const DEFAULTS: SetupReportingDeps = {
  everyStallMs: STALL_MS.every,
  firstStallMs: STALL_MS.first,
  isFinished: () => (!hostPlatform.windows || isSetUp()) && hasPairedPhone(),
  now: () => clock().getTime(),
  read: () => settings().reporting?.setup,
  send: sendToDeveloper,
  // Never wait on the Windows supervisor loop. A busy finish retries at the next read.
  write: (setup) => {
    try {
      setSettings((now) => ({ reporting: { ...now.reporting, setup } }), 0);
      isSettingsBusy = false;
    } catch (error) {
      if (error instanceof SyncLockTimeout && !isSettingsBusy) {
        isSettingsBusy = true;
        log("run.error", { ...errorOf(error), step: "setup-reporting" });
      }
      throw error;
    }
  },
};

/** A command's end, as the page's server saw it. */
interface CommandEnd {
  code: number;
  isAborted: boolean;
  isReadOnly: boolean;
  isRefused?: boolean;
}

type MacReportData = z.infer<typeof MacReport>;
type SetupConsentData = z.infer<typeof SetupConsent>;

const macReportEventOf = ([step, command, outcome, seconds]: MacReportData): [
  SetupEvent,
  SetupProperties,
] => {
  if (!command) {
    return ["setup_step", { step }];
  }
  if (outcome === "stalled") {
    return ["setup_stalled", { command, seconds, step }];
  }
  return ["setup_command", { command, outcome, seconds, step }];
};

const reportMacEvent = (
  d: SetupReportingDeps,
  emit: (event: SetupEvent, fields?: SetupProperties) => boolean,
  consent: SetupConsentData | undefined,
  data: MacReportData
): string => {
  if (d.isFinished()) {
    d.write(false);
    return "paired";
  }
  if (!consent) {
    return "inactive";
  }
  const [event, props] = macReportEventOf(data);
  emit(event, props);
  return "on";
};

/**
 * Setup's reporter: a step he reached, a command's end and its silences, and setup's finish. Each sends only while
 * `reporting.setup` is on and setup unfinished; Start draws the switch's ID and says `setup_started`, the finish
 * says `setup_finished` and turns the switch off.
 */
export function createSetupReporter(deps: Partial<SetupReportingDeps> = {}) {
  const d = { ...DEFAULTS, ...deps };
  let paused = false;
  let choice = 0;
  let lastStep: SetupStep | undefined;
  const supervisorSaid = new Set<string>();
  // Privacy: only `setupCaptureOf`'s fixed fields and the switch's random ID, to PostHog EU (`sendToDeveloper`). Turn it off
  // on setup's first screen or in Settings → Privacy → Usage and diagnostics (`reporting.setup`); it stops itself once setup is finished.
  const emit = (
    event: SetupEvent,
    fields: SetupProperties = {},
    at = d.now(),
    expectedId?: string
  ): boolean => {
    try {
      const consent = SetupConsent.safeParse(d.read()).data;
      if (
        paused ||
        !consent ||
        (expectedId !== undefined && expectedId !== consent[0]) ||
        d.isFinished() ||
        at < consent[1]
      )
        return false;
      const payload = setupCaptureOf(consent[0], event, fields);
      if (payload) {
        d.send(payload);
      }
      return payload !== undefined;
    } catch {
      // Optional reporting never breaks setup.
      return false;
    }
  };
  return {
    /** Called only after the setup settings writer accepted an explicit enable at Start. */
    started(expectedId?: string): void {
      emit("setup_started", {}, d.now(), expectedId);
    },
    // Record arrival before Windows queues the helper behind earlier settings commands.
    choosing(on: boolean) {
      const mine = ++choice;
      paused = true;
      return (saved: boolean) => {
        if (mine === choice && on && saved) paused = false;
      };
    },
    /** A command started: report its silences while it runs, and its end. */
    command(args: readonly string[]) {
      const command = setupCommandOf(args);
      const started = d.now();
      const secondsSince = () =>
        Math.max(0, Math.round((d.now() - started) / 1000));
      let stalls = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(
          (): void => {
            stalls += 1;
            emit(
              "setup_stalled",
              {
                command,
                seconds: secondsSince(),
                step: lastStep,
              },
              started
            );
            arm();
          },
          stalls === 0 ? d.firstStallMs : d.everyStallMs
        );
      };
      arm();
      return {
        end({
          code,
          isAborted,
          isReadOnly,
          isRefused = false,
        }: CommandEnd): void {
          clearTimeout(timer);
          const outcome = isAborted
            ? "cancelled"
            : code === 0
              ? "ok"
              : "failed";
          if (outcome === "ok" && isReadOnly) {
            return;
          }
          emit(
            "setup_command",
            {
              command,
              ...(outcome === "failed" && { exit_code: code }),
              ...(isRefused && { error: "job_refused" as const }),
              outcome,
              seconds: secondsSince(),
              step: lastStep,
            },
            started
          );
        },
        /** A line came: the command is not silent. */
        line: arm,
      };
    },
    /** A fresh helper per event. Reading status or reporting a step never enables sharing.
     * Reporting ends once a phone is paired (`finish` emits `setup_finished` and retires the switch; any other event
     * after pairing retires the switch silently). */
    mac(args: readonly string[]): string {
      const stored = d.read();
      if (stored === false) {
        return "off";
      }
      const consent = SetupConsent.safeParse(stored).data;
      const sendFinished = () => {
        d.write(false);
        const payload =
          consent &&
          setupCaptureOf(consent[0], "setup_finished", {
            seconds: Math.max(0, Math.round((d.now() - consent[1]) / 1000)),
          });
        if (payload) {
          d.send(payload);
        }
      };
      if (args.length === 1 && args[0] === "finish") {
        sendFinished();
        return "finished";
      }
      if (args.length === 1 && args[0] === "status") {
        if (d.isFinished() && !consent) {
          d.write(false);
          return "paired";
        }
        return consent ? "on" : "off";
      }
      const parsed = MacReport.safeParse(args);
      if (!parsed.success) {
        return "invalid";
      }
      return reportMacEvent(d, emit, consent, parsed.data);
    },
    /** Setup's state was read: once finished, turn the switch off, and say so with how long it took when it had reported. */
    progress(): void {
      try {
        const stored = d.read();
        if (stored === false || !d.isFinished()) {
          return;
        }
        d.write(false);
        if (paused) return;
        const consent = SetupConsent.safeParse(stored).data;
        const payload =
          consent &&
          setupCaptureOf(consent[0], "setup_finished", {
            seconds: Math.max(0, Math.round((d.now() - consent[1]) / 1000)),
          });
        if (payload) {
          d.send(payload);
        }
      } catch {
        // Optional reporting never breaks setup.
      }
    },
    /** The supervisor reached `stage`, or a step of its failed: each said once per start, so a failing minute is one event. */
    supervisor(
      event: "supervisor_stage" | "supervisor_error",
      stage: SupervisorStage
    ): void {
      const key = `${event}:${stage}`;
      if (supervisorSaid.has(key)) {
        return;
      }
      if (emit(event, { stage })) {
        supervisorSaid.add(key);
      }
    },
    /** The page shows `step`: refused unless it is one of setup's pages. */
    step(step: unknown): boolean {
      const parsed = SetupStep.safeParse(step);
      if (!parsed.success) {
        return false;
      }
      lastStep = parsed.data;
      emit("setup_step", { step: parsed.data });
      return true;
    },
  };
}

export type SetupReporter = ReturnType<typeof createSetupReporter>;
