import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execOk, untilAnswers } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

import { parseScriptArgs } from "../shared/script-cli";

// Every messaging bridge of an installed or packaged Life, on Windows and with made-up data: Defender finds nothing in
// it, it starts with only Windows' own folders on its PATH, listens on 127.0.0.1 alone, and starts again after a kill.
// A stand-in homeserver answers it. Usage: `bun scripts/packaging/check-windows-bridges.ts <folder of the bridges>`.

const {
  positionals: [bridges],
} = parseScriptArgs({ allowPositionals: true });
if (!bridges) {
  throw new Error(
    "usage: bun scripts/packaging/check-windows-bridges.ts <folder of the bridges>"
  );
}
const SYSTEM = process.env.SystemRoot ?? "C:\\Windows";
const FIRST_PORT = 29_500;
const SERVER = "made-up.local";

await execOk(
  [
    join(
      process.env.ProgramFiles ?? "C:\\Program Files",
      "Windows Defender",
      "MpCmdRun.exe"
    ),
    ...["-Scan", "-ScanType", "3", "-File", bridges, "-DisableRemediation"],
  ],
  { timeout: 300_000 }
);
console.log("Defender: nothing found in the bridges");

const homeserver = Bun.serve({
  fetch: (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/versions")) {
      return Response.json({ versions: ["v1.1", "v1.4", "v1.11", "v1.13"] });
    }
    if (pathname.endsWith("/whoami")) {
      const as = new URL(request.url).searchParams.get("user_id");
      return Response.json({ user_id: as ?? `@bot:${SERVER}` });
    }
    return Response.json(
      pathname.endsWith("/ping") ? { duration_ms: 1 } : {}
    );
  },
  hostname: "127.0.0.1",
  port: 0,
});

/** The addresses the process `pid` listens on. */
const listensOn = async (pid: number) =>
  (
    await execOk(
      [
        join(SYSTEM, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        ...["-NoProfile", "-NonInteractive", "-Command"],
        `(Get-NetTCPConnection -State Listen -OwningProcess ${pid}).LocalAddress`,
      ],
      { timeout: 60_000 }
    )
  )
    .split(/\r?\n/u)
    .filter(Boolean);

async function check(name: string, port: number, root: string) {
  const bin = join(bridges as string, `${name}.exe`);
  const cwd = join(root, name);
  await mkdir(cwd);
  const env = {
    LOCALAPPDATA: cwd,
    PATH: `${join(SYSTEM, "System32")};${SYSTEM}`,
    SystemRoot: SYSTEM,
    TEMP: cwd,
    TMP: cwd,
    USERPROFILE: cwd,
  };
  const run = (...args: string[]) =>
    execOk([bin, ...args], { cwd, env, timeout: 60_000 });
  await run("-c", "example.yaml", "-e");
  const config = Bun.YAML.parse(
    await Bun.file(join(cwd, "example.yaml")).text()
  ) as Record<string, Record<string, unknown>>;
  await Bun.write(
    join(cwd, "config.yaml"),
    JSON.stringify({
      ...config,
      appservice: {
        ...config.appservice,
        address: `http://127.0.0.1:${port}`,
        port,
      },
      bridge: {
        ...config.bridge,
        permissions: { [`@owner:${SERVER}`]: "admin" },
      },
      database: {
        ...config.database,
        type: "sqlite3-fk-wal",
        uri: "file:bridge.db?_txlock=immediate",
      },
      homeserver: {
        ...config.homeserver,
        address: homeserver.url.origin,
        domain: SERVER,
      },
      ...(name === "telegram"
        ? {
            network: { ...config.network, api_hash: "made-up", api_id: 12_345 },
          }
        : {}),
    })
  );
  await run("-g", "-c", "config.yaml", "-r", "registration.yaml");
  for (const time of ["first", "second"]) {
    const child = Bun.spawn([bin, "-c", "config.yaml"], {
      cwd,
      env,
      stderr: "inherit",
      stdin: "ignore",
      stdout: Bun.file(join(cwd, `${time}.log`)),
      windowsHide: true,
    });
    try {
      await untilAnswers(
        async () =>
          child.exitCode === null &&
          (await fetch(`http://127.0.0.1:${port}/_matrix/mau/live`)).ok
            ? true
            : undefined,
        `${name}, started for the ${time} time,`,
        60_000,
        250
      );
      const addresses = await listensOn(child.pid);
      if (
        addresses.length === 0 ||
        addresses.some((address) => address !== "127.0.0.1")
      ) {
        throw new Error(`${name} listens on ${addresses.join(", ")}`);
      }
    } catch (error) {
      console.error(await Bun.file(join(cwd, `${time}.log`)).text());
      throw error;
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  }
  console.log(`${name}: starts twice, listens on 127.0.0.1 only`);
}

const root = await mkdtemp(join(tmpdir(), "life bridges "));
try {
  const outcomes = await Promise.allSettled(
    NETWORKS.map((n, i) => check(n.name, FIRST_PORT + i, root))
  );
  const failures = outcomes.flatMap((o) =>
    o.status === "rejected" ? [o.reason] : []
  );
  if (failures.length > 0) {
    throw new AggregateError(failures, failures.map(String).join("\n"));
  }
} finally {
  await homeserver.stop(true);
  await rm(root, { force: true, maxRetries: 10, recursive: true });
}
