import { expect, test } from "bun:test";
import { join } from "node:path";

import { YAML } from "bun";
import { z } from "zod";

const workflowSchema = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      steps: z.array(
        z.object({ run: z.string().optional(), shell: z.string().optional() })
      ),
    })
  ),
});

// GitHub runs a step with no `shell:` as `bash -e`, without pipefail: a file refused before a pipe ends green, and is uploaded.
test("a refused Android file fails its job through a pipe", async () => {
  const path = join(
    import.meta.dir,
    "../../.github/workflows/android-release.yml"
  );
  const { jobs } = workflowSchema.parse(
    YAML.parse(await Bun.file(path).text())
  );
  const piped = Object.values(jobs)
    .flatMap((job) => job.steps)
    .filter((step) => /[^|]\|[^|]/u.test(step.run ?? ""));
  expect(piped.some((step) => step.run?.includes("release/sign.sh"))).toBe(
    true
  );
  expect(piped.map((step) => step.shell)).toEqual(piped.map(() => "bash"));
});
