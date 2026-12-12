import type { IntegrationState } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";

// The Windows tray's menu, as the supervisor works it out and `tray.ps1` draws it: one row per integration that is on, what
// needs him first, the same order and dots as the Mac's menu bar (apps/mac/Sources/LifeApp/MenuBar.swift). Pure.

/** A row's dot: a state named, not a colour written, so the tray's own script paints it. */
export type TrayDot = "ok" | "connecting" | "broken";

/** One row of the tray's menu: the integration's name, its dot, and what it says under it. */
export interface TrayRow {
  dot: TrayDot;
  /** What it says under its name, when it says anything. */
  line?: string;
  text: string;
}

/** What the tray shows: the rows, and whether its icon carries the flag's dot (any integration broken). */
export interface TrayMenu {
  broken: boolean;
  rows: TrayRow[];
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

/** Under the name: what keeps it from working, else what it is reading; nothing while it simply works. */
const lineOf = (i: Integration) =>
  i.why ?? (i.state === "connecting" ? i.backfill : undefined);

/** The rows: one per integration that is on, what needs him first, then the list's own order. */
export function trayRowsOf(integrations: readonly Integration[]): TrayRow[] {
  const on = integrations.filter((i) => i.state !== "off");
  return [...on.filter(needsHim), ...on.filter((i) => !needsHim(i))].map(
    (i) => {
      const line = lineOf(i);
      return { dot: dotOf(i.state), ...(line ? { line } : {}), text: i.name };
    }
  );
}

/** The menu the tray draws: its rows, and whether its icon carries the flag's dot. */
export function trayMenuOf(integrations: readonly Integration[]): TrayMenu {
  return {
    broken: integrations.some((i) => i.state === "broken"),
    rows: trayRowsOf(integrations),
  };
}

/** The menu as the tray reads it: one JSON line on its stdin (`tray.ps1`). */
export const trayMessageOf = (menu: TrayMenu) => JSON.stringify(menu);

/** The steps a tray click can ask the supervisor for: the only three `tray.ps1` writes. */
export type TrayClick = "pair-an-app" | "quit" | "set-up-life";

const CLICK = /^\{"click":"(pair-an-app|quit|set-up-life)"\}$/;

/** The step a line from the tray asks for, or none when it is not a click of its own. */
export function clickOf(line: string): TrayClick | undefined {
  return CLICK.exec(line.trim())?.[1] as TrayClick | undefined;
}
