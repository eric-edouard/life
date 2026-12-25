import { z } from "zod";

import { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import type { PaymentsBackend } from "../payments/contract";
import { isoDateTime } from "../records/fields";
import type { SourceEvent } from "../records/source";
import type { Holding, Newest } from "../sources/shared/contract";
import type {
  IntegrationAppearance,
  IntegrationTerms,
} from "../wire/integration";

const PluginPermissions = z
  .object({
    dataDir: z.boolean().optional(),
    network: z.array(z.string().min(1).max(120)).max(20).optional(),
    secrets: z
      .array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/))
      .max(20)
      .optional(),
  })
  .strict();

/** On-disk manifest (`<pluginDir>/plugin.json`) required for every owner-installed plugin. */
export const PluginManifest = z
  .object({
    command: z.array(z.string().min(1)).min(1).optional(),
    entry: z.string().min(1).optional(),
    id: PluginId,
    name: z.string().min(1).max(80),
    permissions: PluginPermissions.optional(),
    timeoutMs: z.int().min(500).max(60_000).optional(),
  })
  .refine(
    (m) => (m.entry !== undefined) !== (m.command !== undefined),
    'manifest must specify exactly one of "entry" or "command"'
  );

export type PluginManifest = z.infer<typeof PluginManifest>;

export const PluginSourceKindSchema = z.enum([
  "chat",
  "mail",
  "own_writing",
  "photos",
]);

export type PluginSourceKind = z.infer<typeof PluginSourceKindSchema>;

export const HoldingSchema = z
  .object({
    count: z.int().min(0),
    earliest: isoDateTime.nullable(),
    noun: z.enum([
      "calls",
      "commits",
      "conversations",
      "events",
      "items",
      "messages",
      "notes",
      "photos",
      "readings",
      "tasks",
    ]),
  })
  .strict();

export const NewestSchema = z
  .object({
    at: isoDateTime.nullable(),
    parts: z
      .array(z.object({ at: isoDateTime, label: z.string().min(1) }).strict())
      .optional(),
  })
  .strict();

/** Narrow SDK contract for a data source plugin. */
export interface PluginSource {
  appearance?: IntegrationAppearance;
  holding?: () => Holding | null;
  integration: IntegrationTerms;
  kind: PluginSourceKind;
  label: string;
  newest?: () => Newest | Promise<Newest>;
  read: (since: Date, before?: Date) => SourceEvent[];
  sync?: () => Promise<void>;
}

const PluginToolParamSchema = z
  .object({
    description: z.string().min(1).max(200).optional(),
    optional: z.boolean().optional(),
    type: z.enum(["boolean", "number", "string"]),
  })
  .strict();

const FORBIDDEN_PARAM_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const PluginToolMetaSchema = z
  .object({
    description: z.string().min(1).max(600),
    input: z
      .record(
        z
          .string()
          .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
          .refine((k) => !FORBIDDEN_PARAM_KEYS.has(k), "reserved param name"),
        PluginToolParamSchema
      )
      .optional(),
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  })
  .strict();

export type PluginToolAnswer =
  | string
  | Record<string, unknown>
  | readonly unknown[]
  | null;

type PluginToolParam = z.infer<typeof PluginToolParamSchema>;

/** Strictly read-only MCP tool contributed by a plugin. */
export interface PluginTool {
  description: string;
  input?: Record<string, PluginToolParam>;
  name: string;
  run: (args: Record<string, unknown>) => Promise<PluginToolAnswer>;
}

/** Validates a plugin tool's return payload at the runtime boundary. */
export function parsePluginToolAnswer(
  name: string,
  value: unknown
): PluginToolAnswer {
  if (
    value !== null &&
    typeof value !== "string" &&
    !Array.isArray(value) &&
    !isObject(value)
  ) {
    throw new TypeError(
      `plugin tool "${name}" must return a string, object, array, or null`
    );
  }
  return value as PluginToolAnswer;
}

/** Runtime module contract exported as `default` or `plugin` by a plugin's entry module. */
export interface LifePlugin {
  id: PluginId;
  name: string;
  payments?: PaymentsBackend;
  source?: PluginSource;
  tools?: readonly PluginTool[];
}
