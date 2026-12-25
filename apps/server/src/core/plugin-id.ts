import { z } from "zod";

/** Pattern for a plugin's identifier: lowercase alphanumeric and hyphens, 1–40 chars. */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A plugin's identifier (folder name and backend id): lowercase alphanumeric and hyphens, 1–40 chars. */
export const PluginId = z.string().regex(PLUGIN_ID_PATTERN);
export type PluginId = z.infer<typeof PluginId>;
