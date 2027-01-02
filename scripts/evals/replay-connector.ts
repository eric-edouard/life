import { isReplayedCopy } from "@life/server/src/core/clock";
// `bun scripts/evals/replay-connector.ts`, run by `scripts/evals/replay.ts` in a replayed copy's environment: the copy's connector
// (`createMcp`, the same tools Life serves) on a loopback port of its own, for outside agents (docs/operations.md, "The
// replay"). It takes only the run's tokens (`LIFE_REPLAY_TOKENS`: `{token: agent}`), each call carrying its agent's
// claim, so `tool()` keeps every write as that agent's intent. Prints its port on its first line.
import { same } from "@life/server/src/core/secret";
import { SCOPE } from "@life/server/src/host/connector/oauth";
import type { Verify } from "@life/server/src/host/http/auth";
import { admittedPort } from "@life/server/src/host/http/auth";
import { createMcp } from "@life/server/src/host/http/mcp";
import { z } from "zod";

/** The run's tokens as a connector check: a known token is its agent's, any other is refused. Pure. */
export const replayTokens =
  (tokens: Record<string, string>): Verify =>
  (token: string) => {
    const agent = Object.entries(tokens).find(([t]) => same(token, t))?.[1];
    return Promise.resolve(
      agent !== undefined && agent !== ""
        ? { clientId: "replay", extra: { agent }, scopes: [SCOPE] }
        : { refusal: "invalid" as const, why: "not this run's token" }
    );
  };

if (import.meta.main) {
  if (!isReplayedCopy()) {
    throw new Error("the replay's connector serves a replayed copy only");
  }
  const tokens = z
    .record(z.string(), z.string())
    .parse(JSON.parse(process.env.LIFE_REPLAY_TOKENS ?? "{}"));
  const app = admittedPort(createMcp("replay"), replayTokens(tokens));
  const server = Bun.serve({
    development: false,
    fetch: app.fetch,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    maxRequestBodySize: 1_000_000,
    port: 0,
  });
  process.stdout.write(`${server.port}\n`);
}
