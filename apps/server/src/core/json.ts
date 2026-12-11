import type { z } from "zod";

/** External JSON text validated with `schema`; throws when it is not JSON or does not match. */
export const parseJsonWith = <T>(
  raw: string,
  schema: z.ZodType<T>,
  label: string
): T => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label}: not JSON`, { cause: error });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`${label}: ${result.error.message}`);
  }
  return result.data;
};
