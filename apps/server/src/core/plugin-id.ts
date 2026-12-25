import { z } from "zod";

/** A plugin's identifier (folder name and backend id): lowercase alphanumeric and hyphens, 1–40 chars. */
export const PluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export type PluginId = z.infer<typeof PluginId>;
