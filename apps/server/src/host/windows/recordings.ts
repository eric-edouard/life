import type { SetupRunner } from "../platform/children";
import { RECORDINGS_OCCUPIED } from "../processes/voice-recordings-export";
import type { RecordingsPick, TrayFailure } from "./tray";

// The tray's "Voice recordings…" and "Export recordings…" (the Mac's `archive`, MenuBar.swift): his folder handed to
// `life voice import|export`, one at a time, off the supervisor's loop.

const JOB_FAILURES = {
  export: "Life couldn’t export these recordings.",
  import: "Life couldn’t import these recordings.",
} as const satisfies Record<RecordingsPick["action"], string>;
/** Its place already holds something: what to do about it. */
const OCCUPIED = {
  export: "Choose an empty folder.",
  import: "This computer already has recordings.",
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
  const failed = new Map<RecordingsPick["action"], string>();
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
      if (code === RECORDINGS_OCCUPIED) {
        failed.set(action, OCCUPIED[action]);
      } else if (code !== 0) {
        throw new Error(`voice ${action} exited ${code}`);
      }
    } catch (error) {
      failed.set(action, JOB_FAILURES[action]);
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
      ACTIONS.flatMap((action) => {
        const reason = failed.get(action);
        return reason === undefined
          ? []
          : [{ canDismiss: true, id: IDS[action], reason }];
      }),
    isRunning: () => isRunning,
    start,
  };
}
