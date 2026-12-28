import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { runSatelliteCli } from "../commands/satellite-command";
import type { StoredSatelliteStatus } from "../connector/satellite-status";
import {
  askSecondMac,
  handCommands,
  keepResult,
} from "../connector/second-mac";
import type { Admitted } from "../http/auth";
import { secondMacRoutes } from "../http/second-mac-routes";
import { runReadOnly, runSatelliteFiles } from "./satellite-files";
import type { SatelliteFetch } from "./satellite-store";
import {
  changeFilesSwitch,
  ensureValidAccessToken,
  readFilesAccess,
  readSatelliteConfig,
  readSatelliteToken,
  writeSatelliteConfig,
  writeSatelliteToken,
} from "./satellite-store";

const ORIGIN = "https://life.example.test";
const ON_MAC = process.platform === "darwin";

const dirs: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "files-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const signIn = (clientId: string, root: string) =>
  writeSatelliteToken(
    {
      accessToken: "synthetic",
      clientId,
      expiresAt: Date.now() + 3_600_000,
      origin: ORIGIN,
      refreshToken: "synthetic",
      status: "ok",
    },
    root
  );

/** A helper paired as `clientId`, its Files switch as given. */
const paired = (clientId: string, on = true): string => {
  const root = tmp();
  writeSatelliteConfig(
    { collectors: { photos: false, screenWords: false }, origin: ORIGIN },
    root
  );
  signIn(clientId, root);
  changeFilesSwitch({ on, paused: false }, root);
  return root;
};

const statusOf = (
  clientId: string,
  over: Partial<StoredSatelliteStatus> = {}
): StoredSatelliteStatus => ({
  clientId,
  collectors: { photos: false, screenWords: false },
  files: true,
  lastSeenAt: new Date().toISOString(),
  lastSyncedAt: null,
  missingPermissions: [],
  name: "Studio",
  paused: false,
  state: "awake",
  ...over,
});

/** The host's two routes, admitted as `clientId`, as the helper's fetch. */
const hostFor = (clientId: string): SatelliteFetch => {
  const app = new Hono<Admitted>()
    .use(async (c, next) => {
      c.set("auth", { clientId, scopes: [], token: "synthetic" });
      await next();
    })
    .route("/", secondMacRoutes());
  return (async (input: string | URL | Request, init?: RequestInit) =>
    await app.fetch(new Request(input, init))) as SatelliteFetch;
};

const run = async (command: string, stop?: string) =>
  await runReadOnly(command, tmp(), () => stop);
const outputOf = async (command: string): Promise<string> =>
  readFileSync((await run(command)).output, "utf8").trim();

describe("the Files switch", () => {
  test("only commands run on this Mac open it: the host's resume leaves a pause made here", () => {
    const root = paired("sat-switch");
    expect(readFilesAccess(root)).toEqual({ clientId: "sat-switch", on: true });
    const cfg = readSatelliteConfig(root);
    if (cfg === undefined) {
      throw new Error("no config");
    }
    // Paused here, then the host's answer resumes: `refreshConfig` rewrites `config.json` alone.
    changeFilesSwitch({ paused: true }, root);
    writeSatelliteConfig({ ...cfg, paused: true }, root);
    expect(readFilesAccess(root)).toEqual({ on: true });
    writeSatelliteConfig({ ...cfg, paused: false }, root);
    expect(readFilesAccess(root)).toEqual({ on: false });
    // The host's own pause closes it too.
    changeFilesSwitch({ paused: false }, root);
    writeSatelliteConfig({ ...cfg, paused: true }, root);
    expect(readFilesAccess(root).clientId).toBeUndefined();
  });

  test("off by default, and pairing again starts it off", async () => {
    expect(readFilesAccess(paired("sat-off", false)).on).toBe(false);
    const root = paired("sat-old");
    signIn("sat-new", root);
    expect(readFilesAccess(root)).toEqual({ on: false });
    expect(await runSatelliteCli(["enable", "nothing"], root)).toBe(2);
  });
});

