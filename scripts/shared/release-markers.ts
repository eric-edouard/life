// Shared release tag header markers used by both packaging and release scripts.
// No third-party dependency: the publish job reads this without `bun install`.

/** The optional header line, for a pattern that already matches the lines around it. */
export const SHIPS_LINE = String.raw`(?:Ships: (?:host|mobile)\n)?`;
