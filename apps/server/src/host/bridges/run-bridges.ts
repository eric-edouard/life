import { existsSync } from "node:fs";
import { join } from "node:path";

import { cliEnv } from "../../core/cli-env";
import { SECOND } from "../../core/clock";
import { onceReleased } from "../../core/files";
import { hold } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { bundledBridge } from "../../core/platform";
import { matrixService } from "../../sources/matrix/matrix-service";
import { NETWORKS } from "../../sources/shared/networks";
import {
  readRestartAsked,
  writeRestartRunning,
} from "../platform/bridge-restart";
import { hostPlatform } from "../platform/host-platform";
import {
  bridgeProgram,
  HOMESERVER_ENV,
  HOMESERVER_PYTHON,
} from "./bridge-programs";
import { isAdded, syncBundledBridge } from "./bridges";

// `life bridge run`, a child of the Windows supervisor: the twin of the Mac's one job (`RUN_BRIDGES`). It runs the
// homeserver and every added bridge, each started again 10 s after it ends.

const { BRIDGES } = matrixService;
const AGAIN_MS = 10 * SECOND;
const RELEASE_MS = 5 * SECOND;

/** One program it keeps running. */
interface Program {
  cmd: string[];
  cwd: string;
  env: Record<string, string>;
  name: string;
}

/** The homeserver and every added bridge, with the Mac job's arguments and names. */
const programsNow = (): Program[] => [
  {
    cmd: [
      HOMESERVER_PYTHON,
      "-m",
      "synapse.app.homeserver",
      "-c",
      "homeserver.yaml",
    ],
    cwd: join(BRIDGES, "synapse"),
    // Its version given, Synapse never asks git for one (`BRIDGES_JOB`).
    env: {
      ...HOMESERVER_ENV,
      LIFE_BRIDGE: "synapse",
      SYNAPSE_VERSION_STRING: "life",
    },
    name: "synapse",
  },
  ...NETWORKS.filter(isAdded).map((n) => ({
    cmd: [bridgeProgram(n.name), "-c", "config.yaml"],
    cwd: join(BRIDGES, n.name),
    env: { LIFE_BRIDGE: n.name },
    name: n.name,
  })),
];

/**
 * Each added bridge as this version of Life carries it. After an update the old one may only just have ended, so Windows
 * gets a moment to let go of it; one it still holds then (a scanner reads it) stays as it is until the next start.
 */
const copyPackagedBridges = () =>
  Promise.all(
    NETWORKS.filter(isAdded).map(async ({ name }) => {
      const built = bundledBridge(name);
      try {
        if (built !== undefined && existsSync(built)) {
          await onceReleased(() => {
            syncBundledBridge(built, bridgeProgram(name));
          }, RELEASE_MS);
        }
      } catch (error) {
        log("run.error", {
          ...errorOf(error),
          network: name,
          step: "bridge.copy",
        });
      }
    })
  );

/** Runs one program to its end. Its output is its own capped log's; only its errors reach the runner's log. */
const runProgram = ({ cmd, cwd, env }: Program): Promise<number> =>
  Bun.spawn(cmd, {
    cwd,
    // Life's keys are in this process's environment: a bridge gets the plain ones alone, as under launchd.
    env: { ...cliEnv(), ...env },
    stderr: "inherit",
    stdin: "ignore",
    stdout: "ignore",
    windowsHide: true,
  }).exited;

/**
 * The runner, until it is killed. Never two sets: the supervisor's job ends children only with the supervisor, so a
 * runner that crashed would leave its programs beside the next one's. It waits for the one before it, then puts itself
 * in a job of its own that ends what it started with it, and starts nothing without one.
 */
export async function runBridges(
  stamp = readRestartAsked(),
  {
    contain = hostPlatform.containChildren,
    run = runProgram,
    wait = (ms: number) => Bun.sleep(ms),
  }: {
    contain?: () => boolean;
    run?: (program: Program) => Promise<number>;
    wait?: (ms: number) => Promise<unknown>;
  } = {}
): Promise<number> {
  await hold("bridge", undefined, SECOND);
  if (!contain()) {
    log("run.error", {
      error: "No job object of its own, so nothing was started",
      step: "bridge.run",
    });
    return 1;
  }
  await copyPackagedBridges();
  const running = programsNow().map(async (program) => {
    for (;;) {
      const end = await Promise.try(() => run(program)).catch(
        (error: unknown) => errorOf(error).error
      );
      log("run.error", {
        error: `Ended (${end}), started again in 10 s`,
        network: program.name,
        step: "bridge.run",
      });
      await wait(AGAIN_MS);
    }
  });
  if (stamp !== undefined) {
    writeRestartRunning(stamp);
  }
  await Promise.all(running);
  return 0;
}
