import { release } from "node:os";

import { clock } from "../../core/clock";
import { RELEASE } from "../../core/developer-reporting";
import type { Integration } from "../integrations/integrations";
import type { SupervisorStage } from "../setup/setup-reporting";

// What the tray's "Copy diagnostics…" saves: the Mac's fixed summary (`DiagnosticsExport.swift`), never a log line, a
// path, a name or an error's words. The supervisor writes it with every menu (`tell`, `supervise.ts`) and the tray keeps
// the last one, so the tray can save it alone while the supervisor is frozen.

/** One stage the supervisor reached or failed at, by its fixed word. */
interface DiagnosticsEvent {
  at: string;
  operation: SupervisorStage;
  outcome: "failed" | "ok";
  step: "supervisor";
}

export interface Diagnostics {
  events: DiagnosticsEvent[];
  summary: {
    activeFailureIds: string[];
    appVersion: string;
    exportedAt: string;
    integrations: {
      group: string;
      id: string;
      needsSignIn: boolean;
      state: string;
    }[];
    osVersion: string;
    phonePaired: boolean;
    platform: "windows";
    schemaVersion: 1;
    started: boolean;
  };
}

/** How many events the summary holds: the last ones say what it is stuck on. */
const EVENTS_KEPT = 100;
/** An id as it may leave in a summary: a fixed word, never a sentence or an address. */
const TOKEN = /^[\w:.-]{1,64}$/u;

/** The supervisor's own record for the summary: its stages, and what it last read. */
export function diagnosticsRecordOf() {
  const events: DiagnosticsEvent[] = [];
  const failing = new Set<SupervisorStage>();
  let integrations: readonly Integration[] = [];
  return {
    integrations(read: readonly Integration[]): readonly Integration[] {
      integrations = read;
      return read;
    },
    /** A new minute tries everything again: what fails in it is failing now. */
    minute: () => failing.clear(),
    stage(operation: SupervisorStage, outcome: "failed" | "ok"): void {
      if (outcome === "failed") {
        failing.add(operation);
      }
      events.push({
        at: clock().toISOString(),
        operation,
        outcome,
        step: "supervisor",
      });
      events.splice(0, events.length - EVENTS_KEPT);
    },
    summary(now: {
      phonePaired: boolean;
      started: boolean;
    }): Diagnostics {
      return {
        events: [...events],
        summary: {
          activeFailureIds: [...failing],
          appVersion: RELEASE,
          exportedAt: clock().toISOString(),
          integrations: integrations
            .filter((row) => TOKEN.test(row.id))
            .map((row) => ({
              group: row.group,
              id: row.id,
              needsSignIn: row.needsSignIn === true,
              state: row.state,
            })),
          osVersion: release(),
          phonePaired: now.phonePaired,
          platform: "windows",
          schemaVersion: 1,
          started: now.started,
        },
      };
    },
  };
}
