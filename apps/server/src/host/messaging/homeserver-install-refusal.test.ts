import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";

import { runInstallStep } from "./bridges";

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
      false,
    ],
    [
      "a missing wheel folder",
      says("error: Failed to read `--find-links` directory: /gone"),
      "Install Life again",
      false,
    ],
    ["a missing uv", ["life-has-no-such-uv"], "Install Life again", false],
    [
      "a full disk",
      says("cause: No space left on device (os error 28)"),
      "Free up 1 GB",
      undefined,
    ],
    [
      "no connection",
      says(
        "error: Failed to fetch: https://pypi.org/simple/\n  cause: error sending request for url"
      ),
      "Check that this Mac is online",
      undefined,
    ],
    ["its time limit", ["sleep", "30"], "took too long", undefined],
    [
      "a cause it can't tell",
      says("error: something else"),
      "the reason is in Life's log",
      undefined,
    ],
  ])("says what is true after %s", async (_, cmd, words, canRetry) => {
    const step = { cmd, env: Bun.env, timeout: 2000 };
    const refused = await runInstallStep(step, tmpdir()).catch(
      (error: unknown) => error
    );
    expect(refused).toMatchObject({ canRetry, kind: "not_done" });
    expect(String(refused)).toContain(words);
  });

  it("passes his cancel through", async () => {
    const step = { cmd: ["false"], env: Bun.env, timeout: 10_000 };
    await expect(
      runInstallStep(step, tmpdir(), AbortSignal.abort())
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
