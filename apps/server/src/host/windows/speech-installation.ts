import { MIN, realTime } from "../../core/clock";
import { settings } from "../../core/settings";
import type { SetupReporter } from "../setup/setup-reporting";
import type { SetupRunner } from "./children";
import { REFUSED_HELPER } from "./children";

interface Installation {
  id: string;
  model: string;
  since: number;
  line: string;
  state: "running" | "failed" | "cancelled" | "installed";
}

// One helper in the supervisor's Windows job. Its lifetime and progress survive every setup request.
export function speechInstallation(
  run: SetupRunner,
  reporter: SetupReporter,
  reconcile?: () => void,
  local = () => settings().voice?.transcriber === "local"
) {
  let latest: Installation | undefined;
  let active: AbortController | undefined;
  const cancel = () => active?.abort();
  async function install(job: Installation, controller: AbortController) {
    const args = ["install-speech", job.model];
    const reported = reporter.command(args);
    const timer = setTimeout(cancel, 90 * MIN);
    let result: Awaited<ReturnType<SetupRunner>> = { code: -1 };
    try {
      result = await run(
        args,
        undefined,
        (line) => {
          reported.line();
          if (line.trim() && !/^(?:open|exit|error): /u.test(line)) {
            job.line = line;
          }
        },
        controller.signal
      );
    } catch {
      // A helper that couldn't start has no user-facing error line.
    } finally {
      clearTimeout(timer);
      active = undefined;
      reported.end({
        ...result,
        isReadOnly: false,
        isAborted: controller.signal.aborted,
        isRefused: result.error === REFUSED_HELPER,
      });
    }
    if (controller.signal.aborted || !local()) {
      job.state = "cancelled";
      job.line = "Speech setup stopped.";
    } else if (result.code === 0) {
      job.state = "installed";
      job.line = "Local speech installed.";
      reconcile?.();
    } else {
      job.state = "failed";
      job.line =
        result.error !== undefined && result.error !== ""
          ? result.error
          : "Life couldn’t install local speech.";
    }
  }
  return {
    cancel,
    status: () => (local() ? latest : undefined),
    command(action: string, value: string): string | undefined {
      if (action === "cancel-speech") {
        if (latest?.id === value) {
          cancel();
        }
        return undefined;
      }
      if (!local()) {
        return "Choose local transcription first.";
      }
      if (
        action === "retry-speech" &&
        (latest?.id !== value ||
          !["cancelled", "failed"].includes(latest.state))
      ) {
        return "Speech setup has changed.";
      }
      const model =
        action === "retry-speech" ? (latest?.model ?? value) : value;
      if (active) {
        return latest?.model === model && !active.signal.aborted
          ? undefined
          : "Cancel the current speech installation first.";
      }
      active = new AbortController();
      latest = {
        id: crypto.randomUUID(),
        model,
        since: realTime(),
        state: "running",
        line: "Preparing local speech…",
      };
      void install(latest, active);
      return undefined;
    },
  };
}
