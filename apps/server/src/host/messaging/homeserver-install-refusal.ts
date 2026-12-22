import { TimedOut } from "../../core/proc";
import type { Refused } from "../../core/refused";
import { notDone } from "../../core/refused";

const NO_SPACE = /No space left on device/u;
const NO_CONNECTION = /error sending request/u;
/** uv itself, or the wheel Life.app carries (`bundleSynapse`), isn't there. */
const INCOMPLETE_LIFE =
  /Executable not found|`--find-links` directory|matrix-synapse==\S+ has no usable wheels/u;

/** Why an install step failed and what helps, from uv's words (0.12.24); a cause uv doesn't name is never guessed. */
export function installRefusalOf(cause: unknown): Refused {
  const said = cause instanceof Error ? cause.message : "";
  if (INCOMPLETE_LIFE.test(said)) {
    return notDone(
      "This copy of Life is missing a part messaging needs, so trying again won't help. Install Life again, then add the network.",
      { canRetry: false, cause }
    );
  }
  if (NO_SPACE.test(said)) {
    return notDone(
      "This Mac has no space left for Life's messaging server. Free up 1 GB, then try again.",
      { cause }
    );
  }
  if (cause instanceof TimedOut) {
    return notDone(
      "Life's messaging server took too long to install. Try again on a faster connection.",
      { cause }
    );
  }
  if (NO_CONNECTION.test(said)) {
    return notDone(
      "Life couldn't download its messaging server. Check that this Mac is online, then try again.",
      { cause }
    );
  }
  return notDone(
    "Life couldn't install its messaging server. Try again. If it fails again, the reason is in Life's log.",
    { cause }
  );
}
