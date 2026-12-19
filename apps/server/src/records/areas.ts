import { z } from "zod";

import { slug } from "./fields";

/** The owner's life areas (truth/areas.yaml): the one area vocabulary memory files things under. */
export const Area = z
  .object({
    id: slug,
    name: z.string().min(1),
  })
  .strict();

export type Area = z.infer<typeof Area>;

export const AreasFile = z
  .object({ areas: z.array(Area), schemaVersion: z.literal(1) })
  .strict();
