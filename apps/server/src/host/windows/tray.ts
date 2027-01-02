import { win32 } from "node:path";

import { z } from "zod";

import type { ComputerHandoff } from "../../memory/asks/computer-handoff";
import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import { isPendantPaired as isPendantPairedIn } from "../integrations/integrations";
import type { EmbedderModelStatus } from "../processes/embedder-model";
import type { Diagnostics } from "./diagnostics";

// The Windows tray's menu, as the supervisor works it out and `tray.ps1` draws it: one row per integration that is on, what
// needs him first, the same order and dots as the Mac's menu bar (apps/mac/Sources/LifeApp/MenuBar.swift). Pure.

/** A row's dot: a state named, not a colour written, so the tray's own script paints it. */
export type TrayDot = "ok" | "connecting" | "broken";

/** One of Life's own failures, as the Mac's `Supervisor.Failure`. */
export interface TrayFailure {
  canDismiss?: boolean;
  canRetry?: boolean;
  id: string;
  reason: string;
}

/** One row of the tray's menu: the integration or handed-off step's name, its dot, and what it says under it. */
export interface TrayRow {
  dot: TrayDot;
  /** Present when Google needs him and Life's window has no row for it: clicking it opens setup's sources page. */
  connectsGoogle?: true;
  /** Present when this row is a failure of Life's own: what "Try again" and "Dismiss" under it name. */
  failure?: Omit<TrayFailure, "reason">;
  /** Present when this row is a step handed off from the phone; clicking it opens that step only on click. */
  handoffId?: string;
  /** What it says under its name, when it says anything. */
  line?: string;
  /** Present when Life's window holds its fix: clicking the row opens it. */
  opensLife?: true;
  /** Present when this messaging row needs sign-in: clicking it opens Messaging sign-in directly. */
  signIn?: true;
  text: string;
}

/** An available Windows update, as the supervisor tells `tray.ps1` to show in the menu and native prompt. */
export interface TrayUpdate {
  deferred?: boolean;
  error?: string;
  notes?: string;
  /** Monotonic prompt counter: a higher value tells `tray.ps1` to show or raise the nonblocking prompt. */
  prompt: number;
  state: "available" | "downloading" | "error" | "waiting_idle";
  version: string;
}

/** What the tray shows: the rows, whether its icon carries the flag's dot, and any pending Windows update. */
export interface TrayMenu {
  broken: boolean;
  /** This PC is parked for Move Life: the tray shows "Life is ready to move…". */
  moveParked?: boolean;
  /** Recordings are being imported or exported: neither can start again until it ends. */
  recordingsRunning?: boolean;
  rows: TrayRow[];
  /** Whether Export recordings… should be offered (recordings exist). */
  showExportRecordings: boolean;
  /** Whether Teach Life your voice… should be offered (pendant paired). */
  showTeachVoice: boolean;
  /** Life is set up: the tray offers "Move to another computer…". */
  started?: boolean;
  update?: TrayUpdate;
}

/** The dots that are not the quiet one, as the Mac's menu colours them: connecting the AI's, broken and waiting on him the flag's. */
const DOTS: Partial<Record<IntegrationState, TrayDot>> = {
  broken: "broken",
  connecting: "connecting",
  waiting_on_user: "broken",
};

/** A row's dot: one of those, else the quiet one. */
const dotOf = (state: IntegrationState): TrayDot => DOTS[state] ?? "ok";

/** Whether it needs something of his before it works. */
const needsHim = (i: Integration) =>
  i.state === "broken" || i.state === "waiting_on_user";

/** The rows Life's window has no fix for: the pendant and Apple Health are the phone's, the others it doesn't show. */
const NOT_FIXED_IN_WINDOW = new Set([
  "payments",
  "pendant",
  "source:apple-health",
  "source:git",
]);

/** Whether Life's window holds the fix of a row that needs him. Google's is on its Gmail, so only while Gmail is on. */
const isFixedInWindow = (i: Integration, on: readonly Integration[]) =>
  i.id === "google"
    ? on.some((x) => x.id === "source:gmail")
    : !NOT_FIXED_IN_WINDOW.has(i.id);

/** Whether a messaging row needs sign-in itself (as the Mac's `Integration.menuShowsSignIn`, without macOS disk access). */
const needsMessagingSignIn = (i: Integration) =>
  needsHim(i) &&
  i.group === "messaging" &&
  i.needsSignIn === true &&
  i.storeAbsent !== true;

/** Whether setup's sources page is where Google is fixed: Life's window shows it only on its Gmail. A check that couldn't be read proves nothing of him. */
const needsGoogleSetup = (i: Integration, on: readonly Integration[]) =>
  i.id === "google" &&
  i.state === "waiting_on_user" &&
  !isFixedInWindow(i, on) &&
  !i.requirements.some((r) => !r.done && r.isUnread === true);

