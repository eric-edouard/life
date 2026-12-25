import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { parseJsonWith } from "../../../core/json";
import { exec } from "../../../core/proc";
import { failureOf } from "../../contract/model-call";

const MISSING_BINARY_RE = /ENOENT|Executable not found|No such file/iu;
const LIMIT_MS = 5000;
const catalog = z.object({
  models: z
    .array(
      z
        .looseObject({
          slug: z.string().min(1),
        })
        .refine((row) => typeof row.base_instructions === "string")
    )
    .min(1),
});

// Codex can re-enable collaboration from the model entry even with both multi-agent flags disabled.
const invalidCatalog = (): Error =>
  failureOf(
    "unsupported_cli",
    "Invalid Codex model catalog. Update Life or Codex."
  );

const readEntries = (text: string): z.infer<typeof catalog> => {
  try {
    return parseJsonWith(text, catalog, "Codex catalog");
  } catch (error) {
    throw Object.assign(invalidCatalog(), { cause: error });
  }
};

const restrictedCatalog = (text: string, model: string): string => {
  const matches = readEntries(text).models.filter((row) => row.slug === model);
  const [entry] = matches;
  if (!entry) {
    throw failureOf(
      "model_unavailable",
      `This Codex version does not include ${model}. Update Life or Codex.`
    );
  }
  if (matches.length !== 1) {
    throw invalidCatalog();
  }
  const safe = Object.fromEntries(
    Object.entries(entry).filter(
      ([key]) =>
        !(
          key.includes("tool") ||
          key.startsWith("multi_agent") ||
          key === "shell_type"
        )
    )
  );
  return JSON.stringify({
    models: [
      {
        ...safe,
        ...Object.fromEntries([
          ["experimental_supported_tools", []],
          ["shell_type", "disabled"],
          ["supports_search_tool", false],
        ]),
      },
    ],
  });
};

const readCatalog = async (
  binary: string,
  root: string,
  timeout: number | undefined
): Promise<string> => {
  const result = await exec([binary, "debug", "models", "--bundled"], {
    cwd: root,
    env: Object.fromEntries([
      ["HOME", root],
      ["CODEX_HOME", root],
      ["PATH", "/usr/bin:/bin"],
    ]),
    timeout: Math.min(timeout ?? LIMIT_MS, LIMIT_MS),
  });
  if (result.timedOut) {
    throw failureOf("timed_out", "Codex catalog read timed out");
  }
  if (result.code === -1 && MISSING_BINARY_RE.test(result.stderr)) {
    throw failureOf("cli_error", "Codex executable not found");
  }
  if (result.code !== 0) {
    throw failureOf(
      "cli_error",
      "Could not read the offline Codex catalog. Update Life or Codex."
    );
  }
  return result.stdout;
};

const withCodexCatalog = async <T>(
  binary: string,
  model: string,
  timeout: number | undefined,
  run: (path: string) => Promise<T>
): Promise<T> => {
  const root = await mkdtemp(join(tmpdir(), "life-model-catalog-"));
  try {
    const text = await readCatalog(binary, root, timeout);
    const path = join(root, "restricted.json");
    await writeFile(path, restrictedCatalog(text, model), {
      flag: "wx",
      mode: 0o600,
    });
    return await run(path);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const MIN_CONTEXT = 272_000;

const CONTEXT = "context_window";
const LEVELS = "supported_reasoning_levels";
const MODALITIES = "input_modalities";
const supported = z.object({
  [MODALITIES]: z
    .array(z.string())
    .refine((kinds) => kinds.includes("text") && kinds.includes("image")),
  [CONTEXT]: z.number().min(MIN_CONTEXT),
  visibility: z.literal("list"),
  [LEVELS]: z.array(z.object({ effort: z.string() })),
});
export const supportedCodexModels = async (
  binary: string,
  listed: string[]
): Promise<string[]> => {
  const folder = await mkdtemp(join(tmpdir(), "life-codex-models-"));
  try {
    const rows = readEntries(
      await readCatalog(binary, folder, undefined)
    ).models;
    return rows
      .filter((row) => {
        const parsed = supported.safeParse(row);
        return (
          listed.includes(row.slug) &&
          rows.filter((other) => other.slug === row.slug).length === 1 &&
          parsed.success &&
          ["low", "medium", "high"].every((effort) =>
            parsed.data.supported_reasoning_levels.some(
              (level) => level.effort === effort
            )
          )
        );
      })
      .map((row) => row.slug);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

export { MISSING_BINARY_RE, withCodexCatalog };
