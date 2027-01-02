// Read committed evidence only. Neither a match nor its absence decides product impact.
import { stdout } from "node:process";

import { gitOut } from "../../apps/server/src/core/git";
import { isProductionFile } from "../gates/check-scope";
import { parseScriptArgs } from "../shared/script-cli";
import { evidenceOf } from "./product-evidence";

const productPath = /^(?:openspec\/|docs\/use\/|docs\/product\.md$)/u;
interface Change {
  catalogEdited: boolean;
  commit: string;
  files: { path: string; candidates: string[] }[];
  parent: string;
  review: boolean;
}
const evidencePaths = (root: string, revision: string): string[] => {
  const paths = gitOut(root, [
    "ls-tree",
    "-r",
    "--name-only",
    revision,
    "--",
    "openspec/specs",
  ])
    .split("\n")
    .filter((path) => path.endsWith("/evidence.md"));
  if (paths.length === 0) {
    throw new Error(`No journey evidence at ${revision}`);
  }
  return paths;
};
const evidenceAt = (
  root: string,
  revision: string
): Map<string, Set<string>> => {
  const index = new Map<string, Set<string>>();
  for (const file of evidencePaths(root, revision)) {
    const text = gitOut(root, ["show", `${revision}:${file}`]);
    for (const [id, entry] of evidenceOf(text, file)) {
      for (const path of [...entry.sources, ...entry.tests]) {
        const ids = index.get(path) ?? new Set<string>();
        ids.add(id);
        index.set(path, ids);
      }
    }
  }
  return index;
};

const historyOf = (
  root: string,
  from: string,
  to: string
): { base: string; head: string; history: string } => {
  const revision = (ref: string): string =>
    gitOut(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
  const base = revision(from);
  const head = revision(to);
  const history = gitOut(root, [
    "rev-list",
    "--first-parent",
    "--parents",
    "--reverse",
    `${base}..${head}`,
  ]);
  if (base !== head && history.split("\n", 1)[0]?.split(" ")[1] !== base) {
    throw new Error("Base must be on the first-parent history of the target");
  }
  return { base, head, history };
};
const productImpact = (
  root: string,
  from: string,
  to: string
): { base: string; head: string; changes: Change[] } => {
  const { base, head, history } = historyOf(root, from, to);
  let before = evidenceAt(root, base);
  const changes = history
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit, parent] = line.split(" ");
      if (
        !(
          commit !== undefined &&
          commit !== "" &&
          parent !== undefined &&
          parent !== ""
        )
      ) {
        throw new Error("Invalid first-parent history");
      }
      const paths = gitOut(root, [
        "diff",
        "--no-renames",
        "--name-status",
        "-z",
        parent,
        commit,
        "--",
      ])
        .split("\0")
        .filter((_, i) => i % 2 === 1);
      const after = paths.some(
        (path) =>
          path.startsWith("openspec/specs/") && path.endsWith("/evidence.md")
      )
        ? evidenceAt(root, commit)
        : before;
      const files = paths.map((path) => ({
        path,
        candidates: [
          ...new Set([...(before.get(path) ?? []), ...(after.get(path) ?? [])]),
        ].sort((a, b) => a.localeCompare(b)),
      }));
      before = after;
      return {
        commit,
        parent,
        files,
        catalogEdited: paths.some((path) => path.startsWith("openspec/")),
        review: files.some(
          ({ path, candidates }) =>
            candidates.length > 0 ||
            isProductionFile(path) ||
            productPath.test(path)
        ),
      };
    });
  return { base, head, changes };
};

if (import.meta.main) {
  const usage = "bun scripts/gen/product-impact.ts BASE [HEAD]";
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    options: {},
    usage,
  });
  if (
    positionals[0] === undefined ||
    positionals[0] === "" ||
    positionals.length > 2
  ) {
    throw new Error(usage);
  }
  stdout.write(
    JSON.stringify(productImpact(".", positionals[0], positionals[1] ?? "HEAD"))
  );
}

export { productImpact };
