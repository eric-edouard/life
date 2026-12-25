import { z } from "zod";

import { PluginId } from "../core/plugin-id";
import type { PaymentsBackend } from "../payments/contract";
import type { SourceEvent } from "../records/source";
import type { Holding, Newest } from "../sources/shared/contract";
import type {
  IntegrationAppearance,
  IntegrationTerms,
} from "../wire/integration";

/** On-disk manifest (`<pluginDir>/plugin.json`) required for every owner-installed plugin. */
export const PluginManifest = z.object({
  entry: z.string().min(1),
  id: PluginId,
  name: z.string().min(1).max(80),
});

export type PluginSourceKind = "chat" | "mail" | "own_writing" | "photos";

/** Narrow SDK contract for a data source plugin. */
export interface PluginSource {
  appearance?: IntegrationAppearance;
  holding?: () => Holding | null;
  integration: IntegrationTerms;
  kind: PluginSourceKind;
  label: string;
  newest?: () => Newest | Promise<Newest>;
  read: (since: Date, before?: Date) => SourceEvent[];
}

/** Runtime module contract exported as `default` or `plugin` by a plugin's entry module. */
export interface LifePlugin {
  id: PluginId;
  name: string;
  payments?: PaymentsBackend;
  source?: PluginSource;
}
