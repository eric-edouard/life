import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";

import { HEADERS, text } from "../connector/connector-http";
import { scrubOpText } from "../site-sign-in/one-password-op";
import type { Admitted } from "./auth";
import { appKindOfAuth } from "./auth";

const DEFAULT_OWNER_BODY_BYTES = 8192;
const BAD_REQUEST = 400;
const CONFLICT = 409;
const TOO_LARGE = 413;

/** Whether the call is his phone's app: the `phone` claim, no agent, no satellite, and no conflicting kind. */
export const isHisPhone = (c: Context<Admitted>): boolean =>
  appKindOfAuth(c.get("auth")) === "phone";

/** Whether the call is his paired phone or Mac app (never an agent, satellite, or generic OAuth client). */
export const isOwnerAppRequest = (c: Context<Admitted>): boolean =>
  appKindOfAuth(c.get("auth")) !== "other";

/** Reads the request body as JSON, or undefined when it is not valid JSON. */
export const readJsonBody = async (c: Context): Promise<unknown> => {
  const raw = await c.req.text();
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

/** Bounded JSON body limit middleware for owner-app routes (default 8 KiB). */
export const jsonBodyLimit = (
  maxSize = DEFAULT_OWNER_BODY_BYTES,
  message = "too large"
): MiddlewareHandler =>
  bodyLimit({
    maxSize,
    onError: (): Response => text(message, TOO_LARGE),
  });

/** A refusal's words, Life's own: never the body's secret, scrubbed again should one ever reach them. */
export const refusalResponse = (
  error: unknown,
  ...secrets: readonly string[]
): Response =>
  text(
    scrubOpText(error instanceof Error ? error.message : "not done", secrets),
    CONFLICT
  );

/**
 * Typed JSON POST handler for owner-app routes: parses JSON against `schema` (returning 400 `invalidMessage` on
 * failure), runs `run(data, c)`, encodes plain objects as JSON with `HEADERS` (or returns a `Response` directly),
 * and maps thrown errors through `refusalResponse` with any secrets returned by `secretsOf` scrubbed.
 */
export const jsonPost =
  <T>(
    schema: z.ZodType<T>,
    invalidMessage: string,
    run: (
      body: T,
      c: Context<Admitted>
    ) => Promise<object | Response> | object | Response,
    options?: { secretsOf?: (body: T) => readonly string[] }
  ) =>
  async (c: Context<Admitted>): Promise<Response> => {
    const parsed = schema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return text(invalidMessage, BAD_REQUEST);
    }
    try {
      const result = await run(parsed.data, c);
      return result instanceof Response
        ? result
        : Response.json(result, { headers: HEADERS });
    } catch (error: unknown) {
      const secrets = options?.secretsOf?.(parsed.data) ?? [];
      return refusalResponse(error, ...secrets);
    }
  };
