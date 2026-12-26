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
  expect(
    piped.some((step) => step.run?.includes("release/sign.sh") === true)
  ).toBe(true);
  expect(piped.map((step) => step.shell)).toEqual(piped.map(() => "bash"));
});

test("only Life's own crash fails the trial of the Android file", async () => {
  const crashesIn = async (log: string) =>
    await new Response(
      Bun.spawn(
        [
          join(import.meta.dir, "../../apps/android/release/crashes.sh"),
          "2742",
        ],
        { stdin: new Blob([log]) }
      ).stdout
    ).text();
  const at = "12-23 09:15:03.900";
  const others = [
    `${at}  3100  3120 F libc    : Fatal signal 6 (SIGABRT), code -1 in tid 3120 (worker), pid 3100 (com.example.app)`,
    `${at}  3150  3150 F DEBUG   : pid: 3100, tid: 3120, name: worker  >>> com.example.app <<<`,
    `${at}  3200  3200 E AndroidRuntime: FATAL EXCEPTION: main`,
    `${at}  3200  3200 E AndroidRuntime: Process: com.example.app, PID: 3200`,
    `${at}  3200  2742 W System  : java.lang.UnsatisfiedLinkError`,
    `${at}  2742  2914 I MacLink : binding`,
  ].join("\n");
  expect(await crashesIn(others)).toBe("");
  const own = [
    `${at}  2742  2914 F libc    : Fatal signal 11 (SIGSEGV), code 1 in tid 2914 (Dispatcher), pid 2742 (icedouard.life)`,
    `${at}  3300  3300 F DEBUG   : pid: 2742, tid: 2914, name: Dispatcher  >>> com.ericedouard.life <<<`,
    `${at}  2742  2742 E AndroidRuntime: FATAL EXCEPTION: main`,
    `${at}  2742  2742 E AndroidRuntime: java.lang.UnsatisfiedLinkError: no iroh`,
    // A second process of Life, started after the first one crashed.
    `${at}  3400  3400 E AndroidRuntime: Process: com.ericedouard.life, PID: 3400`,
  ];
  for (const line of own) {
    expect(await crashesIn(`${others}\n${line}\n`)).toBe(`${line}\n`);
  }
});

test("release.yml builds and signs Android in parallel with desktops without blocking desktop publish", async () => {
  const releaseYml = await Bun.file(
    join(import.meta.dir, "../../.github/workflows/release.yml")
  ).text();
  const parsed = z
    .object({
      jobs: z.record(
        z.string(),
        z.object({
          if: z.string().optional(),
          needs: z.union([z.string(), z.array(z.string())]).optional(),
          steps: z
            .array(
              z.object({
                run: z.string().optional(),
                uses: z.string().optional(),
              })
            )
            .optional(),
        })
      ),
    })
    .parse(YAML.parse(releaseYml));

  expect(parsed.jobs["android-build"]?.needs).toBe("prepare");
  expect(parsed.jobs["android-build"]?.if).toContain(
    "needs.prepare.result == 'success'"
  );
  const publishNeeds = parsed.jobs.publish?.needs;
  expect(
    Array.isArray(publishNeeds) ? publishNeeds : [publishNeeds]
  ).not.toContain("android-build");
  expect(parsed.jobs["android-publish"]?.needs).toEqual([
    "prepare",
    "publish",
    "android-build",
  ]);
  const publishSteps = parsed.jobs["android-publish"]?.steps ?? [];
  expect(
    publishSteps.some(
      (step) =>
        step.run?.includes(
          'apps/android/release/check.sh Life.apk "$LIFE_VERSION"'
        ) === true
    )
  ).toBe(true);
  expect(
    publishSteps.some(
      (step) =>
        step.uses?.startsWith("actions/attest-build-provenance@") === true
    )
  ).toBe(true);
  const androidYml = await Bun.file(
    join(import.meta.dir, "../../.github/workflows/android-release.yml")
  ).text();
  expect(androidYml).toContain(
    "if: github.ref_type == 'tag' && inputs.publish != false"
  );
  expect(androidYml).not.toContain("github.event_name != 'workflow_call'");
  expect(
    publishSteps.some(
      (step) =>
        step.run?.includes('gh release upload "$GITHUB_REF_NAME" Life.apk') ===
        true
    )
  ).toBe(true);

  const androidYml = await Bun.file(
    join(import.meta.dir, "../../.github/workflows/android-release.yml")
  ).text();
  expect(androidYml).toContain(
    "if: github.ref_type == 'tag' && (github.event_name != 'workflow_call' || inputs.publish)"
  );
});
