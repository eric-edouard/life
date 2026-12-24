import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { onceReleased, whileBusy } from "../../core/files";
import { releasePath, takeOwned } from "../../core/lock";
import { MACHINE_DIR, WINDOWS } from "../../core/platform";
import { matrixService } from "../../sources/matrix/matrix-service";
import { networkNamed } from "../../sources/shared/networks";
import {
  readRestartAsked,
  restartBridgeRunner,
  writeRestartRunning,
} from "../platform/bridge-restart";
import { hostPlatformFor } from "../platform/host-platform";
import { bridgeProgram, HOMESERVER_PYTHON } from "./bridge-programs";
import {
  hasBridgeFiles,
  HOMESERVER_YAML,
  isAdded,
  placeBridge,
  removeBridge,
  untilHomeserverAnswers,
} from "./bridges";
import { runBridges } from "./run-bridges";

const { BRIDGES } = matrixService;
const ASKED = join(BRIDGES, "restart.asked");
const RUNNING = join(BRIDGES, "restart.running");
const LINE = join(BRIDGES, "line");
const contained = () => true;
const NEVER_ENDS = Promise.withResolvers<number>().promise;
const STOP = new Error("the test ends the runner");

const LOCK = join(MACHINE_DIR, "bridge.lock");
const cleared = () => {
  releasePath(LOCK);
  for (const path of [
    ASKED,
    RUNNING,
    LINE,
    bridgeProgram("line"),
    HOMESERVER_PYTHON,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
};
beforeEach(() => {
  cleared();
  mkdirSync(LINE, { recursive: true });
  writeFileSync(join(LINE, "config.yaml"), "made: up\n");
});
afterEach(cleared);

test("the homeserver and each added bridge run, one that ends comes back 10 s later, and the restart is answered", async () => {
  const ran: string[] = [];
  const lines: unknown[] = [];
  const waited: number[] = [];
  const end = await runBridges("stamp-1", {
    contain: contained,
    run: ({ cmd, cwd, name }) => {
      ran.push(name);
      if (name === "line") {
        lines.push({ cmd, cwd });
        // One that can't even start counts as ended.
        return Promise.reject(new Error("no such program"));
      }
      return NEVER_ENDS;
    },
    wait: (ms) => {
      waited.push(ms);
      return waited.length === 3 ? Promise.reject(STOP) : Promise.resolve();
    },
  }).catch((error: unknown) => error);
  expect(end).toBe(STOP);
  expect(ran.toSorted()).toEqual(["line", "line", "line", "synapse"]);
  expect(lines[0]).toEqual({
    cmd: [bridgeProgram("line"), "-c", "config.yaml"],
    cwd: LINE,
  });
  expect(waited).toEqual([10_000, 10_000, 10_000]);
  expect(readFileSync(RUNNING, "utf-8")).toBe("stamp-1");
});

test("without a job of its own it starts nothing and answers no restart", async () => {
  const ran: string[] = [];
  expect(
    await runBridges("stamp-2", {
      contain: () => false,
      run: ({ name }) => {
        ran.push(name);
        return Promise.resolve(0);
      },
    })
  ).toBe(1);
  expect(ran).toEqual([]);
  expect(existsSync(RUNNING)).toBe(false);
  releasePath(LOCK);
});

test("a second runner waits for the first one's lock before it starts anything", async () => {
  mkdirSync(dirname(LOCK), { recursive: true });
  expect(takeOwned(LOCK)).not.toBeNull();
  let isStarted = false;
  const second = runBridges("stamp-3", {
    contain: () => {
      isStarted = true;
      return false;
    },
  });
  await Bun.sleep(50);
  expect(isStarted).toBe(false);
  releasePath(LOCK);
  expect(await second).toBe(1);
  expect(isStarted).toBe(true);
});

test.skipIf(WINDOWS)(
  "a made-up bridge program runs in its folder with none of Life's keys",
  async () => {
    const program = bridgeProgram("line");
    mkdirSync(dirname(program), { recursive: true });
    writeFileSync(
      program,
      '#!/bin/sh\necho "$LIFE_BRIDGE|$MADE_UP_KEY|$*" > ran.txt\nexit 3\n'
    );
    chmodSync(program, 0o755);
    process.env.MADE_UP_KEY = "a key of Life's";
    try {
      let ends = 0;
      await runBridges("stamp-4", {
        contain: contained,
        // The homeserver's missing program ends at once too.
        wait: () => {
          ends += 1;
          return ends === 2 ? Promise.reject(STOP) : NEVER_ENDS;
        },
      }).catch(() => undefined);
    } finally {
      delete process.env.MADE_UP_KEY;
    }
    expect(readFileSync(join(LINE, "ran.txt"), "utf-8")).toBe(
      "line||-c config.yaml\n"
    );
  }
);

test("removing a bridge deletes its folder only once its programs restarted without it", async () => {
  const line = networkNamed("line");
  const registration = join(LINE, "registration.yaml");
  mkdirSync(dirname(HOMESERVER_YAML), { recursive: true });
  writeFileSync(
    HOMESERVER_YAML,
    `app_service_config_files: ${JSON.stringify([registration])}\n`
  );
  writeFileSync(registration, "made: up\n");
  writeFileSync(bridgeProgram("line"), "still running");
  const seen: unknown[] = [];
  const look = () =>
    seen.push({
      isAdded: isAdded(line),
      isListed: readFileSync(HOMESERVER_YAML, "utf-8").includes("line"),
      isProgramThere: existsSync(bridgeProgram("line")),
      isRegistered: existsSync(registration),
    });
  const stopped = {
    isAdded: false,
    isListed: false,
    isProgramThere: true,
    isRegistered: false,
  };
  try {
    // Life closed: no restart, so nothing of a running program is touched, and it is removed all the same.
    await expect(
      removeBridge(line, () => {
        look();
        return Promise.reject(STOP);
      })
    ).rejects.toBe(STOP);
    look();
    // The retry finishes it: what is left of it still counts as here.
    expect(hasBridgeFiles(line)).toBe(true);
    await removeBridge(line, () => {
      look();
      return Promise.resolve();
    });
    expect(seen).toEqual([stopped, stopped, stopped]);
    expect(hasBridgeFiles(line)).toBe(false);
  } finally {
    rmSync(HOMESERVER_YAML, { force: true });
  }
});

test("Cancel ends the wait for a restart at once, as a cancel", async () => {
  const cancel = new AbortController();
  const restart = restartBridgeRunner({
    every: 5,
    ms: 60_000,
    signal: cancel.signal,
  });
  cancel.abort();
  await expect(restart).rejects.toMatchObject({ name: "AbortError" });
});

test("a file another process has open is tried again, any other failure is not", () => {
  const refusing = (code: string, times: number) => {
    let tries = 0;
    return {
      act: () => {
        tries += 1;
        if (tries <= times) {
          throw Object.assign(new Error(code), { code });
        }
      },
      tries: () => tries,
    };
  };
  const busy = refusing("EPERM", 2);
  whileBusy(busy.act);
  expect(busy.tries()).toBe(3);
  const full = refusing("ENOSPC", 1);
  expect(() => whileBusy(full.act)).toThrow("ENOSPC");
  expect(full.tries()).toBe(1);
});

test("the folder of a program still ending is tried until it lets go, for a bounded time", async () => {
  const busy = () =>
    Object.assign(new Error("EBUSY: resource busy or locked"), {
      code: "EBUSY",
    });
  let tries = 0;
  // More tries than `whileBusy` makes: a stopped bridge kept its folder longer than that on Windows.
  await onceReleased(() => {
    tries += 1;
    if (tries < 8) {
      throw busy();
    }
  });
  expect(tries).toBe(8);
  await expect(
    onceReleased(() => {
      throw busy();
    }, 1)
  ).rejects.toThrow("EBUSY");
});

test("another program on the homeserver's port is named, never taken for it", async () => {
  let status = 404;
  const other = Bun.serve({
    fetch: () => new Response("another program", { status }),
    hostname: "127.0.0.1",
    port: 0,
  });
  const url = `http://127.0.0.1:${other.port}`;
  try {
    await expect(
      untilHomeserverAnswers(undefined, { ms: 1, url })
    ).rejects.toThrow("port 8008");
    status = 200;
    await untilHomeserverAnswers(undefined, { ms: 1, url });
  } finally {
    await other.stop(true);
  }
  // Nothing there at all is no other program.
  await expect(
    untilHomeserverAnswers(undefined, { ms: 1, url })
  ).rejects.toThrow("the homeserver isn't answering");
});

test("a restart is a new stamp, done once the runner says it back", async () => {
  expect(readRestartAsked()).toBe("never");
  const restart = restartBridgeRunner({ every: 5, ms: 5000 });
  const asked = readRestartAsked();
  expect(asked).not.toBe("never");
  // An older runner's answer isn't this restart's.
  writeRestartRunning("an older one");
  expect(
    await Promise.race([restart, Bun.sleep(40).then(() => "waiting")])
  ).toBe("waiting");
  writeRestartRunning(asked ?? "");
  await restart;
});

test("a restart no runner answers says so, and stays asked for the next runner", async () => {
  await expect(restartBridgeRunner({ every: 5, ms: 30 })).rejects.toThrow(
    "Not done: Life isn't running its messaging server. Open Life and try again."
  );
  expect(readRestartAsked()).not.toBe("never");
});

test("a heal replaces an older bridge on the Mac, and on Windows only fills in a missing one", () => {
  const dir = mkdtempSync(join(tmpdir(), "bridge-place-"));
  const built = join(dir, "packaged");
  const bin = join(dir, "bridge");
  writeFileSync(built, "new");
  expect(placeBridge(built, bin, hostPlatformFor(true).bridgeFiles)).toBe(true);
  writeFileSync(bin, "old");
  expect(placeBridge(built, bin, hostPlatformFor(true).bridgeFiles)).toBe(
    false
  );
  expect(readFileSync(bin, "utf-8")).toBe("old");
  expect(placeBridge(built, bin, hostPlatformFor(false).bridgeFiles)).toBe(
    true
  );
  expect(readFileSync(bin, "utf-8")).toBe("new");
});
