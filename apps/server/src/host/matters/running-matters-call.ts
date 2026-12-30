import { z } from "zod";

import { RunningMatter } from "../../memory/needs-owner/matter-list";
import { MatterListRow } from "../../wire/matter-list-query";
import type { MatterListQuery } from "../../wire/matter-list-query";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { LatestMessages } from "../messaging/latest-messages";

export { LATEST_CHAT_MAX } from "../messaging/latest-messages";
export type { LatestChat, LatestMessages } from "../messaging/latest-messages";

// The agent service's one way to what it tells the main session ahead of his ask: the running matters
// (`GET /running-matters`), his situation (`GET /owner-situation`), and his latest chat messages
// (`POST /latest-messages`), over the gateway's local routes behind the local key. Read cold the rows hold a thread for
// seconds, with every turn, timer and request in it, so the agent service never reads them, nor memory, itself, and the
// gateway reads them in a worker (and latest messages on its shared warm chat fold).

const RunningMatters = z.object({ matters: z.array(RunningMatter) });

const OwnerSituation = z.object({ built: z.string(), text: z.string() });

const urlOf = (path: string) => `http://127.0.0.1:${LOCAL_PORT}${path}`;
/** A cold read takes seconds; the ask itself waits far less (`main-session-digest.ts`). */
const READ_MS = 30_000;

const call = async (
  what: string,
  url: string,
  init?: { body: unknown; method: "POST" }
): Promise<unknown> => {
  const response = await fetch(url, {
    ...(init
      ? {
          body: JSON.stringify(init.body),
          headers: {
            authorization: `Bearer ${localKey()}`,
            "content-type": "application/json",
          },
          method: init.method,
        }
      : { headers: { authorization: `Bearer ${localKey()}` } }),
    signal: AbortSignal.timeout(READ_MS),
  });
  if (!response.ok) {
    throw new Error(`the gateway refused ${what} (HTTP ${response.status}).`);
  }
  return await response.json();
};

/** The running matters, most pressing first, read by the gateway. */
export const callRunningMatters = async (url = urlOf("/running-matters")) =>
  RunningMatters.parse(await call("the running matters", url));

/** His situation and when it was written, read by the gateway; `text` is empty when there is none. */
export const callOwnerSituation = async (url = urlOf("/owner-situation")) =>
  OwnerSituation.parse(await call("the owner's situation", url));

/** His newest chat messages, read by the gateway on its shared warm chat fold. */
export const callLatestMessages = async (
  known?: Readonly<Record<string, string>>,
  url = urlOf("/latest-messages")
) =>
  LatestMessages.parse(
    await call("the latest messages", url, {
      body: known ? { known } : {},
      method: "POST",
    })
  );

export const callMatterList = async (
  body: MatterListQuery,
  url = urlOf("/running-matters")
) =>
  z
    .array(MatterListRow)
    .parse(await call("the matter list", url, { body, method: "POST" }));