test("requests side by side at expiry spend one refresh", async () => {
  const root = paired("sat-refresh");
  const token = readSatelliteToken(root);
  if (token === undefined) {
    throw new Error("no token");
  }
  writeSatelliteToken({ ...token, expiresAt: 0 }, root);
  let refreshed = 0;
  const fetchFn: SatelliteFetch = async () => {
    refreshed += 1;
    await Bun.sleep(20);
    return Response.json({
      access_token: "next",
      expires_in: 3600,
      refresh_token: "next",
    });
  };
  const all = await Promise.all(
    Array.from(
      { length: 5 },
      async () => await ensureValidAccessToken({ fetchFn, root })
    )
  );
  expect(all).toEqual(
    all.map(() => ({ accessToken: "next", state: "ok" as const }))
  );
  expect(refreshed).toBe(1);
});

describe.if(ON_MAC)("a command on this Mac", () => {
  test("reads any file and uses its own temporary folder", async () => {
    const file = join(tmp(), "note.txt");
    writeFileSync(file, "a made-up note");
    expect(await outputOf(`cat ${file}`)).toBe("a made-up note");
    expect(
      await outputOf(
        'cat <<X\nhere\nX\necho kept > "$TMPDIR/a"; cat "$TMPDIR/a"'
      )
    ).toBe("here\nkept");
    expect(await outputOf("pwd")).toBe(homedir());
  });

  test("cannot write, reach the network, signal or start anything else", async () => {
    const dir = tmp();
    const kept = join(dir, "kept.txt");
    writeFileSync(kept, "before");
    const server = Bun.serve({ fetch: () => new Response("in"), port: 0 });
    const other = Bun.spawn(["sleep", "30"]);
    try {
      for (const command of [
        `echo after > ${kept}`,
        `rm ${kept}`,
        `mkdir ${join(dir, "new")}`,
        `curl -sS -m 3 http://127.0.0.1:${server.port}`,
        `kill ${other.pid}`,
        "osascript -e 'tell application \"Finder\" to get name of startup disk'",
        "open -a TextEdit",
        "echo x | pbcopy",
        "defaults write life.example.test a 1",
      ]) {
        const { exitCode } = await run(command);
        expect({ command, isRefused: exitCode !== 0 }).toEqual({
          command,
          isRefused: true,
        });
      }
      expect(readFileSync(kept, "utf8")).toBe("before");
      expect(readdirSync(dir)).toEqual(["kept.txt"]);
      expect(other.exitCode).toBeNull();
    } finally {
      other.kill();
      await server.stop(true);
    }
  });

  test("never sees the helper's own environment", async () => {
    process.env.LIFE_TEST_SECRET = "synthetic";
    try {
      expect(await outputOf("env")).not.toContain("LIFE_TEST_SECRET");
    } finally {
      delete process.env.LIFE_TEST_SECRET;
    }
  });

  test("ends with everything it started, and at once when told to stop", async () => {
    const seconds = `6${Math.floor(Math.random() * 1e6)}`;
    await run(`sleep ${seconds} & sleep 0.1`);
    const { errors, exitCode } = await run(
      `sleep ${seconds} & sleep ${seconds}`,
      "a made-up reason."
    );
    expect(exitCode).not.toBe(0);
    expect(errors).toContain("Stopped: a made-up reason.");
    await Bun.sleep(100);
    expect(Bun.spawnSync(["pgrep", "-f", `sleep ${seconds}`]).exitCode).toBe(1);
  });
});

