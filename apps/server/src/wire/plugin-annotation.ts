import { z } from "zod";

import { PluginId } from "../core/plugin-id";

export const EntityRefKindSchema = z.enum([
  "chat",
  "day",
  "draft",
  "matter",
  "message",
  "person",
]);
export type EntityRefKind = z.infer<typeof EntityRefKindSchema>;

export const EntityRefSchema = z
  .object({
    id: z.string().min(1).max(200),
    kind: EntityRefKindSchema,
  })
  .strict();
export type EntityRef = z.infer<typeof EntityRefSchema>;

export const PluginAnnotationToneSchema = z.enum([
  "caution",
  "info",
  "neutral",
  "warning",
]);

const MAX_ANNOTATION_ACTION_PARAMS_BYTES = 16_384;

export const PluginAnnotationActionSchema = z
  .object({
    action: z.string().min(1).max(80),
    label: z.string().min(1).max(32),
    params: z
      .record(z.string(), z.unknown())
      .refine((payload) => {
        try {
          return (
            Buffer.byteLength(JSON.stringify(payload), "utf8") <=
            MAX_ANNOTATION_ACTION_PARAMS_BYTES
          );
        } catch {
          return false;
        }
      }, `action params must not exceed ${MAX_ANNOTATION_ACTION_PARAMS_BYTES} bytes`)
      .optional(),
  })
  .strict();
export type PluginAnnotationAction = z.infer<
  typeof PluginAnnotationActionSchema
>;

export const PluginAnnotationSchema = z
  .object({
    action: PluginAnnotationActionSchema.optional(),
    detail: z.string().min(1).max(4000).optional(),
    label: z.string().min(1).max(48),
    pluginId: PluginId,
    symbol: z.string().min(1).max(64).optional(),
    tone: PluginAnnotationToneSchema,
  })
  .strict();
export type PluginAnnotation = z.infer<typeof PluginAnnotationSchema>;
