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
export type PluginAnnotationTone = z.infer<typeof PluginAnnotationToneSchema>;

export const PluginAnnotationSchema = z
  .object({
    detail: z.string().min(1).max(4000).optional(),
    label: z.string().min(1).max(48),
    pluginId: PluginId,
    symbol: z.string().min(1).max(64).optional(),
    tone: PluginAnnotationToneSchema,
  })
  .strict();
export type PluginAnnotation = z.infer<typeof PluginAnnotationSchema>;