describe.if(ON_MAC)("from an agent's ask to its file", () => {
  /** Runs `ask` while a helper with `root` is up, then ends the helper. */
  const during = async <T>(
    clientId: string,
    root: string,
    ask: () => Promise<T>,
    opts: { fetchFn?: SatelliteFetch; readFree?: () => Promise<number> } = {}
  ): Promise<T> => {
    const ac = new AbortController();
    const loop = runSatelliteFiles(ac.signal, {
      fetchFn: hostFor(clientId),
      root,
      ...opts,
    });
    try {
      await Bun.sleep(100);
      return await ask();
    } finally {
      ac.abort();
      await loop;
    }
  };

  test("a file of several megabytes arrives byte for byte, a short one as text", async () => {
    const id = "sat-end-to-end";
    const root = paired(id);
    const file = join(tmp(), "scan.bin");
    const bytes = crypto.getRandomValues(new Uint8Array(65_536));
    writeFileSync(file, Buffer.concat(Array.from({ length: 64 }, () => bytes)));
    const known = [statusOf(id)];
    await during(id, root, async () => {
      const big = await askSecondMac({ command: `cat ${file}` }, { known });
      expect(big).toMatchObject({ bytes: 4_194_304, exitCode: 0 });
      expect(big.text).toBeUndefined();
      expect(readFileSync(String(big.output)).equals(readFileSync(file))).toBe(
        true
      );
      expect(
        await askSecondMac(
          { command: "echo found; echo why >&2; exit 3" },
          { known }
        )
      ).toMatchObject({
        computer: "Studio",
        errors: "why\n",
        exitCode: 3,
        text: "found\n",
      });
    });
  });

  test("a long one answers with its id, then its result", async () => {
    const id = "sat-long";
    await during(id, paired(id), async () => {
      const first = await askSecondMac(
        { command: "sleep 1; echo done" },
        { holdMs: 200, known: [statusOf(id)] }
      );
      expect(first).toMatchObject({ isAnswering: true });
      expect(await askSecondMac({ wait: String(first.running) })).toMatchObject(
        { text: "done\n" }
      );
    });
  });

  test("turned off, it stops what runs and sends nothing", async () => {
    const id = "sat-closed";
    const root = paired(id);
    await during(id, root, async () => {
      const first = await askSecondMac(
        { command: "sleep 1; echo late" },
        { holdMs: 300, known: [statusOf(id)] }
      );
      changeFilesSwitch({ on: false }, root);
      expect(
        await askSecondMac({ wait: String(first.running) }, { holdMs: 2500 })
      ).toMatchObject({ running: first.running });
    });
  });

  test("turned off, it ends an upload already under way", async () => {
    const id = "sat-upload";
    const root = paired(id);
    const host = hostFor(id);
    const upload = { hasBegun: false, isEnded: false };
    const fetchFn: SatelliteFetch = async (input, init) => {
      if (init?.method !== "POST") {
        return await host(input, init);
      }
      upload.hasBegun = true;
      return await new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          upload.isEnded = true;
          reject(new Error("ended"));
        });
      });
    };
    await during(
      id,
      root,
      async () => {
        await askSecondMac(
          { command: "echo big" },
          { holdMs: 1000, known: [statusOf(id)] }
        );
        expect(upload).toEqual({ hasBegun: true, isEnded: false });
        changeFilesSwitch({ on: false }, root);
        await Bun.sleep(1300);
        expect(upload.isEnded).toBe(true);
      },
      { fetchFn }
    );
  });

  test("turned off while a command is arriving, it never starts it", async () => {
    const id = "sat-arriving";
    const root = paired(id);
    let handed = 0;
    const fetchFn: SatelliteFetch = async () => {
      handed += 1;
      const body = new ReadableStream({
        start: async (stream) => {
          await Bun.sleep(50);
          changeFilesSwitch({ on: false }, root);
          stream.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ commands: [{ command: "true", id: "late" }] })
            )
          );
          stream.close();
        },
      });
      return await Promise.resolve(new Response(body));
    };
    const spawn = spyOn(Bun, "spawn");
    try {
      await during(id, root, async () => await Bun.sleep(300), { fetchFn });
      expect(handed).toBe(1);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });

  test("a failed check of this Mac's free space ends the command", async () => {
    const id = "sat-unread";
    const answer = await during(
      id,
      paired(id),
      async () =>
        await askSecondMac({ command: "sleep 20" }, { known: [statusOf(id)] }),
      {
        readFree: async () =>
          await Promise.reject(new Error("a made-up failure")),
      }
    );
    expect(String(answer.errors)).toContain("its checks failed");
  });

  test("a Mac almost full stops the command and says so", async () => {
    const id = "sat-full";
    const answer = await during(
      id,
      paired(id),
      async () =>
        await askSecondMac({ command: "sleep 20" }, { known: [statusOf(id)] }),
      { readFree: async () => await Promise.resolve(1e9) }
    );
    expect(String(answer.errors)).toContain("under 5 GB free");
  });
});

