import { z } from "zod";

import { PluginId } from "../core/plugin-id";
import { isObject } from "../core/settings-schema";
import type { PaymentsBackend } from "../payments/contract";
import { isoDateTime } from "../records/fields";
import type { SourceEvent } from "../records/source";
import type { Holding, Newest } from "../sources/shared/contract";
import { IntegrationAppearanceSchema } from "../wire/integration";
import type {
  IntegrationAppearance,
  IntegrationTerms,
} from "../wire/integration";

export const PluginCapability = z.enum([
  "actions",
  "annotations",
  "chat",
  "events",
  "live_voice",
  "payments",
  "pill",
  "source",
  "tools",
]);
export type PluginCapability = z.infer<typeof PluginCapability>;

const pillText = z
  .string()
  .trim()
  .min(1)
  .refine((text) => text.isWellFormed() && !/[\r\n]/.test(text));

/** One replaceable status per command. The process supplies neither identity nor navigation targets. */
export const PluginPillBlock = z.strictObject({
  accent: z.enum(["default", "ok", "ai", "flag"]).optional(),
  action: z.literal("openChat").optional(),
  detail: pillText.max(100).optional(),
  headline: pillText.max(48),
  progress: z.number().min(0).max(1).optional(),
});
export type PluginPillBlock = z.infer<typeof PluginPillBlock>;

export const PluginDomainEventType = z.enum([
  "day.closed",
  "draft.created",
  "exchange.settled",
  "message.received",
]);
export type PluginDomainEventType = z.infer<typeof PluginDomainEventType>;

export interface PluginDomainEvent {
  at: string;
  entityId: string;
  meta?: Record<string, boolean | number | string>;
  summary?: string;
  type: PluginDomainEventType;
}

export const PluginMemoryScope = z.enum([
  "chat",
  "day",
  "matters",
  "messages",
  "observations",
  "people",
  "places",
]);
export type PluginMemoryScope = z.infer<typeof PluginMemoryScope>;

/** Context passed to `PluginHostReader.read` for per-plugin access controls (e.g. `allowedChats`). */
export interface PluginHostReadContext {
  allowedChats?: readonly string[] | null;
  pluginId: PluginId;
}

/** Read-only memory reader injected by the host so `plugins/` never imports `memory/reads/` directly. */
export interface PluginHostReader {
  read: (
    scope: PluginMemoryScope,
    query: Record<string, unknown>,
    ctx?: PluginHostReadContext
  ) => Promise<unknown>;
}

/** Validated proactive approval card request submitted by a plugin via `host.submitCard`. */
export interface PluginCardSubmission {
  installId?: string;
  action: string;
  approveLabel?: string;
  body?: string;
  dismissLabel?: string;
  params: Record<string, unknown>;
  pluginId: PluginId;
  title: string;
}

/** Host-injected card submitter so `plugins/` never imports `memory/needs-owner/` directly. */
export interface PluginCardSubmitter {
  submit: (card: PluginCardSubmission) => Promise<{ id: string }>;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const PluginSettingFieldSchema = z
  .object({
    caption: z.string().min(1).max(200).optional(),
    choices: z.array(z.string().min(1).max(80)).min(1).max(20).optional(),
    default: z.union([z.boolean(), z.number(), z.string()]).optional(),
    key: z
      .string()
      .regex(/^[a-z][a-zA-Z0-9_]{0,39}$/)
      .refine((k) => !FORBIDDEN_KEYS.has(k), "reserved setting key"),
    label: z.string().min(1).max(80),
    type: z.enum(["boolean", "choice", "number", "string", "voice"]),
  })
  .strict()
  .refine(
    (f) =>
      f.type !== "choice" || (f.choices !== undefined && f.choices.length > 0),
    'choice setting requires non-empty "choices"'
  )
  .refine((f) => {
    if (f.default === undefined) {
      return true;
    }
    if (f.type === "boolean") return typeof f.default === "boolean";
    if (f.type === "number") return typeof f.default === "number";
    if (f.type === "string" || f.type === "voice")
      return typeof f.default === "string";
    return (
      typeof f.default === "string" && (f.choices?.includes(f.default) ?? false)
    );
  }, "setting default must match declared type and choices");

export type PluginSettingField = z.infer<typeof PluginSettingFieldSchema>;

const PluginPermissions = z
  .object({
    dataDir: z.boolean().optional(),
    memoryRead: z.array(PluginMemoryScope).max(10).optional(),
    network: z.array(z.string().min(1).max(120)).max(20).optional(),
    secrets: z
      .array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/))
      .max(20)
      .optional(),
  })
  .strict();

export type PluginPermissions = z.infer<typeof PluginPermissions>;

export const MISSING_CAPABILITIES_MESSAGE =
  "Update this plugin so it lists what it does.";

