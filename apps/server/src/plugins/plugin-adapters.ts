import { z } from "zod";

import { isObject } from "../core/settings-schema";
import type { PaymentsBackend } from "../payments/contract";
import { Payment, PaymentsSync } from "../payments/contract";
import { PluginSourceKindSchema } from "../records/plugin-source";
import { SourceEvent } from "../records/source";
import type { Holding } from "../sources/shared/contract";
import {
  IntegrationAppearanceSchema,
  IntegrationTermsSchema,
} from "../wire/integration";
import type { PluginAction, PluginSource, PluginTool } from "./contract";
import {
  HoldingSchema,
  NewestSchema,
  PluginActionProposalSchema,
  PluginToolMetaSchema,
  parsePluginToolAnswer,
} from "./contract";
import type { PluginProcess } from "./plugin-rpc-client";

const InitSourceSchema = z.object({
  appearance: IntegrationAppearanceSchema.optional(),
  events: z.array(SourceEvent).optional(),
  holding: HoldingSchema.nullable().optional(),
  integration: IntegrationTermsSchema,
  kind: PluginSourceKindSchema,
  label: z.string().min(1).max(80),
  newest: z.union([z.boolean(), NewestSchema]).optional(),
});

const SourceSyncSchema = z.union([
  z.array(SourceEvent),
  z.object({
    events: z.array(SourceEvent).optional(),
    holding: HoldingSchema.nullable().optional(),
  }),
]);

export function buildSubprocessSource(
  proc: PluginProcess,
  rawSource: unknown
): PluginSource {
  const parsed = InitSourceSchema.parse(rawSource);
  let cachedEvents: SourceEvent[] = parsed.events ?? [];
  let cachedHolding: Holding | null = parsed.holding ?? null;
  const hasHolding = parsed.holding !== undefined;
  const hasNewest = parsed.newest !== undefined && parsed.newest !== false;

  const read = (since: Date, before?: Date): SourceEvent[] => {
    proc.checkAuthority();
    const sinceMs = since.getTime();
    const beforeMs = before?.getTime();
    return cachedEvents.filter((event) => {
      const at = Date.parse(event.at);
      return at >= sinceMs && (beforeMs === undefined || at < beforeMs);
    });
  };

  const sync = async (): Promise<void> => {
    const res = SourceSyncSchema.parse(await proc.call("source.sync"));
    if (Array.isArray(res)) {
      cachedEvents = res;
      return;
    }
    if (res.events !== undefined) {
      cachedEvents = res.events;
    }
    if (res.holding !== undefined) {
      cachedHolding = res.holding;
    }
  };

  return {
    ...(parsed.appearance === undefined
      ? {}
      : { appearance: parsed.appearance }),
    ...(hasHolding
      ? {
          holding: () => {
            proc.checkAuthority();
            return cachedHolding;
          },
        }
      : {}),
    integration: parsed.integration,
    kind: parsed.kind,
    label: parsed.label,
    ...(hasNewest
      ? {
          newest: async () =>
            NewestSchema.parse(await proc.call("source.newest")),
        }
      : {}),
    read,
    sync,
  };
}

export function buildSubprocessTools(
  proc: PluginProcess,
  rawTools: unknown
): PluginTool[] {
  const metas = z.array(PluginToolMetaSchema).parse(rawTools);
  return metas.map((meta) => ({
    description: meta.description,
    ...(meta.input === undefined ? {} : { input: meta.input }),
    name: meta.name,
    run: async (args) =>
      parsePluginToolAnswer(
        meta.name,
        await proc.call("tools.call", { args, name: meta.name })
      ),
  }));
}

export function buildSubprocessActions(
  proc: PluginProcess,
  rawActions: unknown
): PluginAction[] {
  const metas = z.array(PluginToolMetaSchema).max(20).parse(rawActions);
  return metas.map((meta) => ({
    description: meta.description,
    execute: async (payload) =>
      parsePluginToolAnswer(
        meta.name,
        await proc.call("actions.execute", { name: meta.name, payload })
      ),
    ...(meta.input === undefined ? {} : { input: meta.input }),
    name: meta.name,
    propose: async (args) =>
      PluginActionProposalSchema.parse(
        await proc.call("actions.propose", { args, name: meta.name })
      ),
  }));
}

export function buildSubprocessPayments(
  proc: PluginProcess,
  rawPayments: unknown
): PaymentsBackend {
  if (!isObject(rawPayments)) {
    throw new TypeError("plugin payments capability must be an object");
  }
  const integration = IntegrationTermsSchema.parse(rawPayments.integration);
  return {
    between: async (from, to, o) =>
      z
        .array(Payment)
        .parse(await proc.call("payments.between", { from, to }, o?.timeoutMs)),
    integration,
    readSync: async (o) =>
      PaymentsSync.parse(
        await proc.call("payments.readSync", undefined, o?.timeoutMs)
      ),
  };
}
