// The install page's server folder: the server and the local files it imports, copied out of the checkout by
// `install-phone-ota.ts` and run there under launchd, so everything it needs must travel with it.

import { rm } from "node:fs/promises";
import { join } from "node:path";

const RELATIVE_IMPORT = /^\.\/(?<name>[\w-]+)(?:\.ts)?$/u;

interface ServerFile {
  path: string;
  text: string;
}

/**
 * The install page's server and every local file it imports, by name, read from `dir` and followed through their real
 * imports: no list to forget a new file in. Anything but `node:` and `./` imports would not resolve in its folder.
 */
export const readOtaServerCode = async (
  dir: string,
  name = "ota-server.ts",
  code = new Map<string, string>()
): Promise<Map<string, string>> => {
  if (code.has(name)) {
    return code;
  }
  // Claimed before the read: two files importing a third read it once.
  code.set(name, "");
  const text = await Bun.file(join(dir, name)).text();
  code.set(name, text);
  const imports = new Bun.Transpiler({ loader: "ts" }).scanImports(text);
  const locals = imports.map(({ path }): string => {
    const local = RELATIVE_IMPORT.exec(path)?.groups?.name;
    if (local === undefined && !path.startsWith("node:")) {
      throw new Error(
        `${name} imports ${path}, which the install page's folder cannot resolve`
      );
    }
    return local === undefined ? "" : `${local}.ts`;
  });
  await Promise.all(
    locals.filter(Boolean).map((local) => readOtaServerCode(dir, local, code))
  );
  return code;
};

/** The server runs as `serve.ts`; the files it imports keep their names. */
export const servedNameOf = (name: string): string =>
  name === "ota-server.ts" ? "serve.ts" : name;

/** A folder whose server does not build is never installed (a missing import, a missing export). */
export const checkOtaServerFolder = async (dir: string): Promise<void> => {
  const built = await Bun.build({
    entrypoints: [join(dir, "serve.ts")],
    target: "bun",
    throw: false,
  });
  if (!built.success) {
    throw new Error(
      `the install page's server does not build: ${built.logs.map(String).join("; ")}`
    );
  }
};

/**
 * Replace the running server's files and restart it. On any failure the previous files go back and, when there was a
 * previous server, it restarts: then this throws a plain error, the last download still serving. Only when that one
 * cannot come back either does the error carry `OTA_RECOVERY_FAILED`, which holds the releases (`tools/release-main.sh`).
 */
export const swapServerFiles = async (
  files: ServerFile[],
  serverPaths: string[],
  job: { restart: () => Promise<boolean>; stop: () => Promise<void> }
): Promise<void> => {
  const previous = await Promise.all(
    files.map(async ({ path }) => ({
      path,
      text: (await Bun.file(path).exists())
        ? await Bun.file(path).text()
        : undefined,
    }))
  );
  const failures: unknown[] = [];
  const isStarted = async (): Promise<boolean> => {
    try {
      return await job.restart();
    } catch (error) {
      failures.push(error);
      return false;
    }
  };
  try {
    await Promise.all(files.map(({ path, text }) => Bun.write(path, text)));
    if (await isStarted()) {
      return;
    }
  } catch (error) {
    failures.push(error);
  }
  const hasPreviousServer = serverPaths.every(
    (path) => previous.find((file) => file.path === path)?.text !== undefined
  );
  try {
    await Promise.all(
      previous.map(({ path, text }) =>
        text === undefined ? rm(path, { force: true }) : Bun.write(path, text)
      )
    );
  } catch (error) {
    await job.stop().catch(() => undefined);
    throw new Error(
      "OTA_RECOVERY_FAILED: the new install page server did not start, and its previous files could not be put back",
      { cause: error }
    );
  }
  const failureSuffix = (): string => {
    const detail = failures
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .filter(Boolean)
      .join("; ");
    return detail === "" ? "" : ` (${detail})`;
  };
  if (hasPreviousServer && (await isStarted())) {
    throw new Error(
      `the new install page server did not start; the previous one is back${failureSuffix()}`,
      { cause: failures }
    );
  }
  if (!hasPreviousServer) {
    await job.stop().catch(() => undefined);
  }
  throw new Error(
    `OTA_RECOVERY_FAILED: the new install page server did not start, and no previous one answers${failureSuffix()}`,
    { cause: failures }
  );
};
