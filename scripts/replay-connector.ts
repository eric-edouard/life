// `bun scripts/replay-connector.ts`, run by `scripts/replay.ts` in a replayed copy's environment: the copy's connector
// (`createMcp`, the same tools Life serves) on a loopback port of its own, for outside agents (docs/operations.md, "The
// replay"). It takes only the run's tokens (`LIFE_REPLAY_TOKENS`: `{token: agent}`), each call carrying its agent's
// claim, so `tool()` keeps every write as that agent's intent. It first brings the morning's copy to today's shape
// (`replay-upgrade.ts`). Prints its port on its first line.

import { timingSafeEqual } from "node:crypto";
import { isReplayedCopy } from "@life/server/src/core/clock";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { SCOPE, type Verify } from "@life/server/src/host/http/auth";
import { createMcp } from "@life/server/src/host/http/mcp";
import { upgradeCopy } from "./replay-upgrade";

/** The run's tokens as a connector check: a known token is its agent's, any other is refused. Pure. */
export const replayTokens =
  (tokens: Record<string, string>): Verify =>
  (token: string) => {
    const given = Buffer.from(token);
    const agent = Object.entries(tokens).find(
      ([t]) =>
        t.length === token.length && timingSafeEqual(Buffer.from(t), given)
    )?.[1];
    return Promise.resolve(
      agent
        ? { clientId: "replay", extra: { agent }, scopes: [SCOPE] }
        : { refusal: "invalid" as const, why: "not this run's token" }
    );
  };

if (import.meta.main) {
  if (!isReplayedCopy()) {
    throw new Error("the replay's connector serves a replayed copy only");
  }
  // Each morning's commit is unpacked just before this starts: brought to today's shape first.
  await upgradeCopy(OWNER_DATA_DIR);
  const tokens = JSON.parse(process.env.LIFE_REPLAY_TOKENS ?? "{}") as Record<
    string,
    string
  >;
  const app = createMcp(replayTokens(tokens), "replay");
  const server = Bun.serve({
    development: false,
    fetch: app.fetch,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    maxRequestBodySize: 1_000_000,
    port: 0,
  });
  console.log(server.port);
}
