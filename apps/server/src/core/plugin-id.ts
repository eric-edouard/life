import { z } from "zod";

/** Pattern for a plugin's identifier: lowercase alphanumeric and hyphens, 1–40 chars. */
export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A plugin's identifier (folder name and backend id): lowercase alphanumeric and hyphens, 1–40 chars. */
export const PluginId = z.string().regex(PLUGIN_ID_PATTERN);
export type PluginId = z.infer<typeof PluginId>;

/** Pattern for the name of a secret a plugin keeps: any other name is never read. */
export const PLUGIN_SECRET_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
