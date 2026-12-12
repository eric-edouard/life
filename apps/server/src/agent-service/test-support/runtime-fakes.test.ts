import { expect, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: the regression counts writes
import * as fs from "node:fs";
import { dirname } from "node:path";
import {
  runtimeFakeCommand,
  runtimeFakeProgram,
  runtimeFakeShell,
} from "./runtime-fakes";

test("runtime-fakes-written-once: repeated launches reuse scripts and executable shims without rewriting them", async () => {
  const source =
    'console.log(process.env.LIFE_RUNTIME_FAKE_VALUE + " " + process.argv[2]);';
  const env = { LIFE_RUNTIME_FAKE_VALUE: "made-up" };
  const command = runtimeFakeCommand(source);
  const program = runtimeFakeProgram(source, env);
  const shell = runtimeFakeShell("exit 3");
  const writes = spyOn(fs, "writeFileSync");
  try {
    expect(runtimeFakeCommand(source)).toEqual(command);
    expect(runtimeFakeProgram(source, env)).toBe(program);
    expect(runtimeFakeCommand('console.log("another fake");')[1]).toBe(
      command[1]
    );
    expect(runtimeFakeShell("exit 3")).toBe(shell);
    expect(command[0]).toBe(process.execPath);
    expect(dirname(command[1] ?? "")).toBe(dirname(program));
    expect(dirname(shell)).toBe(dirname(program));
    expect(writes).not.toHaveBeenCalled();
  } finally {
    writes.mockRestore();
  }
  const child = Bun.spawn([program, "argument"], {
    env: {},
    stderr: "pipe",
    stdout: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(stdout).toBe("made-up argument\n");
});
