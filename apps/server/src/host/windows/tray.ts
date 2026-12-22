import { z } from "zod";

import type { ComputerHandoff } from "../../memory/asks/computer-handoff";
import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import type { Diagnostics } from "./diagnostics";

// The Windows tray's menu, as the supervisor works it out and `tray.ps1` draws it: one row per integration that is on, what
// needs him first, the same order and dots as the Mac's menu bar (apps/mac/Sources/LifeApp/MenuBar.swift). Pure.

/** A row's dot: a state named, not a colour written, so the tray's own script paints it. */
export type TrayDot = "ok" | "connecting" | "broken";

/** One row of the tray's menu: the integration or handed-off step's name, its dot, and what it says under it. */
export interface TrayRow {
  dot: TrayDot;
  /** Present when this row is a step handed off from the phone; clicking it opens that step only on click. */
  handoffId?: string;
  /** What it says under its name, when it says anything. */
  line?: string;
  /** The setup page that mends it: clicking the row opens it. */
  step?: "ai" | "langs" | "sources";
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
  rows: TrayRow[];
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

/** The setup page an integration is mended on: WhatsApp links on Sources here. */
const STEP_OF = {
  ai: "ai",
  messaging: "sources",
  sources: "sources",
  voice: "langs",
} as const satisfies Record<Integration["group"], TrayRow["step"]>;

/** Under the name: what keeps it from working, else what it is reading; nothing while it simply works. */
const lineOf = (i: Integration) =>
  i.why ?? (i.state === "connecting" ? i.backfill : undefined);

/** The rows: any steps handed off from the phone first, then one per integration that is on (what needs him first). */
export function trayRowsOf(
  integrations: readonly Integration[],
  handoffs: readonly ComputerHandoff[] = []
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
  const on = integrations.filter((i) => i.state !== "off");
  const integrationRows: TrayRow[] = [];
  for (const i of [
    ...on.filter(needsHim),
    ...on.filter((item) => !needsHim(item)),
  ]) {
    const line = lineOf(i);
    integrationRows.push({
      dot: dotOf(i.state),
      ...(line !== undefined && line !== "" ? { line } : {}),
      ...(needsHim(i) ? { step: STEP_OF[i.group] } : {}),
      text: i.name,
    });
  }
  return [...handoffRows, ...integrationRows];
}

/** The menu the tray draws: its rows, whether its icon carries the flag's dot, and any pending update offer. */
export function trayMenuOf(
  integrations: readonly Integration[],
  handoffs: readonly ComputerHandoff[] = [],
  update?: TrayUpdate
): TrayMenu {
  return {
    broken:
      handoffs.length > 0 || integrations.some((i) => i.state === "broken"),
    rows: trayRowsOf(integrations, handoffs),
    ...(update === undefined ? {} : { update }),
  };
}

/** The menu as the tray reads it, with what "Save diagnostics" would save now: one JSON line on its stdin (`tray.ps1`). */
export const trayMessageOf = (menu: TrayMenu, diagnostics: Diagnostics) =>
  JSON.stringify({ ...menu, diagnostics });

/** The steps a tray click can ask the supervisor for: the menu's own five, and a row's setup page. */
export type TrayClick =
  | "agent-accounts"
  | "pair-an-app"
  | "quit"
  | "set-up-life"
  | "teach-your-voice"
  | `step:${NonNullable<TrayRow["step"]>}`;

const CLICK =
  /^\{"click":"(agent-accounts|pair-an-app|quit|set-up-life|teach-your-voice|step:(?:ai|langs|sources))"\}$/;

/** The step a line from the tray asks for, or none when it is not a click of its own. */
export function clickOf(line: string): TrayClick | undefined {
  return CLICK.exec(line.trim())?.[1] as TrayClick | undefined;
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
