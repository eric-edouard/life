// Advisory replay only. No persistent state, remote access, pass records or test exclusions.
import { gitOut } from "@life/server/src/core/git";

import { checkBaselinesMerge } from "../gates/baselines";
import { isSwiftFile, scopeOf } from "../gates/check-scope";
import { parseScriptArgs } from "../shared/script-cli";

interface Sample {
  base: string;
  platform: string;
  toolchain: string;
  tree: string;
}

// Both calls run in this process under the same checker. Git trees cover paths, modes and content.
const hasMatchingInputs = (
  previous: Sample | undefined,
  next: Sample
): boolean =>
  previous !== undefined &&
  previous.base === next.base &&
  previous.tree === next.tree &&
  previous.platform === next.platform &&
  previous.toolchain === next.toolchain;

const measure = (sample: Sample): { ms: number; errors: number } => {
  const start = performance.now();
  const errors = checkBaselinesMerge(sample.base, sample.tree);
  return { ms: Math.round(performance.now() - start), errors: errors.length };
};

const REVISION = /^[a-f0-9]{7,40}$/u;
const inputsOf = (revision: string): Sample & { head: string } => {
  if (!REVISION.test(revision)) {
    throw new Error("Expected a local commit ID");
  }
  const head = gitOut(".", ["rev-parse", "--verify", `${revision}^{commit}`]);
  const base = gitOut(".", ["rev-parse", `${head}^`]);
  const tree = gitOut(".", ["rev-parse", `${head}^{tree}`]);
  return {
    head,
    base,
    tree,
    platform: `${process.platform}-${process.arch}`,
    toolchain: `${Bun.version} ${gitOut(".", ["--version"])}`,
  };
};
const replay = (
  revision: string
): {
  hasPrediction: boolean;
  repeat: { errors: number };
  [key: string]: unknown;
} => {
  const sample = inputsOf(revision);
  const { base, tree } = sample;
  const files = gitOut(".", [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    tree,
  ])
    .split("\0")
    .filter(Boolean);
  const scope = scopeOf(files);
  const first = measure(sample);
  const hasPrediction = hasMatchingInputs(
    first.errors === 0 ? sample : undefined,
    inputsOf(revision)
  );
  const repeat = measure(sample);
  return {
    ...sample,
    files: files.length,
    swift: files.some(isSwiftFile),
    extra: scope?.extra.length ?? "full",
    first,
    hasPrediction,
    repeat,
  };
};

if (import.meta.main) {
  const { positionals } = parseScriptArgs({ allowPositionals: true });
  if (positionals.length === 0) {
    throw new Error("Supply local commit IDs to replay");
  }
  for (const revision of positionals) {
    const result = replay(revision);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.hasPrediction || result.repeat.errors !== 0) {
      process.exitCode = 1;
      break;
    }
  }
}

export { hasMatchingInputs };
