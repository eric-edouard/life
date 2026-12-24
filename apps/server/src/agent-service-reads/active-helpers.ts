import { z } from "zod";

import { readJson } from "../core/files";
import { ACTIVE_HELPERS } from "../core/paths";

// Transient display data only. The owning SQLite turn determines whether it is still live.
const Helper = z.object({
  driver: z.string().nullable(),
  id: z.number().int().negative(),
  instance: z.string().nullable(),
  model: z.string().nullable(),
  parent: z.number().int().positive(),
  since: z.iso.datetime({ offset: true }).nullable(),
  starting: z.boolean(),
});
export type ActiveHelper = z.infer<typeof Helper>;

export const readActiveHelpers = () =>
  z.array(Helper).safeParse(readJson<unknown>(ACTIVE_HELPERS)).data ?? [];
