import { nameKey } from "../identity/unit-names";
import { editDistance } from "./who";

// The names a name said aloud may be, for a voice that heard it. Never for memory's own reading (`nearNames`).

const MOST = 5;

/** A name's letters by how they sound, roughly and in any of his languages: two spellings of one sound read the same. */
const soundOf = (word: string) =>
  word
    .replaceAll("ph", "f")
    .replaceAll("x", "ks")
    .replaceAll(/[cq]/gu, "k")
    .replaceAll(/kh|ch/gu, "k")
    .replaceAll(/[yj]/gu, "i")
    .replaceAll("w", "v")
    .replaceAll("z", "s")
    .replaceAll("h", "")
    .replaceAll(/(.)\1+/gu, "$1");

/** How far two words sound apart; undefined when they are two names. */
function wordsApart(a: string, b: string): number | undefined {
  if (a === b) return 0;
  const [x, y] = [soundOf(a), soundOf(b)];
  // The same sound spelled another way is nearer than any other letter.
  if (x === y && x.length > 1) return 0.5;
  const shorter = Math.min(x.length, y.length);
  const most = shorter <= 2 ? 0 : shorter <= 5 ? 1 : 2;
  if (Math.abs(x.length - y.length) > most) return undefined;
  const d = editDistance(x, y);
  return d <= most ? 0.5 + d : undefined;
}

/** How far a name is from the one said: each word said against its nearest; one of several may be no part of it. */
function namesApart(said: string, name: string): number | undefined {
  const words = name.split(" ");
  // "Anna Lisa" is "Annalisa", first name or whole.
  const whole = said.replaceAll(" ", "");
  const joins = [
    name.replaceAll(" ", ""),
    ...(whole === said ? [] : words),
  ].flatMap((n) => wordsApart(whole, n) ?? []);
  const joined = joins.length > 0 ? Math.min(...joins) : undefined;
  const parts = said.split(" ").map((w) => {
    const near = words.flatMap((n) => wordsApart(w, n) ?? []);
    return near.length > 0 ? Math.min(...near) : undefined;
  });
  const heard = parts.filter((d) => d !== undefined);
  const missed = parts.length - heard.length;
  const apart =
    heard.length === 0 || missed > 1
      ? undefined
      : heard.reduce((sum, d) => sum + d, 0) +
        missed * 3 +
        // Among equals, the name with nothing more to it.
        (words.length > parts.length ? 0.25 : 0);
  return joined === undefined || (apart !== undefined && apart <= joined)
    ? apart
    : joined;
}

/** The entries whose name or alias sounds like `said`, nearest first, then in the order given; each name once, five at most. */
export function namesHeardAs<T extends { aliases: string[]; name: string }>(
  said: string,
  known: readonly T[]
): T[] {
  const key = nameKey(said).replaceAll(/\s+/gu, " ");
  if (key === "") return [];
  return known
    .flatMap((entry) => {
      const apart = [entry.name, ...entry.aliases].flatMap(
        (n) => namesApart(key, nameKey(n).replaceAll(/\s+/gu, " ")) ?? []
      );
      return apart.length > 0 ? [{ apart: Math.min(...apart), entry }] : [];
    })
    .toSorted((a, b) => a.apart - b.apart)
    .filter(
      ({ entry }, at, all) =>
        all.findIndex((other) => other.entry.name === entry.name) === at
    )
    .slice(0, MOST)
    .map(({ entry }) => entry);
}
