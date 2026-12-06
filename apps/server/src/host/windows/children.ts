import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { selfCommandOf } from "../../core/paths";
import { LOGS } from "../../core/platform";
import { supervisorJob } from "./job-object";

// The Windows host's processes: its children started, stopped and read, and a page opened in his browser. Nothing of
// setup's page here (`setup-server.ts` serves it, `supervise.ts` runs the supervisor).

/** A child of the supervisor: the process it started, its tree stopped with it. */
export interface Child {
  exited: Promise<unknown>;
  pid: number;
}

/** What a setup command answers, line by line, and the last line of its errors. */
export type SetupRunner = (
  args: string[],
  input: string | undefined,
  onLine: (line: string) => void
) => Promise<{ code: number; error?: string }>;

/**
 * Opens `url` in his browser: `explorer.exe` hands it to the default one and leaves, so a start that leaves at once
 * (`superviseCommand`) waits until the browser has been told.
 */
export const openInBrowser = (
  url: string,
  spawn: (args: string[]) => { exited: Promise<unknown> } = (args) =>
    Bun.spawn(args, { windowsHide: true })
) => spawn(["explorer.exe", url]).exited;

/** Lines of a stream, each handed to `onLine` as it comes: a command's output, the tray's clicks. A web stream, as
 * `Bun.spawn` gives one: the desk's own reader takes a Node stream and strips CR (`pi-connection.ts`). */
export async function onLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      onLine(line);
    }
  }
  if (buffer) {
    onLine(buffer);
  }
}

/** One helper command of setup's, its stdout lines as they come and the last line of its errors. */
export const runHelper: SetupRunner = async (args, input, onLine) => {
  const child = Bun.spawn(selfCommandOf(args), {
    env: process.env,
    stderr: "pipe",
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    windowsHide: true,
  });
  if (input !== undefined && child.stdin) {
    child.stdin.write(input);
    await child.stdin.end();
  }
  let error = "";
  const errors = onLines(child.stderr, (line) => {
    if (line.trim()) {
      error = line;
    }
  });
  await onLines(child.stdout, onLine);
  await errors;
  return { code: await child.exited, ...(error ? { error } : {}) };
};

/** Starts a child of this supervisor with `args`, its output appended to its own log, in the supervisor's job: it ends
 * with the supervisor, however that ends (`job-object.ts`). */
export function startChild(name: string, args: string[]): Child {
  mkdirSync(LOGS, { recursive: true });
  const log = openSync(
    join(LOGS, `life-${name.replaceAll(" ", "-")}.log`),
    "a"
  );
  const child = Bun.spawn(selfCommandOf(args), {
    env: process.env,
    stderr: log,
    stdin: "ignore",
    stdout: log,
    windowsHide: true,
  });
  // At once, before the child's runtime has started anything: what it starts is born in the job too.
  supervisorJob.add(child.pid);
  // `Bun.spawn` keeps its own copy of the descriptor: this one would stay open, one per restart.
  closeSync(log);
  return { exited: child.exited, pid: child.pid };
}

/** Ends a child and everything it started, in one go. */
export function stopChild(child: Child) {
  Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], {
    windowsHide: true,
  });
}
