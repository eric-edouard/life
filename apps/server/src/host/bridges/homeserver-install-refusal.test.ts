import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { linesOf } from "../../core/file-lines";
import { LOG_DIR, logFileOf } from "../../core/log";
import { runInstallStep } from "./bridges";

const REFUSED_CERTIFICATE = `error: Failed to fetch: https://pypi.org/simple/
  cause: error sending request for url (https://pypi.org/simple/)
  cause: client error (Connect)
  cause: invalid peer certificate: UnknownIssuer`;

describe("a homeserver install that failed", () => {
  // uv 0.12.24's own words for each failure, and what he can do about it.
  const says = (words: string) => ["sh", "-c", 'echo "$0" >&2; exit 2', words];
  it.each([
    [
      "a missing wheel",
      says(
        "cause: Because matrix-synapse==1.164.1 has no usable wheels and you require matrix-synapse==1.164.1"
      ),
      "Install Life again",
    ],
    [
      "a missing wheel on Windows",
      says(
        "cause: Because there is no version of matrix-synapse==1.164.1+life.1 and you require matrix-synapse==1.164.1+life.1"
      ),
      "Install Life again",
    ],
    [
      "a missing wheel folder",
      says("error: Failed to read `--find-links` directory: /gone"),
      "Install Life again",
    ],
    ["a missing uv", ["life-has-no-such-uv"], "Install Life again"],
    [
      "a full disk",
      says("cause: No space left on device (os error 28)"),
      "Free up 1 GB",
    ],
    [
      "no connection",
      says(
        "error: Failed to fetch: https://pypi.org/simple/\n  cause: error sending request for url"
      ),
      "Check that this Mac is online",
    ],
    ["its time limit", ["sleep", "30"], "took too long"],
    [
      "a proxy's certificate refused",
      says(REFUSED_CERTIFICATE),
      "the reason is in Life's log",
    ],
    [
      "a cause it can't tell",
      says("error: something else"),
      "the reason is in Life's log",
    ],
  ])("says what is true after %s", async (_, cmd, words) => {
    const step = { cmd, env: Bun.env, timeout: 2000 };
    const refused = await runInstallStep(step, tmpdir()).catch(
      (error: unknown) => error
    );
    expect(refused).toMatchObject({ kind: "not_done" });
    expect(String(refused)).toContain(words);
    // The window's one button there is "Try again", whatever failed.
    expect(String(refused)).toMatch(/try again/iu);
  });

  it("logs uv's own reasons, which come after its first line", async () => {
    const step = {
      cmd: says(REFUSED_CERTIFICATE),
      env: Bun.env,
      timeout: 10_000,
    };
    await runInstallStep(step, tmpdir()).catch(() => undefined);
    const lines = linesOf(join(LOG_DIR, logFileOf(clock().toISOString())));
    expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({
      causes: [
        "cause: error sending request for url (https://pypi.org/simple/)",
        "cause: client error (Connect)",
        "cause: invalid peer certificate: UnknownIssuer",
      ],
      kind: "run.error",
      step: "bridge.homeserver",
    });
  });

  it("passes his cancel through", async () => {
    const step = { cmd: ["false"], env: Bun.env, timeout: 10_000 };
    await expect(
      runInstallStep(step, tmpdir(), AbortSignal.abort())
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
