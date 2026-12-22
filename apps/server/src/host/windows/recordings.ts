import type { SetupRunner } from "../platform/children";
import type { RecordingsPick, TrayFailure } from "./tray";

// The tray's "Voice recordings…" and "Export recordings…" (the Mac's `archive`, MenuBar.swift): his folder handed to
// `life voice import|export`, one at a time, off the supervisor's loop.

const REASONS = {
  export: "Life couldn’t export these recordings.",
  import: "Life couldn’t import these recordings.",
} as const satisfies Record<RecordingsPick["action"], string>;
const IDS = { export: "voiceExport", import: "voiceImport" } as const;
const ACTIONS = ["export", "import"] as const;

export function recordingsJobOf(machine: {
  onChange: () => void;
  /** Never his folder: errors may reach Life's developer. */
  onError: (error: unknown) => void;
  run: SetupRunner;
  /** An import needs the archive the voice server holds. */
  whileServerStopped: <T>(task: () => Promise<T>) => Promise<T>;
}) {
  const failed = new Set<RecordingsPick["action"]>();
  let isRunning = false;

  async function start({ action, path }: RecordingsPick): Promise<void> {
    if (isRunning) {
      return;
    }
    isRunning = true;
    failed.delete(action);
    machine.onChange();
    const run = () =>
      machine.run(["voice", action, path], undefined, () => undefined);
    try {
      const { code } = await (action === "import"
        ? machine.whileServerStopped(run)
        : run());
      if (code !== 0) {
        throw new Error(`voice ${action} exited ${code}`);
      }
    } catch (error) {
      failed.add(action);
      machine.onError(error);
    } finally {
      isRunning = false;
      machine.onChange();
    }
  }

  return {
    dismiss(id: string): void {
      for (const action of ACTIONS) {
        if (IDS[action] === id && failed.delete(action)) {
          machine.onChange();
        }
      }
    },
    failures: (): TrayFailure[] =>
      ACTIONS.filter((action) => failed.has(action)).map((action) => ({
        canDismiss: true,
        id: IDS[action],
        reason: REASONS[action],
      })),
    isRunning: () => isRunning,
    start,
  };
}
