// A move may not lose a rule (D8 of plan/2026-12-22-separation-of-concerns.md): for each file git sees as moved since
// `--base`, the zone it sits in and every rule, strict glob and check pattern that covered it before and covers it now.
// Each side is judged by its own configuration. Exits 1 when a move lost one: restore it, or explain it in the proof.

import { gitOut } from "../../apps/server/src/core/git";
import { parseScriptArgs } from "../shared/script-cli";
import { readerOf } from "./baselines";
import { readRenames } from "./check-scope";
import type { ConfigMatcher, ReadText } from "./path-config";
import {
  boundariesOf,
  configMatchersOf,
  isCovered,
  packRulesOf,
  repoPathsOf,
  RULE_PACK,
} from "./path-config";

interface MovedRules {
  from: string;
  gained: string[];
  lost: string[];
  to: string;
  zones: [was: string, now: string];
}

/** What covers a file on one side: its zone, and the names of the rules, lists and patterns that match it. */
export const coverageOf = (read: ReadText, files: readonly string[]) => {
  const { zones } = boundariesOf(read);
  const pack = packRulesOf(read);
  const lists = Map.groupBy(
    configMatchersOf(read, files).filter(
      // A rule of the pack is judged whole below; a zone is shown as the file's own.
      ({ kind, where }) =>
        kind !== "zone" &&
        kind !== "import" &&
        !where.startsWith(`${RULE_PACK} `) &&
        !where.startsWith(".fallowrc.json zone ")
    ),
    ({ where }) => where
  );
  const matchesOne = (patterns: string[] | undefined, file: string) =>
    (patterns ?? []).some((value) =>
      isCovered({ kind: "glob", value, where: "" }, file)
    );
  // The last pattern that matches wins, so `!path` after a folder's glob takes the path out again.
  const isListed = (matchers: ConfigMatcher[], file: string) =>
    matchers
      .findLast((matcher) => isCovered(matcher, file))
      ?.value.startsWith("!") === false;
  return (file: string) => {
    // The first zone that matches is the file's: narrow zones precede their layer's.
    const zone =
      zones.find((z) => matchesOne(z.patterns, file))?.name ?? "no zone";
    return {
      rules: new Set([
        ...pack
          .filter(
            (rule) =>
              (rule.zones === undefined || rule.zones.includes(zone)) &&
              (rule.files === undefined || matchesOne(rule.files, file)) &&
              !matchesOne(rule.exclude, file)
          )
          .map((rule) => `${RULE_PACK} ${rule.id}`),
        ...[...lists]
          .filter(([, matchers]) => isListed(matchers, file))
          .map(([where]) => where),
      ]),
      zone,
    };
  };
};

export const movedRulesOf = (
  renames: ReadonlyMap<string, string>,
  before: ReturnType<typeof coverageOf>,
  after: ReturnType<typeof coverageOf>
): MovedRules[] =>
  [...renames].map(([to, from]) => {
    const [was, now] = [before(from), after(to)];
    return {
      from,
      gained: [...now.rules.difference(was.rules)].toSorted(),
      lost: [...was.rules.difference(now.rules)].toSorted(),
      to,
      zones: [was.zone, now.zone],
    };
  });

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { base: { type: "string" }, head: { type: "string" } },
    usage:
      "Usage: bun scripts/gates/moved-rules.ts [--base <ref>] [--head <ref>]",
  });
  const base =
    values.base ?? gitOut(".", ["merge-base", "origin/main", "HEAD"]).trim();
  // The working tree unless a commit is named, so a move is checked before it is committed.
  const { head } = values;
  const read = readerOf(base, head);
  const moved = movedRulesOf(
    readRenames(".", base, head),
    coverageOf((path) => read("base", path), repoPathsOf(base)),
    coverageOf((path) => read("head", path), repoPathsOf(head))
  );
  const losers = moved.filter(({ lost }) => lost.length > 0).length;
  const lines = moved.flatMap(({ from, gained, lost, to, zones }) => [
    `${from} -> ${to}`,
    `  zone ${zones.join(" -> ")}`,
    ...lost.map((rule) => `  LOST ${rule}`),
    ...gained.map((rule) => `  gained ${rule}`),
  ]);
  process.stdout.write(
    `${[...lines, `${moved.length} moved files, ${losers} lost a rule`].join("\n")}\n`
  );
  process.exitCode = losers > 0 ? 1 : 0;
}
