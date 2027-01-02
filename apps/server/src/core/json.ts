import type { z } from "zod";

/** A JSON object: not null, not an array. */
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** External JSON text validated with `schema`; throws when it is not JSON or does not match. */
export const parseJsonWith = <S extends z.ZodType>(
  raw: string,
  schema: S,
  label: string
): z.infer<S> => {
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
