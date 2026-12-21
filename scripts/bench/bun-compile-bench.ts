// macOS. Run from the repository root through tools/heavy.sh. --smoke shortens every phase.
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { COMPILE_FLAGS } from "../packaging/helper";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";

const writeLine = (line: string) => {
  process.stdout.write(`${line}\n`);
};

const { values } = parseScriptArgs({
  options: { "private-copy": { type: "boolean" }, smoke: { type: "boolean" } },
  usage: "bun scripts/bench/bun-compile-bench.ts --private-copy [--smoke]",
});
const smoke = values.smoke === true;
const count = smoke ? 40 : 8000;
const idle = smoke ? 2000 : 300_000;
if (values["private-copy"] !== true || process.platform !== "darwin") {
  throw new Error("Requires macOS and --private-copy");
}
const root = realpathSync(mkdtempSync("/private/tmp/life-aot-"));
const basePort = 50_000 + Math.floor(Math.random() * 14_000);
const children: Bun.Subprocess[] = [];
const now = () => performance.now();
function cleanup() {
  for (const child of children) {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
  rmSync(root, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    cleanup();
    process.exit(1);
  });
}
function command(...cmd: string[]) {
  const result = execSyncResult(cmd, { timeout: 180_000 });
  if (result.code !== 0) {
    throw new Error(`Command failed: ${cmd[0]} (exit ${result.code})`);
  }
  return result.stdout.trim();
}
function sample(pid: number) {
  const [time, rss] = command(
    "ps",
    "-p",
    String(pid),
    "-o",
    "time=,rss="
  ).split(/\s+/);
  if (time === undefined || time === "" || rss === undefined || rss === "") {
    throw new Error("Missing ps data");
  }
  const cpu = time.split(":").reduce((n, s) => 60 * n + Number(s), 0);
  return { cpu, rss: Number(rss) / 1024 };
}
const percentile = (samples: number[], p: number) =>
  samples.sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1];
const variants = smoke
  ? ["bundle", "aot"]
  : ["bundle", "aot", "aot", "bundle", "bundle", "aot"];
