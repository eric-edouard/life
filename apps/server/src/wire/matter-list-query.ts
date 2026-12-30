import { z } from "zod";

import { MatterId } from "./matter-id";

const scope = z.string().trim().min(1).optional();
export const MatterListQuery = z.strictObject({
  area: scope,
  noProject: z.boolean().optional(),
  person: scope,
  project: scope,
  state: z.enum(["open", "running"]),
});
export type MatterListQuery = z.infer<typeof MatterListQuery>;

export const MatterListRow = z.object({
  areas: z.array(z.string()).optional(),
  id: MatterId,
  name: z.string().trim().min(1),
  needsYou: z.boolean(),
  next: z.string().optional(),
  projects: z.array(z.string()).optional(),
  status: z.string(),
});
export type MatterListRow = z.infer<typeof MatterListRow>;
