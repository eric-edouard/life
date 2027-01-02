// A public release can ship one side alone: the host (Mac and Windows) or mobile (iPhone and Android). The signed-off tag
// says so in one header line, absent when both ship. No dependency: the publish job reads this without `bun install`.
export { SHIPS_LINE } from "../shared/release-markers";

export type ReleaseSide = "host" | "mobile";

const HEADER_WITH_SHIPS =
  /^Life v\d+\.\d+\.\d+\nCommit: [0-9a-f]{40}\nSince: [^\n]+\nVoice server contract: (?:changed|unchanged)\nShips: (?<side>host|mobile)(?:\n|$)/u;

/** The one side a tag message or its header ships; undefined when both do. Notes can never say it: only the header's own line counts. */
export const onlySideOf = (message: string): ReleaseSide | undefined => {
  const side = HEADER_WITH_SHIPS.exec(message)?.groups?.side;
  return side === "host" || side === "mobile" ? side : undefined;
};

export const shipsLinesOf = (only: ReleaseSide | undefined): string[] =>
  only === undefined ? [] : [`Ships: ${only}`];

/** `--only` as typed. */
export const parseOnly = (raw: string | undefined): ReleaseSide | undefined => {
  if (raw === undefined || raw === "host" || raw === "mobile") {
    return raw;
  }
  throw new Error(`--only takes host or mobile, got "${raw}"`);
};
