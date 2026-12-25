import { z } from "zod";

import { PluginId } from "../core/settings-schema";
import type { PaymentsBackend } from "../payments/contract";

/** On-disk manifest (`<pluginDir>/plugin.json`) required for every owner-installed plugin. */
export const PluginManifest = z.object({
  entry: z.string().min(1),
  id: PluginId,
  name: z.string().min(1).max(80),
});
export type PluginManifest = z.infer<typeof PluginManifest>;

/** Runtime module contract exported as `default` or `plugin` by a plugin's entry module. */
export interface LifePlugin {
  id: PluginId;
  name: string;
  payments?: PaymentsBackend;
}
