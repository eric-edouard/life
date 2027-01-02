/** A caught value as an Error: keep an existing Error's subtype, stack and extra fields. */
export const thrownErrorOf = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value));

/** String `.code` carried by a caught system/SQLite error, when present. */
export const errorCodeOf = (value: unknown): string | undefined =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  typeof value.code === "string"
    ? value.code
    : undefined;
