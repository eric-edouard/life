import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { TimedOut } from "../../core/proc";
import type { Refused } from "../../core/refused";
import { notDone } from "../../core/refused";
import { hostPlatform } from "../platform/host-platform";

const NO_SPACE = /No space left on device/u;
/** Online, but a filtering proxy's certificate was refused: uv calls that a failed request too. */
const REFUSED_CERTIFICATE = /invalid peer certificate/u;
const NO_CONNECTION = /error sending request/u;
const CAUSE_LINE = /^\s*cause: .+$/gmu;
/** uv itself, or the wheel Life carries (`bundleSynapse`, `stageWindowsSynapse`), isn't there; PyPI has no version of Windows' label at all. */
const INCOMPLETE_LIFE =
  /Executable not found|`--find-links` directory|no version of matrix-synapse==|matrix-synapse==\S+ has no usable wheels/u;

/** Why an install step failed and what helps, from uv's words (0.12.24); a cause uv doesn't name is never guessed. */
function installRefusalOf(cause: unknown): Refused {
  const said = cause instanceof Error ? cause.message : "";
  if (INCOMPLETE_LIFE.test(said)) {
    return notDone(
      "This copy of Life is missing a part messaging needs. Install Life again, then try again.",
      { cause }
    );
  }
  if (NO_SPACE.test(said)) {
    return notDone(
      `This ${hostPlatform.computerWord} has no space left for Life's messaging server. Free up 1 GB, then try again.`,
      { cause }
    );
  }
  if (cause instanceof TimedOut) {
    return notDone(
      "Life's messaging server took too long to install. Try again on a faster connection.",
      { cause }
    );
  }
  if (NO_CONNECTION.test(said) && !REFUSED_CERTIFICATE.test(said)) {
    return notDone(
      `Life couldn't download its messaging server. Check that this ${hostPlatform.computerWord} is online, then try again.`,
      { cause }
    );
  }
  return notDone(
    "Life couldn't install its messaging server. Try again. If it fails again, the reason is in Life's log.",
    { cause }
  );
}

/**
 * What he is told of a failed install step, uv's own reasons logged first: `errorOf` keeps an error's first line alone, and
 * uv names what went wrong on the `cause:` lines below it.
 */
export function logInstallRefusal(error: unknown): Refused {
  const said = error instanceof Error ? error.message : "";
  log("run.error", {
    ...errorOf(error),
    causes: [...said.matchAll(CAUSE_LINE)].map(([line]) => line.trim()),
    step: "bridge.homeserver",
  });
  return installRefusalOf(error);
}