export function pluginManifestErrorOf(error: unknown): string {
  if (
    error instanceof z.ZodError &&
    error.issues.some(
      (issue) =>
        issue.path[0] === "capabilities" &&
        (issue.code === "invalid_type" || issue.code === "too_small")
    )
  ) {
    return MISSING_CAPABILITIES_MESSAGE;
  }
  return error instanceof Error ? error.message : String(error);
}

/** On-disk manifest (`<pluginDir>/plugin.json`) required for every owner-installed plugin. */
export const PluginManifest = z
  .object({
    appearance: IntegrationAppearanceSchema.optional(),
    capabilities: z
      .array(PluginCapability, { error: MISSING_CAPABILITIES_MESSAGE })
      .min(1, MISSING_CAPABILITIES_MESSAGE)
      .max(10),
    chat: z
      .strictObject({
        url: z.url({ protocol: /^https$/ }).refine((value) => {
          const u = new URL(value);
          return !u.username && !u.password && !u.search && !u.hash;
        }),
        model: z.string().trim().min(1),
        secret: z.string().min(1),
        request: z
          .record(z.string(), z.json())
          .refine(
            (fields) =>
              !Object.keys(fields).some((k) =>
                [
                  "messages",
                  "model",
                  "tools",
                  "tool_choice",
                  "stream",
                  "__proto__",
                ].includes(k)
              )
          )
          .optional(),
      })
      .optional(),
    command: z.array(z.string().min(1)).min(1).optional(),
    description: z.string().min(1).max(300).optional(),
    events: z.array(PluginDomainEventType).max(4).optional(),
    id: PluginId,
    name: z.string().min(1).max(80),
    permissions: PluginPermissions.optional(),
    settings: z
      .array(PluginSettingFieldSchema)
      .max(20)
      .refine(
        (fields) => new Set(fields.map((f) => f.key)).size === fields.length,
        "duplicate plugin setting key"
      )
      .optional(),
    timeoutMs: z.int().min(500).max(60_000).optional(),
  })
  .strict()
  .refine((m) => !!(m.command ?? m.chat), "A plugin needs a command or chat.")
  .refine(
    (m) => !m.chat || m.permissions?.secrets?.includes(m.chat.secret),
    "Declare the chat secret in permissions."
  )
  .refine(
    (m) => m.capabilities.includes("chat") === !!m.chat,
    "Declare chat together with its capability."
  )
  .refine(
    (m) =>
      !m.capabilities.includes("live_voice") ||
      (m.command !== undefined &&
        m.chat === undefined &&
        m.capabilities.every((c) => c === "live_voice") &&
        (m.events === undefined || m.events.length === 0) &&
        (m.permissions?.memoryRead === undefined ||
          m.permissions.memoryRead.length === 0)),
    "A live_voice plugin must have a command and declare no other capability, event or memory read."
  )
  .refine(
    (m) =>
      m.settings?.some((f) => f.type === "voice") !== true ||
      m.capabilities.includes("live_voice"),
    'A "voice" setting is allowed only on a live_voice plugin.'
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

export const PluginToolMetaSchema = z
  .object({
    description: z.string().min(1).max(600),
    input: z
      .record(
        z
          .string()
          .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
          .refine((k) => !FORBIDDEN_KEYS.has(k), "reserved param name"),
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

const MAX_ACTION_PAYLOAD_BYTES = 16_384;

const ActionPayloadSchema = z
  .record(z.string(), z.unknown())
  .refine((payload) => {
    try {
      return (
        Buffer.byteLength(JSON.stringify(payload), "utf8") <=
        MAX_ACTION_PAYLOAD_BYTES
      );
    } catch {
      return false;
    }
  }, `action payload must not exceed ${MAX_ACTION_PAYLOAD_BYTES} bytes`);

/** Validated read-only card draft returned by a plugin action's `propose()`. */
export const PluginActionProposalSchema = z
  .object({
    confirmLabel: z.string().min(1).max(60).optional(),
    details: z.string().min(1).max(2000).optional(),
    payload: ActionPayloadSchema.optional(),
    summary: z.string().min(1).max(600),
    title: z.string().min(1).max(120),
  })
  .strict();

export type PluginActionProposal = z.infer<typeof PluginActionProposalSchema>;

/** Card-gated action contributed by a plugin (`propose` is read-only; optional `execute` runs strictly once on owner approval). */
export interface PluginAction {
  description: string;
  execute?: (payload: Record<string, unknown>) => Promise<PluginToolAnswer>;
  input?: Record<string, PluginToolParam>;
  name: string;
  propose: (args: Record<string, unknown>) => Promise<PluginActionProposal>;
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

/** Validated capabilities bound to one command process. */
export interface LifePlugin {
  actions?: readonly PluginAction[];
  id: PluginId;
  name: string;
  onEvent?: (event: PluginDomainEvent) => Promise<void>;
  payments?: PaymentsBackend;
  source?: PluginSource;
  tools?: readonly PluginTool[];
}
