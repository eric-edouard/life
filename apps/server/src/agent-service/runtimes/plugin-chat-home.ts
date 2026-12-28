import { join } from "node:path";

import { z } from "zod";

import { LIFE_STATE_DIR } from "../../core/paths";

/** The side chat's own folder: its record, its Pi home and its sessions, apart from every other agent's. */
export const chatHome = join(LIFE_STATE_DIR, "plugin-chat");
export const chatInstance = "plugin-chat";
export const ChatModel = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
});
export type ChatModel = z.infer<typeof ChatModel>;
