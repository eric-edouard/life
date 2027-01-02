import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";

import {
  mapEnvironment,
  openVoices,
  parseVoiceServer,
  readMapToken,
} from "./voices";

const table =
  "200 1 /Applications/Life.app/Contents/Helpers/life --config=/Applications/Life.app/Contents/Resources/voice-server/bunfig.toml --no-env-file --no-install /Applications/Life.app/Contents/Resources/voice-server/index.js";

test("launcher identifies only Life's launchd job, never a separate archive writer", () => {
  expect(parseVoiceServer(table).pid).toBe(200);
  expect(() =>
    parseVoiceServer(
      "200 50 /Applications/Life.app/Contents/Helpers/life --config=/Applications/Life.app/Contents/Resources/voice-server/bunfig.toml --no-env-file --no-install /Applications/Life.app/Contents/Resources/voice-server/index.js"
    )
  ).toThrow();
  expect(() =>
    parseVoiceServer("200 1 /Applications/Life.app/Contents/Helpers/life watch")
  ).toThrow();
  expect(() =>
    parseVoiceServer(
      "200 1 /usr/bin/grep /Applications/Life.app/Contents/Helpers/life --config=/Applications/Life.app/Contents/Resources/voice-server/bunfig.toml --no-env-file --no-install /Applications/Life.app/Contents/Resources/voice-server/index.js"
    )
  ).toThrow();
  expect(() =>
    parseVoiceServer(
      `${table}\n201 1 /Applications/Life.app/Contents/Helpers/life --config=/Applications/Life.app/Contents/Resources/voice-server/bunfig.toml --no-env-file --no-install /Applications/Life.app/Contents/Resources/voice-server/index.js`
    )
  ).toThrow();
});

test("hash rotation preserves unrelated multiline settings and replaces exported/duplicate map keys", () => {
  const source = `# settings\nSECRET='first\nMAP_TOKEN_HASH=inside a value\nlast'\nexport MAP_TOKEN_HASH=old\nOTHER="more\nwords"\nMAP_TOKEN_HASH='duplicate'\n`;
  const updated = mapEnvironment(source, "a".repeat(64));
  expect(updated).toContain(
    "SECRET='first\nMAP_TOKEN_HASH=inside a value\nlast'"
  );
  expect(updated).toContain('OTHER="more\nwords"');
  expect(updated).not.toContain("old");
  expect(updated).not.toContain("duplicate");
  expect(updated).toEndWith(`MAP_TOKEN_HASH='${"a".repeat(64)}'\n`);
});

test("launcher activates only a map token, waits for it, opens fragment through stdin and writes an owner-only env", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voices-launch-"));
  const file = join(dir, "server.env");
  let stopped = false;
  let authorization = "";
  let opened = "";
  let attempts = 0;
  const lsofCommands: string[][] = [];
  try {
    const launch = {
      file,
      readToken: () => Promise.resolve("test-map-bearer"),
      request: (url: string, options?: RequestInit) => {
        if (url.endsWith("/voices")) {
          return Promise.resolve(
            new Response("shell", { headers: { "Content-Type": "text/html" } })
          );
        }
        expect(stopped).toBe(true);
        expect(url).toEndWith("/speakers/map");
        expect(options?.method ?? "GET").toBe("GET");
        attempts += 1;
        authorization =
          new Headers(options?.headers).get("Authorization") ?? "";
        return Promise.resolve(
          new Response("{}", { status: [401, 403, 202][attempts - 1] ?? 202 })
        );
      },
      run: (cmd: string[], options?: { stdin?: string }) => {
        if (cmd[0] === "ps") {
          return Promise.resolve(table);
        }
        if (cmd[0] === "lsof") {
          lsofCommands.push(cmd);
          return Promise.resolve("p200\nn127.0.0.1:45678\n");
        }
        expect(cmd).toEqual(["osascript", "-"]);
        opened = options?.stdin ?? "";
        return Promise.resolve("");
      },
      stop: (pid: number) => {
        expect(pid).toBe(200);
        stopped = true;
      },
    };
    await openVoices(launch);
    expect(lsofCommands).toHaveLength(1);
    expect(lsofCommands[0]).toContain("-nP");
    const token = authorization.replace("Bearer ", "");
    expect(await readFile(file, "utf-8")).toContain(sha256Hex(token));
    expect((await stat(file)).mode % 0o1000).toBe(0o600);
    expect(opened).toContain(`/voices#token=${token}`);
    expect(opened).not.toContain("?token=");
    expect(attempts).toBe(3);
    stopped = false;
    const before = (await stat(file)).mtimeMs;
    await openVoices(launch);
    expect(stopped).toBe(false);
    expect(attempts).toBe(3);
    expect((await stat(file)).mtimeMs).toBe(before);
    // Losing the hash activates the same Keychain token once more.
    await Bun.write(file, "OTHER=value\n");
    await openVoices(launch);
    expect(stopped).toBe(true);
    expect(await readFile(file, "utf-8")).toContain(sha256Hex(token));
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("unsafe listener or old build leaves the token and process unchanged; readiness failure never opens", async () => {
  const effects = { changed: false, opened: false, stopped: false };
  const options = {
    readToken: () => Promise.resolve("test-map-bearer"),
    request: () => Promise.resolve(new Response(null, { status: 202 })),
    run: (cmd: string[]) => {
      if (cmd[0] === "ps") {
        return Promise.resolve(table);
      }
      if (cmd[0] === "lsof") {
        return Promise.resolve("n*:45678");
      }
      effects.opened = true;
      return Promise.resolve("");
    },
    stop: () => {
      effects.stopped = true;
    },
    update: () => {
      effects.changed = true;
      return Promise.resolve(true);
    },
  };
  await expect(openVoices(options)).rejects.toThrow("loopback");
  expect(effects).toEqual({ changed: false, opened: false, stopped: false });
  const run = (cmd: string[]) =>
    cmd[0] === "lsof" ? Promise.resolve("n127.0.0.1:45678") : options.run(cmd);
  await expect(openVoices({ ...options, run })).rejects.toThrow("no map");
  expect(effects).toEqual({ changed: false, opened: false, stopped: false });
});

test("Keychain mints once, keeps the bearer out of argv, and fails closed on read/write errors", async () => {
  let stored = "";
  let writes = 0;
  const run: Parameters<typeof readMapToken>[0] = (cmd, options) => {
    const result = {
      code: 0,
      killed: null,
      stderr: "",
      stdout: "",
      timedOut: false,
    };
    if (cmd[1] === "find-generic-password") {
      return Promise.resolve({
        ...result,
        code: stored ? 0 : 44,
        stdout: stored,
      });
    }
    expect(cmd).toEqual(["security", "-i"]);
    stored = options?.stdin?.trim().split(" ").at(-1) ?? "";
    writes += 1;
    return Promise.resolve(result);
  };
  const token = await readMapToken(run);
  expect(token).toHaveLength(43);
  expect(await readMapToken(run)).toBe(token);
  expect(writes).toBe(1);
  await expect(
    readMapToken(() =>
      Promise.resolve({
        code: 1,
        killed: null,
        stderr: "locked",
        stdout: "",
        timedOut: false,
      })
    )
  ).rejects.toThrow("Cannot read");
  await expect(
    readMapToken(() =>
      Promise.resolve({
        code: 44,
        killed: null,
        stderr: "",
        stdout: "",
        timedOut: false,
      })
    )
  ).rejects.toThrow("Cannot save");
});
