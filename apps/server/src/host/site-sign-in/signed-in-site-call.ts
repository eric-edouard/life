import { z } from "zod";

import { SubmittedRequestId } from "../../memory/refs/refs";
import {
  AGENT_TOOL_PORT,
  AUTO_SIGN_IN_CHECK_PATH,
  LOCAL_PORT,
} from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import { LINK_NAME } from "./file-elsewhere";

// The agent tool server's one way to his signed-in browser, which lives in the gateway (`readSignedInSite`, `readKeptSite`): the local
// route `POST /sign-in/use` on the loopback status port, behind the local key. The agent tool server checks the turn,
// the assignment and the card first; the gateway checks the card again on its own.

/** What to save: a file's address on the site, or the name of a link elsewhere its page listed. */
const Save = z.union([z.url(), z.string().regex(LINK_NAME)]);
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

/** How many of `parts` are given. */
const givenOf = (...parts: unknown[]): number =>
  parts.filter((v) => v !== undefined).length;

/**
 * A use of a signed-in site: card `ref`'s (read it as it is, `open` a page of its site, `save` a file, or `act` on an
 * interactive card: one at most), or a kept sign-in's, with no card, for the worker's `assignment` (`open` or `save`).
 */
const SiteUse = z.union([
  z.strictObject({ assignment: z.string().min(1), checkKept: z.url() }),
  z
    .object({
      act: SiteActSchema.optional(),
      open: z.url().optional(),
      ref: SubmittedRequestId,
      save: Save.optional(),
    })
    .strict()
    .refine((u): boolean => givenOf(u.act, u.open, u.save) <= 1, {
      message: "at most one of open, save, or act",
    }),
  z
    .object({
      account: z.string().min(1).optional(),
      assignment: z.string().min(1),
      open: z.url().optional(),
      save: Save.optional(),
    })
    .strict()
    .refine((u): boolean => givenOf(u.open, u.save) === 1, {
      message: "open or save, one of them",
    }),
]);
type SiteUse = z.infer<typeof SiteUse>;

const SiteUseAnswer = z.union([
  z.object({ error: z.string() }),
  z.object({ page: z.record(z.string(), z.unknown()) }),
]);

const USE_URL = `http://127.0.0.1:${LOCAL_PORT}/sign-in/use`;
const AUTO_URL = `http://127.0.0.1:${LOCAL_PORT}/sign-in/auto`;
const AUTO_CHECK_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${AUTO_SIGN_IN_CHECK_PATH}`;
/** A save reads 10 MiB back in chunks: allow it its time. */
const USE_MS = 120_000;
const AUTO_CHECK_MS = 5000;

/** Request from the agent tool server to attempt one automatic 1Password sign-in for a new read-only `signin` card. */
const AutoSignInCall = z
  .object({
    assignmentId: z.string().min(1),
    cardVersion: z.string().regex(/^[0-9a-f]{16}$/),
    ref: SubmittedRequestId,
    turnId: z.number().int().positive(),
  })
  .strict();
type AutoSignInCall = z.infer<typeof AutoSignInCall>;

const AutoSignInCheckAnswer = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), why: z.string().min(1) }),
]);

const readJsonOrUndefined = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
};

/**
 * Re-verifies live turn provenance with `agent-service` over loopback before automatic sign-in types a password.
 * Fails closed: any unreachable/invalid reply returns a refusal reason.
 */
const checkAutoSignInTurn = async (
  input: Pick<AutoSignInCall, "assignmentId" | "turnId">
): Promise<string | undefined> => {
  try {
    const response = await fetch(AUTO_CHECK_URL, {
      body: JSON.stringify(input),
      headers: new Headers([
        ["authorization", `Bearer ${localKey()}`],
        ["content-type", "application/json"],
      ]),
      method: "POST",
      signal: AbortSignal.timeout(AUTO_CHECK_MS),
    });
    if (!response.ok) {
      return `live turn check refused (HTTP ${response.status}).`;
    }
    const parsed = AutoSignInCheckAnswer.safeParse(
      await readJsonOrUndefined(response)
    );
    if (!parsed.success) {
      return "live turn check returned an unreadable answer.";
    }
    return parsed.data.ok ? undefined : parsed.data.why;
  } catch {
    return "could not verify live turn with agent-service.";
  }
};

const AutoSignInAnswer = z.object({
  attempted: z.boolean(),
  outcome: z.string(),
  why: z.string(),
});

/** Asks the gateway to attempt one automatic 1Password sign-in for `call`; returns skipped if the gateway is unreachable. */
const callAutoSignIn = async (
  call: AutoSignInCall
): Promise<z.infer<typeof AutoSignInAnswer>> => {
  const response = await fetch(AUTO_URL, {
    body: JSON.stringify(call),
    headers: new Headers([
      ["authorization", `Bearer ${localKey()}`],
      ["content-type", "application/json"],
    ]),
    method: "POST",
    signal: AbortSignal.timeout(USE_MS),
  });
  const parsed = AutoSignInAnswer.safeParse(
    await readJsonOrUndefined(response)
  );
  if (!parsed.success) {
    return {
      attempted: false,
      outcome: "skipped",
      why: `the gateway refused automatic sign-in (HTTP ${response.status}).`,
    };
  }
  return parsed.data;
};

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
  const answer = SiteUseAnswer.safeParse(await readJsonOrUndefined(response));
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

export {
  AutoSignInCall,
  callAutoSignIn,
  callSignedInSite,
  checkAutoSignInTurn,
  Save,
  SiteActSchema,
  SiteUse,
};
