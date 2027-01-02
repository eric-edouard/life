import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import {
  listRetainedSessions,
  revokeRetainedSession,
} from "../site-sign-in/kept-sign-ins";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner, scrubOpText } from "../site-sign-in/one-password-op";
import {
  approveSignInByHisWord,
  enterCodeByHisWord,
  enterOnePasswordCodeByHisWord,
  listSignInMatchesByHisWord,
  signInByHisWord,
  signInWithOnePasswordByHisWord,
} from "../site-sign-in/sign-in-by-his-word";
import type { Admitted } from "./auth";
import { appKindOfAuth, requireOwnerRoute } from "./auth";

// His card's sign-in routes (his rulings D1 of 17 Dec 2026 and Vault 3a of 18 Dec 2026): `POST /sign-in`,
// `POST /sign-in/code`, `POST /sign-in/matches`, and `POST /sign-in/1password`, his phone or Mac app only. Passwords and codes go to `signInByHisWord` and nowhere else: never logged, never echoed,
// never part of an error. CAPTCHAs use the unified `POST /browser-turn` route (`browser-turn-routes.ts`).

const BODY_BYTES = 8192;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const TOO_LARGE = 413;
const MAX_FIELD = 512;

const SignInBody = z
  .object({
    account: z.string().min(1).max(MAX_FIELD).optional(),
    cardVersion: z.string().min(1).max(MAX_FIELD),
    password: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
    staySignedIn: z.boolean().optional(),
  })
  .strict();
const CodeBody = z
  .object({
    code: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
  })
  .strict();
const OnePasswordCodeBody = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    challengeOrigin: z.string().min(1).max(MAX_FIELD),
    itemId: z.string().min(1).max(MAX_FIELD),
    itemVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
    vaultId: z.string().min(1).max(MAX_FIELD),
  })
  .strict();
const ApproveBody = z
  .object({
    approvalKind: z.enum(["redirect", "uncertainAccount"]),
    cardVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
    targetOrigin: z.string().min(1).max(MAX_FIELD),
  })
  .strict();
const MatchesBody = z
  .object({
    ref: z.string().min(1).max(MAX_FIELD),
    refresh: z.boolean().optional(),
  })
  .strict();
const OnePasswordSignInBody = z
  .object({
    cardVersion: z.string().min(1).max(MAX_FIELD),
    itemId: z.string().min(1).max(MAX_FIELD),
    itemVersion: z.string().min(1).max(MAX_FIELD),
    ref: z.string().min(1).max(MAX_FIELD),
    staySignedIn: z.boolean().optional(),
    vaultId: z.string().min(1).max(MAX_FIELD),
  })
  .strict();
const RevokeSessionBody = z
  .object({
    id: z.string().regex(/^prof_[0-9a-f]{24}$/u),
  })
  .strict();

/** Whether the call is his phone's app: the `phone` claim, no agent, no satellite, and no conflicting kind. */
const isHisPhone = (c: Context<Admitted>): boolean =>
  appKindOfAuth(c.get("auth")) === "phone";

const isOwnersApp = (c: Context<Admitted>): boolean =>
  appKindOfAuth(c.get("auth")) !== "other";

/** The body as JSON, or undefined when it is not. */
const signInJsonOf = async (c: Context<Admitted>): Promise<unknown> => {
  const raw = await c.req.text();
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

/** A refusal's words, Life's own: never the body's secret, scrubbed again should one ever reach them. */
const signInRefusalOf = (
  error: unknown,
  ...secrets: readonly string[]
): Response =>
  text(
    scrubOpText(error instanceof Error ? error.message : "not done", secrets),
    CONFLICT
  );

/** Shared 8 KiB body limit for owner-app sign-in and vault routes. */
const signInBodyLimit = () =>
  bodyLimit({
    maxSize: BODY_BYTES,
    onError: (): Response => text("too large", TOO_LARGE),
  });

/** `POST /sign-in`, `/sign-in/code`, `/sign-in/matches` and `/sign-in/1password`, his phone or Mac app only. */
const signInRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const owner = requireOwnerRoute("phoneOrMac");
  const limit = signInBodyLimit();
  return new Hono<Admitted>()
    .post("/sign-in", owner, limit, async (c: Context<Admitted>) => {
      const body = SignInBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a sign-in", BAD_REQUEST);
      }
      try {
        return Response.json(await signInByHisWord(body.data), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error, body.data.password);
      }
    })
    .post("/sign-in/code", owner, limit, async (c: Context<Admitted>) => {
      const body = CodeBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a code", BAD_REQUEST);
      }
      try {
        return Response.json(await enterCodeByHisWord(body.data), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error, body.data.code);
      }
    })
    .post(
      "/sign-in/code/1password",
      owner,
      limit,
      async (c: Context<Admitted>) => {
        const body = OnePasswordCodeBody.safeParse(await signInJsonOf(c));
        if (!body.success) {
          return text("not a 1Password code request", BAD_REQUEST);
        }
        try {
          return Response.json(
            await enterOnePasswordCodeByHisWord(body.data, op),
            { headers: HEADERS }
          );
        } catch (error: unknown) {
          return signInRefusalOf(error);
        }
      }
    )
    .post("/sign-in/approve", owner, limit, async (c: Context<Admitted>) => {
      const body = ApproveBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a sign-in approval", BAD_REQUEST);
      }
      try {
        return Response.json(await approveSignInByHisWord(body.data), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/sign-in/matches", owner, limit, async (c: Context<Admitted>) => {
      const body = MatchesBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a match request", BAD_REQUEST);
      }
      try {
        return Response.json(await listSignInMatchesByHisWord(body.data, op), {
          headers: HEADERS,
        });
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .post("/sign-in/1password", owner, limit, async (c: Context<Admitted>) => {
      const body = OnePasswordSignInBody.safeParse(await signInJsonOf(c));
      if (!body.success) {
        return text("not a 1Password sign-in", BAD_REQUEST);
      }
      try {
        return Response.json(
          await signInWithOnePasswordByHisWord(body.data, op),
          { headers: HEADERS }
        );
      } catch (error: unknown) {
        return signInRefusalOf(error);
      }
    })
    .get("/sign-in/sessions", owner, async () => {
      return Response.json(
        { sessions: await listRetainedSessions() },
        { headers: HEADERS }
      );
    })
    .post(
      "/sign-in/sessions/revoke",
      owner,
      limit,
      async (c: Context<Admitted>) => {
        const body = RevokeSessionBody.safeParse(await signInJsonOf(c));
        if (!body.success) {
          return text("not a session id", BAD_REQUEST);
        }
        try {
          return Response.json(
            { outcome: await revokeRetainedSession(body.data.id) },
            { headers: HEADERS }
          );
        } catch (error: unknown) {
          return signInRefusalOf(error);
        }
      }
    );
};

export {
  isHisPhone,
  isOwnersApp,
  signInBodyLimit,
  signInJsonOf,
  signInRefusalOf,
  signInRoutes,
};