/** Under the name: what keeps it from working, else what it is reading; nothing while it simply works. */
const lineOf = (i: Integration) =>
  i.why ?? (i.state === "connecting" ? i.backfill : undefined);

/** A tray row showing semantic search model download progress while downloading; undefined otherwise. */
export function embedderTrayRowOf(
  status?: EmbedderModelStatus
): TrayRow | undefined {
  if (status?.state !== "downloading") {
    return undefined;
  }
  const total = Math.max(1, status.totalBytes);
  const downloaded = Math.max(0, Math.min(total, status.downloadedBytes));
  const percent = Math.round((downloaded / total) * 100);
  const downloadedMb = Math.round(downloaded / 1_048_576);
  const totalMb = Math.max(1, Math.round(total / 1_048_576));
  return {
    dot: "connecting",
    line: `${downloadedMb} of ${totalMb} MB · keyword search works now`,
    text: `Downloading semantic search (${percent}%)`,
  };
}

/** Whether the pendant integration has a paired pendant (`device`/`pendant` requirement done, or legacy fixture without it). */
const isPendantPaired = (i: Integration) => isPendantPairedIn(i, true);

/** Whether this integration is the voice-server health row (distinct from the pendant source row). */
const isVoiceService = (i: Integration) =>
  i.group === "voice" && i.id !== "pendant";

/** The rows: any steps handed off from the phone first, then one per integration that is on (what needs him first), then any active embedder download. */
export function trayRowsOf(
  integrations: readonly Integration[],
  handoffs: readonly ComputerHandoff[] = [],
  embedder?: EmbedderModelStatus
): TrayRow[] {
  const handoffRows: TrayRow[] = [];
  for (const h of handoffs) {
    handoffRows.push({
      dot: "broken",
      handoffId: h.id,
      ...(h.detail !== undefined && h.detail !== "" ? { line: h.detail } : {}),
      text: h.title,
    });
  }
  const on = integrations.filter((i) => {
    if (i.state === "off") {
      return false;
    }
    if (i.id === "pendant" && !isPendantPaired(i)) {
      return false;
    }
    if (isVoiceService(i) && i.state !== "broken") {
      return false;
    }
    return true;
  });
  const integrationRows: TrayRow[] = [];
  for (const i of [
    ...on.filter(needsHim),
    ...on.filter((item) => !needsHim(item)),
  ]) {
    const line = lineOf(i);
    const signIn = needsMessagingSignIn(i);
    integrationRows.push({
      dot: dotOf(i.state),
      ...(line !== undefined && line !== "" ? { line } : {}),
      ...(signIn
        ? { signIn: true }
        : needsHim(i) && isFixedInWindow(i, on)
          ? { opensLife: true }
          : needsGoogleSetup(i, on)
            ? { connectsGoogle: true }
            : {}),
      text: isVoiceService(i) ? "Voice service stopped" : i.name,
    });
  }
  const embedderRow = embedderTrayRowOf(embedder);
  return [
    ...handoffRows,
    ...integrationRows,
    ...(embedderRow === undefined ? [] : [embedderRow]),
  ];
}

/** The menu the tray draws: its rows, whether its icon carries the flag's dot, and any pending update offer. */
export function trayMenuOf(
  integrations: readonly Integration[],
  handoffs: readonly ComputerHandoff[] = [],
  update?: TrayUpdate,
  embedder?: EmbedderModelStatus,
  options?: { showExportRecordings?: boolean }
): TrayMenu {
  const pendant = integrations.find((i) => i.id === "pendant");
  const isPaired = pendant !== undefined && isPendantPaired(pendant);
  return {
    broken:
      handoffs.length > 0 || integrations.some((i) => i.state === "broken"),
    rows: trayRowsOf(integrations, handoffs, embedder),
    showExportRecordings: options?.showExportRecordings === true,
    showTeachVoice: isPaired,
    ...(update === undefined ? {} : { update }),
  };
}

/** Where a failure sits among the others, as the Mac lists them; a helper's (any other id) between. */
const FAILURE_ORDER = new Map([
  ["app", 0],
  ["integrations", 1],
  ["voiceExport", 3],
  ["voiceImport", 4],
  ["nightly", 5],
]);
const HELPER_ORDER = 2;
const orderOf = (failure: TrayFailure) =>
  FAILURE_ORDER.get(failure.id) ?? HELPER_ORDER;

/** `menu` with Life's own failures after the handed-off steps, before the integrations, as the Mac's. */
export function withFailures(
  menu: TrayMenu,
  failures: readonly TrayFailure[]
): TrayMenu {
  if (failures.length === 0) {
    return menu;
  }
  const isHandoff = (row: TrayRow) => row.handoffId !== undefined;
  return {
    ...menu,
    broken: true,
    rows: [
      ...menu.rows.filter(isHandoff),
      ...failures
        .toSorted((a, b) => orderOf(a) - orderOf(b))
        .map(({ reason, ...failure }): TrayRow => ({
          dot: "broken",
          failure,
          text: reason,
        })),
      ...menu.rows.filter((row) => !isHandoff(row)),
    ],
  };
}

