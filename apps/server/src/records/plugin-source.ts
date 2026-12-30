import { z } from "zod";

import { SourceName } from "../core/source-name";
import { isoDateTime } from "./fields";

// Memory's record of plugin sources it wrote units for (memory/plugin-sources.jsonl, docs/SCHEMA.md).

/** The kinds of source a plugin may declare (`plugins/contract.ts`). */
export const PluginSourceKindSchema = z.enum([
  "chat",
  "mail",
  "own_writing",
  "photos",
]);

/** A plugin source's last declared kind and label, so stored units keep both after the plugin is gone. */
export const PluginSource = z
  .object({
    at: isoDateTime,
    kind: PluginSourceKindSchema,
    label: z.string(),
    name: SourceName,
  })
  .strict();
export type PluginSource = z.infer<typeof PluginSource>;
