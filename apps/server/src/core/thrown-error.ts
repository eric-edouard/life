/** A caught value as an Error: keep an existing Error's subtype, stack and extra fields. */
export const thrownErrorOf = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));