/** The menu as the tray reads it, with what "Save diagnostics" would save now: one JSON line on its stdin (`tray.ps1`). */
export const trayMessageOf = (menu: TrayMenu, diagnostics: Diagnostics) =>
  JSON.stringify({ ...menu, diagnostics });

const TrayClickSchema = z.enum([
  "agent-accounts",
  "connect-google",
  "messaging-sign-in",
  "move-life",
  "open-life",
  "pair-an-app",
  "quit",
  "set-up-life",
  "teach-your-voice",
]);

/** The steps a tray click can ask the supervisor for: the menu's own clicks. */
export type TrayClick = z.infer<typeof TrayClickSchema>;

const ClickLine = z.object({ click: TrayClickSchema }).strict();

/** The step a line from the tray asks for, or none when it is not a click of its own. */
export function clickOf(line: string): TrayClick | undefined {
  try {
    const parsed = ClickLine.safeParse(JSON.parse(line.trim()));
    return parsed.success ? parsed.data.click : undefined;
  } catch {
    return undefined;
  }
}

/** A click under one of Life's own failures. */
export interface TrayFailureClick {
  action: "dismiss" | "retry";
  id: string;
}

const FAILURE_CLICK =
  /^\{"click":"failure-(?<action>dismiss|retry):(?<id>[\w -]{1,64})"\}$/u;

/** The failure a line from the tray retries or dismisses, or none. */
export function failureClickOf(line: string): TrayFailureClick | undefined {
  const found = FAILURE_CLICK.exec(line.trim())?.groups;
  return found?.id === undefined
    ? undefined
    : {
        action: found.action === "retry" ? "retry" : "dismiss",
        id: found.id,
      };
}

const RecordingsLine = z
  .object({
    recordings: z
      .object({
        action: z.enum(["export", "import"]),
        path: z
          .string()
          .max(32_767)
          .refine((path) => win32.isAbsolute(path)),
      })
      .strict(),
  })
  .strict();

/** The folder he picked for "Voice recordings…" or "Export recordings…". */
export type RecordingsPick = z.infer<typeof RecordingsLine>["recordings"];

/** The folder a line from the tray names, or none. */
export function recordingsPickOf(line: string): RecordingsPick | undefined {
  try {
    return RecordingsLine.safeParse(JSON.parse(line.trim())).data?.recordings;
  } catch {
    return undefined;
  }
}

const HandoffClickLine = z
  .object({ click: z.string().startsWith("handoff:") })
  .strict();

const HandoffDismissLine = z
  .object({ click: z.string().startsWith("handoff-dismiss:") })
  .strict();

const HandoffAckLine = z.object({ ack: z.array(z.string().min(1)) }).strict();

/** A decision sent by `tray.ps1`'s update prompt for one offered version. */
export interface TrayUpdateAction {
  prompt: number;
  deferred: boolean;
  action: "accept" | "later";
  version: string;
}

const UpdateActionLine = z
  .object({
    update: z
      .object({
        action: z.enum(["accept", "later"]),
        prompt: z.number().int().positive(),
        deferred: z.boolean(),
        version: z
          .string()
          .max(32)
          .regex(/^\d+(?:\.\d+){1,3}$/),
      })
      .strict(),
  })
  .strict();

/** A tray click on a handed-off step (`{"click":"handoff:<id>"}`), or undefined for any other line. */
export function handoffClickOf(line: string): string | undefined {
  try {
    const parsed = HandoffClickLine.safeParse(JSON.parse(line.trim()));
    if (!parsed.success) {
      return undefined;
    }
    const id = parsed.data.click.slice("handoff:".length);
    return id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

/** A tray Dismiss click for a handed-off step (`{"click":"handoff-dismiss:<id>"}`), or undefined. */
export function handoffDismissOf(line: string): string | undefined {
  try {
    const parsed = HandoffDismissLine.safeParse(JSON.parse(line.trim()));
    if (!parsed.success) {
      return undefined;
    }
    const id = parsed.data.click.slice("handoff-dismiss:".length);
    return id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

/** A tray acknowledgement line (`{"ack":[...]}`) emitted after drawing handed-off rows, or undefined. */
export function handoffAckOf(line: string): string[] | undefined {
  try {
    const parsed = HandoffAckLine.safeParse(JSON.parse(line.trim()));
    return parsed.success && parsed.data.ack.length > 0
      ? parsed.data.ack
      : undefined;
  } catch {
    return undefined;
  }
}

/** A tray update prompt action (`{"update":{"action":"accept"|"later","version":"..."}}`), or undefined. */
export function updateActionOf(line: string): TrayUpdateAction | undefined {
  try {
    const parsed = UpdateActionLine.safeParse(JSON.parse(line.trim()));
    return parsed.success ? parsed.data.update : undefined;
  } catch {
    return undefined;
  }
}
