import { spawn } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clock } from "../../../core/clock";

// Life's launcher of a pi session he continues on his Mac (`continue_on_mac`), run in Terminal by the helper as bun
// (`pi-runtime.ts`'s `continueOnMac`): reads and deletes its launch file (Life's part of the run's environment, a
// secret), runs pi's own interface on the session with Life's extension (the send guard) in his Terminal's environment,
// and keeps a record (`open-session-records.ts`) while pi runs, so the desk shows it open and holds its wakes; its status
// is what Life's extension last wrote (busy while pi works, `status`) and its quiet the latest of that and the
// session file's last write, so the desk takes it back (SIGTERM, passed to pi) once he left it, never mid-run. The app
// bundles it alone (`scripts/helper.ts`): it imports only Life's clock.

/** What the desk hands the launcher (`pi-runtime.ts`). */
export interface PiTerminalLaunch {
  command: string[];
  /** His Terminal's variables pi must not see (the engine's key: Life's own is in `env`). */
  drop: string[];
  entrypoint: string;
  env: Record<string, string>;
  /** The session's file: its last write is his last word or the agent's. */
  file: string;
  folder: string;
  records: string;
  ref: string;
  /** Where Life's extension writes pi's status (`{status, at}`, `PI_EXTENSION_ENV.status` in `env`), read into the record. */
  status: string;
}

/**
 * The launcher `pid`'s record of `launch`, begun at `startedAt`: pi's status as its extension last wrote it in
 * `statusFile` (`busy` from a run's start to its end, else `idle`), quiet since the latest of its start, that status
 * and the session file's last write.
 */
export function terminalRecordOf(
  launch: Pick<PiTerminalLaunch, "entrypoint" | "file" | "ref">,
  pid: number,
  startedAt: number,
  statusFile: string
) {
  let status = "idle";
  let statusUpdatedAt = startedAt;
  try {
    const s = JSON.parse(readFileSync(statusFile, "utf8"));
    status = s.status === "busy" ? "busy" : "idle";
    statusUpdatedAt = Math.max(statusUpdatedAt, Number(s.at) || 0);
  } catch {
    // none written yet
  }
  try {
    statusUpdatedAt = Math.max(statusUpdatedAt, statSync(launch.file).mtimeMs);
  } catch {
    // not written yet
  }
  return {
    entrypoint: launch.entrypoint,
    pid,
    sessionId: launch.ref,
    startedAt,
    status,
    statusUpdatedAt,
  };
}

if (import.meta.main) {
  const file = process.argv[2] ?? "";
  const launch: PiTerminalLaunch = JSON.parse(readFileSync(file, "utf8"));
  rmSync(file, { force: true });
  const env = { ...process.env, ...launch.env };
  for (const k of launch.drop) {
    delete env[k];
  }
  // pi reads its keys raw; a signal still reaching the launcher must not leave pi running unrecorded.
  process.on("SIGINT", () => undefined);
  const [program = "", ...args] = launch.command;
  const pi = spawn(program, args, {
    cwd: launch.folder,
    env,
    stdio: "inherit",
  });
  // The desk takes it back once he left it (SIGTERM): pi ends, said in his window. His window closed (SIGHUP): pi ends. Before the record, which says the launcher can be signalled: a signal in between would kill it with its record left.
  process.on("SIGTERM", () => {
    process.stdout.write("\nLife took it back: it continues there.\n");
    pi.kill("SIGTERM");
  });
  process.on("SIGHUP", () => pi.kill("SIGHUP"));
  // Written once pi runs, so the desk's `pgrep` already sees it when the record says "open"; again each 15 s with the
  // session's last write as its quiet.
  mkdirSync(launch.records, { recursive: true });
  const record = join(launch.records, `${process.pid}.json`);
  const startedAt = clock().getTime();
  const write = () =>
    writeFileSync(
      record,
      JSON.stringify(
        terminalRecordOf(launch, process.pid, startedAt, launch.status)
      )
    );
  write();
  const timer = setInterval(write, 15_000);
  pi.on("exit", (code) => {
    clearInterval(timer);
    rmSync(record, { force: true });
    rmSync(launch.status, { force: true });
    process.exit(code ?? 0);
  });
}
