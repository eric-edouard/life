import { z } from "zod";

import { SourceName } from "../core/source-name";
import { isoDateTime } from "./fields";

// Memory's record of plugin sources it wrote units for (memory/plugin-sources.jsonl, docs/SCHEMA.md).

const PluginSourceKind = z.enum([
  "agent",
  "chat",
  "mail",
  "own_writing",
  "screen",
  "physical",
  "photos",
  "repo",
  "voice",
]);

/** A plugin source's last declared kind and label, so stored units keep both after the plugin is gone. */
export const PluginSource = z
  .object({
    at: isoDateTime,
    kind: PluginSourceKind,
    label: z.string(),
    name: SourceName,
  })
  .strict();
export type PluginSource = z.infer<typeof PluginSource>;
