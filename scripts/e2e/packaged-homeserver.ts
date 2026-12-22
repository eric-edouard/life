import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The bridges' homeserver installs from a built Life.app on a Mac without Apple's Command Line Tools, then answers:
// Life's own install steps (`homeserverInstallStepsOf`) and hardened config, with the app's uv, an empty home and the
// developer tools hidden (`DEVELOPER_DIR`, macOS's own PATH). It needs the network (uv's Python, PyPI). Everything is
// in a temporary folder, on a free port: Life's running homeserver and its launchd job are never touched.
// Usage: `bun scripts/e2e/packaged-homeserver.ts <Life.app>`

const app = Bun.argv[2];
if (app === undefined) {
  throw new Error("usage: bun scripts/e2e/packaged-homeserver.ts <Life.app>");
}
const contents = resolve(app, "Contents");
const root = mkdtempSync(join(tmpdir(), "life-homeserver-"));
const clean = {
  DEVELOPER_DIR: "/var/empty",
  HOME: join(root, "home"),
  PATH: `${join(contents, "Helpers")}:/usr/bin:/bin`,
  TMPDIR: root,
};
mkdirSync(clean.HOME);
// Set before Life's modules load: they read their folders once.
Object.assign(process.env, clean, {
  LIFE_CODE_DIR: join(contents, "Resources", "life"),
  LIFE_MACHINE_DIR: join(root, "machine"),
  LIFE_OWNER_DATA_DIR: join(root, "data"),
  LIFE_STATE_DIR: join(root, "state"),
});

let server: Bun.Subprocess | undefined;
try {
  const {
    generateHardenedHomeserverConfig,
    HOMESERVER_YAML,
    homeserverInstallStepsOf,
    runInstallStep,
  } = await import("../../apps/server/src/host/messaging/bridges");
  const { untilAnswers } = await import("../../apps/server/src/core/proc");
  const dir = dirname(HOMESERVER_YAML);
  if (!dir.startsWith(root)) {
    throw new Error(`refusing to install into ${dir}`);
  }
  mkdirSync(dir, { recursive: true });
  const { pip, venv } = homeserverInstallStepsOf(false, clean);
  if (venv) {
    await runInstallStep(venv, dir);
  }
  await runInstallStep(pip, dir);
  await generateHardenedHomeserverConfig();

  const free = Bun.serve({ fetch: () => new Response(), port: 0 });
  const { port } = free;
  await free.stop(true);
  const config = readFileSync(HOMESERVER_YAML, "utf-8");
  const moved = config.replace("port: 8008", `port: ${port}`);
  if (moved === config) {
    throw new Error("the homeserver's config names no port 8008");
  }
  writeFileSync(HOMESERVER_YAML, moved);
  server = Bun.spawn(
    [
      join(dir, ".venv", "bin", "python"),
      ...["-m", "synapse.app.homeserver", "-c", "homeserver.yaml"],
    ],
    {
      cwd: dir,
      env: { ...clean, SYNAPSE_VERSION_STRING: "life" },
      stderr: "inherit",
      stdout: "inherit",
    }
  );
  const versions = await untilAnswers(
    () =>
      fetch(`http://127.0.0.1:${port}/_matrix/client/versions`).then((r) =>
        r.text()
      ),
    "the homeserver"
  );
  process.stdout.write(
    `homeserver installed without developer tools, answering: ${versions.slice(0, 120)}
`
  );
} finally {
  server?.kill();
  await server?.exited;
  rmSync(root, { force: true, recursive: true });
}
