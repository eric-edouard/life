import { z } from "zod";

import { SubmittedRequestId } from "../../memory/refs/ref-kinds";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

// The agent tool server's one way to his signed-in browser, which lives in the gateway (`readSignedInSite`): the local
// route `POST /sign-in/use` on the loopback status port, behind the local key. The agent tool server checks the turn,
// the assignment and the card first; the gateway checks the card again on its own.

/** A use of card `ref`'s signed-in browser: read it as it is, `open` a page of its site, or `save` a file of it (one at most). */
const SiteUse = z
  .object({
    open: z.string().url().optional(),
    ref: SubmittedRequestId,
    save: z.string().url().optional(),
  })
  .strict()
  .refine(
    (u: { open?: string | undefined; save?: string | undefined }): boolean =>
      u.open === undefined || u.save === undefined,
    { message: "open or save, not both" }
  );
type SiteUse = z.infer<typeof SiteUse>;

const SiteUseAnswer = z.union([
  z.object({ error: z.string() }),
  z.object({ page: z.record(z.string(), z.unknown()) }),
]);

const USE_URL = `http://127.0.0.1:${LOCAL_PORT}/sign-in/use`;
/** A save reads 10 MiB back in chunks: allow it its time. */
const USE_MS = 120_000;

/** Asks the gateway for `use` of a signed-in browser; its refusal comes back as the error's words. */
const callSignedInSite = async (
  use: SiteUse
): Promise<Record<string, unknown>> => {
  const response = await fetch(USE_URL, {
    body: JSON.stringify(use),
    headers: new Headers([
      ["authorization", `Bearer ${localKey()}`],
      ["content-type", "application/json"],
    ]),
    method: "POST",
    signal: AbortSignal.timeout(USE_MS),
  });
  // A refusal before the route (the local key, the port) answers in plain words, not JSON.
  const answer = SiteUseAnswer.safeParse(
    await response.json().catch((): undefined => undefined)
  );
  if (!answer.success) {
    throw new Error(
      `the gateway refused the signed-in site's read (HTTP ${response.status}).`
    );
  }
  if ("error" in answer.data) {
    throw new Error(answer.data.error);
  }
  return answer.data.page;
};

export { callSignedInSite, SiteUse };
