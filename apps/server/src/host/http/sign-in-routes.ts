import { Hono } from "hono";
import { z } from "zod";

import { HEADERS } from "../connector/connector-http";
import {
  listRetainedSessions,
  revokeRetainedSession,
} from "../site-sign-in/kept-sign-ins";
import type { OpRunner } from "../site-sign-in/one-password-op";
import { defaultOpRunner } from "../site-sign-in/one-password-op";
import {
  approveSignInByHisWord,
  enterCodeByHisWord,
  enterOnePasswordCodeByHisWord,
  listSignInMatchesByHisWord,
  signInByHisWord,
  signInWithOnePasswordByHisWord,
} from "../site-sign-in/sign-in-by-his-word";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";
import { jsonBodyLimit, jsonPost } from "./owner-route-helpers";

// His card's sign-in routes (his rulings D1 of 17 Dec 2026 and Vault 3a of 18 Dec 2026): `POST /sign-in`,
// `POST /sign-in/code`, `POST /sign-in/matches`, and `POST /sign-in/1password`, his phone or Mac app only. Passwords and codes go to `signInByHisWord` and nowhere else: never logged, never echoed,
// never part of an error. CAPTCHAs use the unified `POST /browser-turn` route (`browser-turn-routes.ts`).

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

/** `POST /sign-in`, `/sign-in/code`, `/sign-in/matches` and `/sign-in/1password`, his phone or Mac app only. */
const signInRoutes = (op: OpRunner = defaultOpRunner): Hono<Admitted> => {
  const owner = requireOwnerRoute("phoneOrMac");
  const limit = jsonBodyLimit();
  return new Hono<Admitted>()
    .post(
      "/sign-in",
      owner,
      limit,
      jsonPost(SignInBody, "not a sign-in", signInByHisWord, {
        secretsOf: (b) => [b.password],
      })
    )
    .post(
      "/sign-in/code",
      owner,
      limit,
      jsonPost(CodeBody, "not a code", enterCodeByHisWord, {
        secretsOf: (b) => [b.code],
      })
    )
    .post(
      "/sign-in/code/1password",
      owner,
      limit,
      jsonPost(OnePasswordCodeBody, "not a 1Password code request", (b) =>
        enterOnePasswordCodeByHisWord(b, op)
      )
    )
    .post(
      "/sign-in/approve",
      owner,
      limit,
      jsonPost(ApproveBody, "not a sign-in approval", approveSignInByHisWord)
    )
    .post(
      "/sign-in/matches",
      owner,
      limit,
      jsonPost(MatchesBody, "not a match request", (b) =>
        listSignInMatchesByHisWord(b, op)
      )
    )
    .post(
      "/sign-in/1password",
      owner,
      limit,
      jsonPost(OnePasswordSignInBody, "not a 1Password sign-in", (b) =>
        signInWithOnePasswordByHisWord(b, op)
      )
    )
    .get("/sign-in/sessions", owner, async () =>
      Response.json(
        { sessions: await listRetainedSessions() },
        { headers: HEADERS }
      )
    )
    .post(
      "/sign-in/sessions/revoke",
      owner,
      limit,
      jsonPost(RevokeSessionBody, "not a session id", async (b) => ({
        outcome: await revokeRetainedSession(b.id),
      }))
    );
};

export { signInRoutes };
