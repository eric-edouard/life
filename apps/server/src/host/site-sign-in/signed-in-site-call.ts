import { z } from "zod";

import { SubmittedRequestId } from "../../memory/refs/ref-kinds";
import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

// The agent tool server's one way to his signed-in browser, which lives in the gateway (`readSignedInSite`): the local
// route `POST /sign-in/use` on the loopback status port, behind the local key. The agent tool server checks the turn,
// the assignment and the card first; the gateway checks the card again on its own.

const ElementRef = z.string().regex(/^e[1-9]\d{0,3}$/);

/** One bounded interactive action on an interactive sign-in card's browser. */
const SiteActSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), ref: ElementRef }).strict(),
  z
    .object({
      kind: z.literal("type"),
      ref: ElementRef,
      text: z.string().max(2000),
    })
    .strict(),
  z
    .object({
      kind: z.literal("select"),
      ref: ElementRef,
      value: z.string().max(500),
    })
    .strict(),
  z
    .object({
      key: z.enum(["Enter", "Escape", "Tab"]),
      kind: z.literal("press"),
    })
    .strict(),
]);

/** A use of card `ref`'s signed-in browser: read it as it is, `open` a page of its site, `save` a file, or `act` on an interactive card (one at most). */
const SiteUse = z
  .object({
    act: SiteActSchema.optional(),
    open: z.url().optional(),
    ref: SubmittedRequestId,
    save: z.url().optional(),
  })
  .strict()
  .refine(
    (u): boolean =>
      [u.act, u.open, u.save].filter((v) => v !== undefined).length <= 1,
    { message: "at most one of open, save, or act" }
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
      `the gateway refused the signed-in site's use (HTTP ${response.status}).`
    );
  }
  if ("error" in answer.data) {
    throw new Error(answer.data.error);
  }
  return answer.data.page;
};

export { callSignedInSite, SiteActSchema, SiteUse };
