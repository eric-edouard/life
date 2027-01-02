import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { PluginId } from "../../core/plugin-id";
import type { PluginCardSubmitter } from "../../plugins/contract";
import { registeredPluginCardSubmitter } from "../../plugins/host-rpc";
import type { RegisteredPluginAction } from "../../plugins/loader";
import { registeredPluginActions } from "../../plugins/loader";
import { listInstalledPlugins } from "../../plugins/plugin-state";
import { HEADERS, text } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { isOwnerAppRequest } from "./owner-route-helpers";

// `POST /plugins/propose-action`, his phone or Mac app only: turns a 1-tap plugin annotation action into an approval card
// via the plugin's read-only `propose(params)` and `PluginCardSubmitter`. Never executes directly.

const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const BAD_GATEWAY = 502;
const UNAVAILABLE = 503;
const GATEWAY_TIMEOUT = 504;
const PROPOSE_TIMEOUT_MS = 15_000;

const ProposeActionBodySchema = z
  .object({
    action: z.string().min(1).max(80),
    params: z.record(z.string(), z.unknown()).optional(),
    pluginId: PluginId,
  })
  .strict();

export interface PluginActionRouteDeps {
  actions?: () => readonly RegisteredPluginAction[];
  installed?: () => ReturnType<typeof listInstalledPlugins>;
  submitter?: () => PluginCardSubmitter | null;
  timeoutMs?: number;
}

class ProposalTimeoutError extends Error {
  constructor(ms: number) {
    super(`plugin action proposal timed out after ${ms} ms`);
    this.name = "ProposalTimeoutError";
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProposalTimeoutError(ms)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** Owner-app route that proposes a plugin action and submits an owner approval card. */
export const pluginActionRoutes = (
  deps: PluginActionRouteDeps = {}
): Hono<Admitted> =>
  new Hono<Admitted>().post(
    "/plugins/propose-action",
    async (c: Context<Admitted>) => {
      if (!isOwnerAppRequest(c)) {
        return text("his phone or Mac app only", FORBIDDEN);
      }
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return text("invalid JSON body", BAD_REQUEST);
      }
      const parsed = ProposeActionBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return text(
          parsed.error.issues[0]?.message ?? "invalid request",
          BAD_REQUEST
        );
      }
      const { action, params, pluginId } = parsed.data;

      const installed = (deps.installed ?? listInstalledPlugins)().find(
        (p) => p.id === pluginId
      );
      if (installed === undefined) {
        return text(`plugin "${pluginId}" is not installed`, NOT_FOUND);
      }
      if (!installed.enabled || installed.error !== undefined) {
        return text(`plugin "${pluginId}" is disabled`, FORBIDDEN);
      }
      if (installed.capabilities?.includes("actions") !== true) {
        return text(
          `plugin "${pluginId}" does not declare actions capability`,
          FORBIDDEN
        );
      }

      const registered = (deps.actions ?? registeredPluginActions)().find(
        (entry) =>
          entry.pluginId === pluginId &&
          (entry.actionName === action || entry.name === action)
      );
      if (registered === undefined) {
        return text(
          `plugin action "${pluginId}/${action}" not found`,
          NOT_FOUND
        );
      }

      const parsedParams = registered.input.safeParse(params ?? {});
      if (!parsedParams.success) {
        return text(
          parsedParams.error.issues[0]?.message ?? "invalid action params",
          BAD_REQUEST
        );
      }

      const submitter = (deps.submitter ?? registeredPluginCardSubmitter)();
      if (submitter === null) {
        return text("plugin card submitter unavailable", UNAVAILABLE);
      }

      const timeoutMs = deps.timeoutMs ?? PROPOSE_TIMEOUT_MS;
      let proposal: Awaited<ReturnType<RegisteredPluginAction["propose"]>>;
      try {
        proposal = await withTimeout(
          registered.propose(parsedParams.data),
          timeoutMs
        );
      } catch (error) {
        if (error instanceof ProposalTimeoutError) {
          return text(error.message, GATEWAY_TIMEOUT);
        }
        return text(
          error instanceof Error ? error.message : String(error),
          BAD_GATEWAY
        );
      }

      const bodyParts = [proposal.summary, proposal.details].filter(
        (part): part is string =>
          typeof part === "string" && part.trim().length > 0
      );
      const submitted = await submitter.submit({
        action: registered.actionName,
        installId: registered.installId,
        ...(proposal.confirmLabel !== undefined
          ? { approveLabel: proposal.confirmLabel }
          : {}),
        ...(bodyParts.length > 0 ? { body: bodyParts.join("\n\n") } : {}),
        params: proposal.payload ?? parsedParams.data,
        pluginId: registered.pluginId,
        title: proposal.title,
      });

      return Response.json(
        { id: submitted.id, ok: true, title: proposal.title },
        { headers: HEADERS }
      );
    }
  );
