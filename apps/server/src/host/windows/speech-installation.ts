import { MIN, realTime } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings, usesLocalSpeech } from "../../core/settings";
import type { SetupRunner } from "../platform/children";
import { REFUSED_HELPER } from "../platform/children";
import { recordInstalling, retryAfter } from "../platform/speech-install";
import {
  isRecognitionInstalled,
  speechPaths,
  speechToRecheck,
} from "../platform/speech-windows";
import type { SetupReporter } from "../setup/setup-reporting";
import { readSupervisedVoice } from "../status/app-answer";

interface Installation {
  id: string;
  model: string;
  since: number;
  line: string;
  state: "running" | "failed" | "cancelled" | "installed";
}

const RECOGNITION = "recognition";
const INSTALL_WITHIN = 90 * MIN;

// One helper in the supervisor's Windows job. Its lifetime and progress survive every setup request. He installs local
// speech himself. The supervisor starts two others: recognition, which follows his choice of cloud transcription, and
// the check of the local model he already has, when an update asks for it again.
export function speechInstallation(
  run: SetupRunner,
  reporter: SetupReporter,
  reconcile?: () => void,
  /** That check failed: only he can go on, from setup's Languages. */
  openLanguages?: () => void,
  local = () => usesLocalSpeech(settings().voice?.transcriber),
  recognition = {
    isInstalled: () => isRecognitionInstalled(),
    isWanted: () => readSupervisedVoice().speechMode === RECOGNITION,
  },
  now = realTime,
  toRecheck = () => speechToRecheck()
) {
  let latest: Installation | undefined;
  let active:
    | {
        controller: AbortController;
        ended: Promise<void>;
        isRecheck: boolean;
        job: Installation;
      }
    | undefined;
  let failures = 0;
  let retryAt = 0;
  const cancel = () => active?.controller.abort();
  const isChosen = (job: Installation) =>
    job.model === RECOGNITION ? recognition.isWanted() : local();

  async function install(
    job: Installation,
    controller: AbortController,
    before: Promise<void> | undefined,
    isRecheck: boolean
  ) {
    if (before) {
      await before;
    }
    const args = ["install-speech", job.model];
    const reported = reporter.command(args);
    let isTooLong = false;
    const timer = setTimeout(() => {
      isTooLong = true;
      controller.abort();
    }, INSTALL_WITHIN);
    let result: Awaited<ReturnType<SetupRunner>> = { code: -1 };
    try {
      if (!controller.signal.aborted) {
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
      }
    } catch {
      // A helper that couldn't start has no user-facing error line.
    } finally {
      clearTimeout(timer);
      if (active?.controller === controller) {
        active = undefined;
      }
      reported.end({
        ...result,
        isReadOnly: false,
        isAborted: controller.signal.aborted,
        isRefused: result.error === REFUSED_HELPER,
      });
    }
    settle(job, result, {
      isCancelled: controller.signal.aborted && !isTooLong,
      isTooLong,
    });
    if (isRecheck && job.state === "failed") {
      openLanguages?.();
    }
  }

  function settle(
    job: Installation,
    result: Awaited<ReturnType<SetupRunner>>,
    ended: { isCancelled: boolean; isTooLong: boolean }
  ) {
    const isRecognition = job.model === RECOGNITION;
    if (ended.isCancelled || !isChosen(job)) {
      job.state = "cancelled";
      job.line = "Speech setup stopped.";
    } else if (result.code === 0) {
      job.state = "installed";
      job.line = isRecognition
        ? "Voice recognition installed."
        : "Local speech installed.";
      failures = 0;
      reconcile?.();
    } else {
      job.state = "failed";
      job.line =
        result.error !== undefined && result.error !== ""
          ? result.error
          : ended.isTooLong
            ? "Speech setup took too long."
            : isRecognition
              ? "Life couldn’t install voice recognition."
              : "Life couldn’t install local speech.";
      if (isRecognition) {
        failures += 1;
        retryAt = now() + retryAfter(failures);
      }
    }
  }

  /** Starts `model`, once the one still stopping has ended. */
  function start(model: string, isRecheck = false) {
    const controller = new AbortController();
    const job: Installation = {
      id: crypto.randomUUID(),
      model,
      since: now(),
      state: "running",
      line:
        model === RECOGNITION
          ? "Preparing voice recognition…"
          : "Preparing local speech…",
    };
    const before = active?.ended;
    latest = job;
    // Before the helper writes its own first line: what reads the record in between would find no install at all.
    recordInstalling(speechPaths().home, job.line);
    const current = {
      controller,
      ended: Promise.resolve(),
      isRecheck,
      job,
    };
    active = current;
    current.ended = install(job, controller, before, isRecheck);
  }

  const forget = () => {
    if (!active && latest?.model === RECOGNITION) {
      latest = undefined;
    }
    failures = 0;
    retryAt = 0;
  };

  return {
    cancel,
    /** He chose cloud transcription: local speech stops, and recognition he had cancelled, or that failed, may start. */
    choseCloud() {
      if (active && active.job.model !== RECOGNITION) {
        cancel();
      }
      forget();
    },
    /** Speech kept as his choice needs it, each time the supervisor looks. Never throws: the rest of Life goes on. */
    keepSpeech() {
      try {
        const isWanted = recognition.isWanted();
        if (active) {
          if (!isChosen(active.job)) {
            cancel();
          }
          return;
        }
        if (!isWanted) {
          forget();
          // Once per run, and never after a job of his own: one that failed or that he stopped waits for him.
          const model = !latest && local() ? toRecheck() : undefined;
          if (model !== undefined) {
            start(model, true);
          }
          return;
        }
        const isHeld =
          latest?.model === RECOGNITION &&
          (latest.state === "cancelled" ||
            (latest.state === "failed" && now() < retryAt));
        if (!(isHeld || recognition.isInstalled())) {
          start(RECOGNITION);
        }
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "voice.speech" });
      }
    },
    status: () => (latest && isChosen(latest) ? latest : undefined),
    command(action: string, value: string): string | undefined {
      if (action === "cancel-speech") {
        if (latest?.id === value) {
          cancel();
        }
        return undefined;
      }
      const isRetry = action === "retry-speech";
      const again = isRetry && latest?.id === value ? latest : undefined;
      if (again?.model === RECOGNITION ? !isChosen(again) : !local()) {
        return "Choose local transcription first.";
      }
      if (
        isRetry &&
        !(again && ["cancelled", "failed"].includes(again.state))
      ) {
        return "Speech setup has changed.";
      }
      const model = again?.model ?? value;
      if (
        active &&
        (active.isRecheck || active.job.model === RECOGNITION) &&
        active.job.model !== model
      ) {
        // He chose another model while Life was at work on its own: it stops, and his choice starts after it.
        cancel();
      } else if (active) {
        return active.job.model === model && !active.controller.signal.aborted
          ? undefined
          : "Cancel the current speech installation first.";
      }
      start(model);
      return undefined;
    },
  };
}