describe("the host's queue", () => {
  const body = () => new Response("x").body;
  const header = Buffer.from(
    JSON.stringify({ errors: "", exitCode: 0 })
  ).toString("base64url");
  const reasonOf = async (ask: Promise<unknown>): Promise<string> => {
    try {
      await ask;
      return "answered";
    } catch (e) {
      return (e as Error).message;
    }
  };

  test("says why no second Mac answers", async () => {
    const command = "true";
    const reasonFor = async (
      known: StoredSatelliteStatus[],
      computer?: string
    ) => await reasonOf(askSecondMac({ command, computer }, { known }));
    expect(await reasonFor([])).toContain("no second Mac is connected");
    expect(
      await reasonFor([statusOf("sat-a", { files: undefined })])
    ).toContain("Files is off there");
    expect(
      await reasonFor([statusOf("sat-b", { state: "sleeping" })])
    ).toContain("asleep");
    expect(await reasonFor([statusOf("sat-c")], "Attic")).toContain(
      "no second Mac is called Attic"
    );
    expect(await reasonOf(askSecondMac({ wait: "gone" }))).toContain(
      "Run it again"
    );
  });

  test("takes a result once, whole, and only from the Mac it was handed to", async () => {
    await handCommands("sat-one", [], { holdMs: 0 });
    const asked = askSecondMac(
      { command: "true" },
      { known: [statusOf("sat-one")] }
    );
    const { commands } = await handCommands("sat-one", []);
    const id = commands[0]?.id ?? "";
    const keep = async (clientId: string, length: number, said = header) =>
      await keepResult(clientId, id, { body: body(), header: said, length });
    expect(await keep("sat-two", 1)).toBeDefined();
    expect(await keep("sat-one", 2)).toBe("cut");
    expect(await keep("sat-one", 1, "?")).toBe("not a result");
    expect(await keep("sat-one", 1)).toBeUndefined();
    expect(await asked).toMatchObject({ bytes: 1, text: "x" });
    expect(await keep("sat-one", 1)).toBeDefined();
  });

  test("two results sent at once: one is taken, the other refused", async () => {
    await handCommands("sat-twice", [], { holdMs: 0 });
    const asked = askSecondMac(
      { command: "true" },
      { known: [statusOf("sat-twice")] }
    );
    const { commands } = await handCommands("sat-twice", []);
    const id = commands[0]?.id ?? "";
    const kept = await Promise.all(
      Array.from(
        { length: 8 },
        async () =>
          await keepResult("sat-twice", id, {
            body: body(),
            header,
            length: 1,
          })
      )
    );
    expect(kept.filter((error) => error === undefined)).toHaveLength(1);
    expect(await asked).toMatchObject({ bytes: 1, text: "x" });
  });

  test("a command its helper no longer has is told as lost", async () => {
    await handCommands("sat-lost", [], { holdMs: 0 });
    const asked = reasonOf(
      askSecondMac({ command: "true" }, { known: [statusOf("sat-lost")] })
    );
    await handCommands("sat-lost", []);
    await handCommands("sat-lost", [], { holdMs: 0 });
    expect(await asked).toContain("lost this command");
  });

  test("two that listen need a name", async () => {
    await handCommands("sat-x", [], { holdMs: 0 });
    await handCommands("sat-y", [], { holdMs: 0 });
    expect(
      await reasonOf(
        askSecondMac(
          { command: "true" },
          { known: [statusOf("sat-x"), statusOf("sat-y", { name: "Attic" })] }
        )
      )
    ).toContain("Studio, Attic");
  });
});
