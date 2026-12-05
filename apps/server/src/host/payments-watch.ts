import { cliEnv, WINDOWS } from "../core/platform";
import { readLoginEnv } from "../core/proc";
import { payments } from "../payments/backend";

// `life payments watch`: the payments backend's watcher (`PaymentsBackend.watcher`), which the host keeps running
// (`supervisedOf`) so his payments stay fresh. It runs in this process's place (execve, as voice's children do), so the
// host's stop reaches it and none outlives the helper holding its port; with his login shell's environment over the
// plain one (`cliEnv`, never Life's own secrets): his own tool, needing his keys.

/** Becomes the backend's watcher; 2 when payments are off or the verb is unknown, 1 when it can't start. */
export async function paymentsCommand(args: string[]) {
  const backend = payments();
  if (args[0] !== "watch" || !backend) {
    console.error(
      backend
        ? "usage: life payments watch"
        : "life payments watch: payments are off (the `payments` setting)"
    );
    return 2;
  }
  const env = { ...cliEnv(), ...(await readLoginEnv()) };
  const [name = "", ...rest] = backend.watcher;
  const binary = Bun.which(name, { PATH: env.PATH });
  if (!binary) {
    console.error(`life payments watch: ${name} is not on PATH`);
    return 1;
  }
  if (WINDOWS) {
    // Windows has no execve: the watcher runs as a child for as long as it lives, stopped with the helper.
    return await Bun.spawn([binary, ...rest], {
      env,
      stderr: "inherit",
      stdout: "inherit",
      windowsHide: true,
    }).exited;
  }
  // Typed optional by Node's types; Bun has it (voice.test.ts checks).
  (process.execve as NonNullable<typeof process.execve>)(
    binary,
    [binary, ...rest],
    env
  );
  return 1;
}