function build(kind: string) {
  const binary = join(root, kind);
  const start = now();
  command(
    process.execPath,
    kind === "aot" ? "compile" : "build",
    ...COMPILE_FLAGS,
    "--define",
    `LIFE_RELEASE=${JSON.stringify("development")}`,
    "--define",
    'LIFE_POSTHOG_PROJECT=""',
    "apps/server/src/agent-service/life-entry.ts",
    "apps/server/src/host/search/search-worker.ts",
    "--outfile",
    binary
  );
  writeLine(
    JSON.stringify({
      kind,
      buildMs: now() - start,
      bytes: statSync(binary).size,
    })
  );
}
const snapshot = join(root, "snapshot");
function backup(file: string, dest: string) {
  mkdirSync(dirname(dest), { recursive: true });
  if (/["\\\n\r]/u.test(dest)) throw new Error("Unsupported backup filename");
  command(
    "/usr/bin/sqlite3",
    "-readonly",
    file,
    ".timeout 5000",
    `.backup "${dest}"`
  );
  // Read-only readers of a standalone snapshot must not need a live WAL or shared memory.
  command("/usr/bin/sqlite3", dest, "PRAGMA journal_mode=DELETE;");
}
let skipped = 0;
function copyTree(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.name === ".git" || /-(wal|shm|journal)$/u.test(entry.name))
      continue;
    const src = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dest);
    if (!entry.isFile()) continue;
    const fd = openSync(src, "r");
    const header = Buffer.alloc(16);
    try {
      readSync(fd, header, 0, 16, 0);
    } finally {
      closeSync(fd);
    }
    if (header.toString() === "SQLite format 3\0") {
      try {
        backup(src, dest);
      } catch (error) {
        if (!dest.startsWith(`${join(snapshot, "data/docs")}/`)) throw error;
        rmSync(dest, { force: true });
        skipped += 1;
      }
    } else copyFileSync(src, dest, constants.COPYFILE_FICLONE);
  }
}
function prepare() {
  const machine = join(homedir(), "Library/Application Support/Life");
  copyTree(join(machine, "data"), join(snapshot, "data"));
  writeLine(`Unreadable document databases excluded ${String(skipped)}`);
  const state = join(snapshot, "state");
  mkdirSync(state, { recursive: true });
  const { sources } = z
    .object({ sources: z.array(z.string()) })
    .parse(
      JSON.parse(readFileSync(join(machine, "state/settings.json"), "utf8"))
    );
  if (!Array.isArray(sources) || !sources.length)
    throw new Error("Missing sources");
  writeFileSync(
    join(state, "settings.json"),
    JSON.stringify({
      // Only Life-owned stores. Never open external app databases.
      sources: sources.filter(
        (name) => name !== "imessage" && name !== "whatsapp"
      ),
      connector: { origin: "https://life.example.test" },
    })
  );
  for (const name of ["chat-changes.sqlite", "chat-search.sqlite"])
    backup(join(machine, "state", name), join(state, name));
  for (const name of readdirSync(join(machine, "archive")).filter((n) =>
    n.endsWith(".sqlite")
  ))
    backup(join(machine, "archive", name), join(snapshot, "archive", name));
  writeLine(
    `Snapshot ready ${command("du", "-sk", snapshot).split("\t")[0] ?? "?"} KiB`
  );
}
function live() {
  const found: { pid: number; kind: string }[] = [];
  for (const line of command("ps", "-axo", "pid=,args=").split("\n")) {
    const match =
      /^\s*(\d+) \/Applications\/Life\.app\/Contents\/(?:MacOS\/(Life)|Helpers\/(voice-server)|Helpers\/life (archive|gateway|watch|chat-sync|agent-service))(?: |$)/u.exec(
        line
      );
    if (match)
      found.push({
        pid: Number(match[1]),
        kind: match[2] ?? match[3] ?? match[4] ?? "other",
      });
  }
  return found;
}
async function run(kind: string) {
  const home = mkdtempSync(join(root, "run-"));
  const data = join(home, "data");
  const state = join(home, "state");
  // Only clone gateway inputs. The document vault and imports remain in the private snapshot.
  for (const name of ["archive", "state", "data/memory", "data/truth"]) {
    mkdirSync(dirname(join(home, name)), { recursive: true });
    command("/bin/cp", "-cR", join(snapshot, name), join(home, name));
  }
  // Bulk documents and imports are shared read-only under the child sandbox.
  for (const name of readdirSync(join(snapshot, "data"))) {
    if (!existsSync(join(data, name)))
      symlinkSync(join(snapshot, "data", name), join(data, name));
  }
  if (!existsSync(join(state, "settings.json")))
    throw new Error("Missing snapshot");
  const port = basePort + children.length * 5;
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: "/usr/bin:/bin",
    LIFE_MACHINE_DIR: home,
    LIFE_OWNER_DATA_DIR: data,
    LIFE_STATE_DIR: state,
    LIFE_PORT: String(port),
    LIFE_CODE_DIR: join(root, "resources"),
  };
  const uptime = command("uptime");
  const start = now();
  const child = Bun.spawn(
    [
      "/usr/bin/sandbox-exec",
      "-p",
      `(version 1)(allow default)(deny network-outbound)(deny appleevent-send)
      (deny file-read* (subpath "/Users") (subpath "${homedir()}"))
      (deny file-write* (require-not (subpath "${home}")))
      (deny process-exec (require-not (require-any (literal "${join(root, kind)}") (literal "/usr/bin/git"))))`,
      join(root, kind),
      "gateway",
    ],
    { cwd: home, env, stdout: "pipe", stderr: "pipe" }
  );
  children.push(child);
  let output = "";
  let warmFailure = false;
  const diagnostics = async () => {
    const decoder = new TextDecoder();
    let errors = "";
    for await (const chunk of child.stderr) {
      errors += decoder.decode(chunk);
      if (errors.includes("chat fold not warmed")) warmFailure = true;
    }
    return errors.length;
  };
  const errorBytes = diagnostics();
  const decoder = new TextDecoder();
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const ready = () =>
    [port, port + 1].every((n) =>
      output.includes(`listening on 127.0.0.1:${n}\n`)
    );
  try {
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk);
      if (ready()) break;
    }
    if (!ready()) throw new Error("Gateway failed before both ports opened");
  } finally {
    clearTimeout(timer);
  }
  const key = readFileSync(join(state, "local.key"), "utf8");
  const routes = [
    [1, "/status/handoffs", 200],
    [0, "/.well-known/oauth-authorization-server", 200],
    [0, "/.well-known/oauth-protected-resource/mcp", 200],
    [0, "/mcp", 401],
  ] as const;
  async function request(i: number) {
    const route = routes[i % routes.length];
    if (!route) throw new Error("Missing route");
    const [local, path, status] = route;
    const res = await fetch(`http://127.0.0.1:${port + local}${path}`, {
      headers: local ? { authorization: `Bearer ${key}` } : {},
      method: path === "/mcp" ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.text();
    const parsed: unknown = JSON.parse(body);
    const missingBody =
      parsed === null || parsed === false || parsed === 0 || parsed === "";
    if (res.status !== status || (status === 200 && missingBody)) {
      throw new Error(`${path} ${res.status}`);
    }
  }
  await request(0);
  const readyMs = now() - start;
  for (let i = 0; i < 80; i++) {
    await request(i);
  }
  const before = sample(child.pid);
  const latencies: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = now();
    await request(i);
    latencies.push(now() - t);
  }
  const after = sample(child.pid);
  const result = {
    kind,
    uptime,
    readyMs,
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    cpuUs: ((after.cpu - before.cpu) * 1e6) / count,
  };
  writeLine(JSON.stringify(result));
  return { child, kind, errorBytes, failed: () => warmFailure };
}
try {
  writeLine(`${Bun.version} ${command("uname", "-m")} ${command("uptime")}`);
  for (const dir of ["assets", "prompts"]) {
    cpSync(dir, join(root, "resources", dir), { recursive: true });
  }
  for (const kind of variants) {
    build(kind);
  }
  // The packaged send guard and tool shim rely on this exact CLI mode.
  const probe = join(root, "probe.js");
  writeFileSync(probe, 'console.log("ran external script")');
  for (const kind of ["bundle", "aot"]) {
    const env = {
      HOME: root,
      TMPDIR: root,
      PATH: "/usr/bin:/bin",
      BUN_BE_BUN: "1",
      LIFE_MACHINE_DIR: root,
      LIFE_STATE_DIR: root,
      LIFE_OWNER_DATA_DIR: join(root, "probe-data"),
      LIFE_CODE_DIR: join(root, "resources"),
      LIFE_PORT: String(basePort),
    };
    const test = execSyncResult([join(root, kind), probe], {
      env,
      cwd: root,
      timeout: 15_000,
    });
    writeLine(
      JSON.stringify({
        kind,
        externalScript: test.stdout.trim() === "ran external script",
        exit: test.code,
      })
    );
  }
  try {
    prepare();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Command failed"))
      throw error;
    const code =
      error instanceof Error && "code" in error
        ? String(error.code)
        : "snapshot failed";
    throw new Error(`Cannot snapshot local Life databases: ${code}`, {
      cause: error,
    });
  }
  const runs: Awaited<ReturnType<typeof run>>[] = [];
  for (const kind of variants) {
    runs.push(await run(kind));
  }
  await Bun.sleep(1000);
  const samples = runs.map(({ child, kind, errorBytes, failed }) => ({
    errorBytes,
    failed,
    child,
    kind,
    first: sample(child.pid),
    rows: [sample(child.pid)],
  }));
  writeLine(`idle start ${command("uptime")}`);
  const observed = live().map((p) => ({
    ...p,
    first: sample(p.pid),
    rss: [] as number[],
  }));
  const start = now();
  while (now() - start < idle) {
    await Bun.sleep(Math.min(5000, Math.max(1, idle - (now() - start))));
    for (const p of observed) {
      try {
        p.rss.push(sample(p.pid).rss);
      } catch {
        p.rss.length = 0;
      }
    }
    for (const { child, rows } of samples) rows.push(sample(child.pid));
  }
  const seconds = (now() - start) / 1000;
  writeLine(`idle end ${command("uptime")}`);
  for (const p of observed)
    if (
      live().some((r) => r.pid === p.pid && r.kind === p.kind) &&
      p.rss.length
    )
      writeLine(
        JSON.stringify({
          live: p.kind,
          cpu: sample(p.pid).cpu - p.first.cpu,
          steadyMiB: percentile(p.rss, 0.5),
          sampledPeak: Math.max(...p.rss),
        })
      );
  for (const { child, kind, first, rows, errorBytes, failed } of samples) {
    const last = rows.at(-1);
    if (!last) throw new Error("Missing idle data");
    const cpu = last.cpu - first.cpu;
    child.kill("SIGKILL");
    await child.exited;
    const stderrBytes = await errorBytes;
    writeLine(
      JSON.stringify({
        kind,
        warmFailure: failed(),
        stderrBytes,
        seconds,
        cpu,
        percent: (100 * cpu) / seconds,
        steadyMiB: percentile(
          rows.map((r) => r.rss),
          0.5
        ),
        peakMiB: (child.resourceUsage()?.maxRSS ?? 0) / 1024 ** 2,
      })
    );
  }
} finally {
  cleanup();
}
