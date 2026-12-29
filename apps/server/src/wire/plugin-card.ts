import { z } from "zod";

import { IntegrationAppearanceSchema } from "./integration";

/** What a plugin card's row is about: the apps draw their own glyph for each. */
export const PLUGIN_FACT_ICONS = [
  "chat",
  "computer",
  "memory",
  "microphone",
  "money",
  "network",
  "tool",
] as const;

/** One plain row of a plugin card: a thing the plugin receives, does or reaches. */
export const PluginFact = z.strictObject({
  detail: z.string().min(1).max(200).optional(),
  icon: z.enum(PLUGIN_FACT_ICONS),
  title: z.string().min(1).max(120),
});
export type PluginFact = z.infer<typeof PluginFact>;

/**
 * What a plugin's approval card shows of it (glossary "plugin card"). Life writes it from the manifest and stamps it on
 * the card it asks; it is no field an asker can give.
 */
export const PluginCard = z.strictObject({
  appearance: IntegrationAppearanceSchema.optional(),
  /** To add a new plugin, or to turn one on again: the apps say what came of his answer. */
  asks: z.enum(["add", "turnOn"]),
  description: z.string().min(1).max(300).optional(),
  facts: z.array(PluginFact).min(1).max(16),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
});
export type PluginCard = z.infer<typeof PluginCard>;
