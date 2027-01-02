import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { realTime } from "../../core/clock";
import { MACHINE_DIR } from "../../core/platform";

/** Allowlisted machine-local first-run cursor values on Windows. Zero personal data. */
export const SETUP_CURSOR_VALUES = [
  "computer",
  "ai",
  "computer_screen",
  "sources",
  "messaging",
  "far",
  "backup",
  "pair",
  "done",
] as const;

export type SetupCursor = (typeof SETUP_CURSOR_VALUES)[number];

const ALLOWED = new Set<string>(SETUP_CURSOR_VALUES);

export const isSetupCursor = (value: unknown): value is SetupCursor =>
  typeof value === "string" && ALLOWED.has(value);

export const setupCursorFileOf = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "setup-cursor.json");

/** Reads the durable first-run cursor from `machineDir`; returns null when missing or invalid. */
export function readSetupCursor(machineDir = MACHINE_DIR): SetupCursor | null {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(setupCursorFileOf(machineDir), "utf-8")
    );
    if (typeof raw === "object" && raw !== null && "step" in raw) {
      return isSetupCursor(raw.step) ? raw.step : null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Atomically writes an allowlisted first-run cursor, or clears it when `step` is null. */
export function writeSetupCursor(
  step: SetupCursor | null,
  machineDir = MACHINE_DIR
): void {
  const file = setupCursorFileOf(machineDir);
  if (step === null) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${realTime()}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ step })}\n`, "utf-8");
  renameSync(temp, file);
}
