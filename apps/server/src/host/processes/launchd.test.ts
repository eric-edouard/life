import { expect, spyOn, test } from "bun:test";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as files from "../../core/files";
import {
  isKeptAs,
  keepRunning,
  isUnloaded,
  MAC_JOBS,
  mayChangeJobs,
  onLiveJobs,
  plistOf,
  reloadJob,
  stopJob,
} from "../platform/launchd-mac";

test("launchd-plist-preserves-schedule-and-identities", (): void => {
  const persistent = plistOf(
    { label: "com.example.ota", output: "/tmp/ota.log" },
    "/tmp/a&b",
    ["bun", "run", "/tmp/<serve>.ts"]
  );
  expect(persistent.path).toEndWith("/com.example.ota.plist");
  expect(persistent.text).toContain("<string>com.example.ota</string>");
  expect(persistent.text).toContain("<string>/tmp/ota.log</string>");
  expect(persistent.text).toContain("/tmp/a&amp;b");
  expect(persistent.text).toContain("/tmp/&lt;serve&gt;.ts");
  expect(persistent.text).toContain("<key>KeepAlive</key><true/>");
  expect(persistent.text).toContain("<key>RunAtLoad</key><true/>");
  expect(persistent.text).not.toContain("StartCalendarInterval");
  const scheduled = plistOf(
    { label: "com.example.nightly", output: "/tmp/agent.log" },
    "/tmp/repo",
    ["bun", "nightly.ts"],
    {
      calendar: { hour: 3, minute: 30 },
    }
  );
  expect(scheduled.text).toContain("<key>Hour</key><integer>3</integer>");
  expect(scheduled.text).toContain("<key>Minute</key><integer>30</integer>");
  expect(scheduled.text).toContain("/tmp/agent.log");
  for (const key of ["RunAtLoad", "KeepAlive", "ThrottleInterval"]) {
    expect(scheduled.text).not.toContain(key);
  }
  expect(plistOf("test", "/tmp", ["bun"]).path).toEndWith(
    "/com.ericedouard.life.test.plist"
  );
});

test("the voice jobs he waits on are interactive, the rest are not", (): void => {
  const interactive = "<key>ProcessType</key><string>Interactive</string>";
  for (const job of ["voice-server", "voice-identity"]) {
    expect(plistOf(job, "/tmp", ["life"]).text).toContain(interactive);
  }
  for (const job of ["voice-embedder", "bridges"]) {
    expect(plistOf(job, "/tmp", ["life"]).text).not.toContain("ProcessType");
  }
});

// 30 Dec 2026: each daily voice backup timed out in `restic check`, refused the packs iCloud had evicted.
test("voice's backup may download evicted files, the other jobs may not", (): void => {
  const downloads = "<key>MaterializeDatalessFiles</key><true/>";
  expect(plistOf("voice-server", "/tmp", ["life"]).text).toContain(downloads);
  for (const job of ["voice-identity", "voice-embedder", "bridges"]) {
    expect(plistOf(job, "/tmp", ["life"]).text).not.toContain(downloads);
  }
});

// 29 Dec 2026: a helper's collector stayed down for a minute after its update, loaded while the old one was still going.
test("launchd-reload: a job is loaded again only once the one before is gone", async () => {
  const calls: string[] = [];
  const answer = (cmd: string[]) => {
    calls.push(cmd[1] ?? "");
    // The old job is still there at the first look, gone at the second.
    const isGone = calls.filter((call) => call === "print").length === 2;
    const code = cmd[1] === "print" && isGone ? 113 : 0;
    return { code, killed: null, stderr: "", stdout: "", timedOut: false };
  };
  await reloadJob("com.example.job", "/tmp/com.example.job.plist", {
    exec: (cmd) => Promise.resolve(answer(cmd)),
    execOk: (cmd) => Promise.resolve(answer(cmd).stdout),
  });
  expect(calls).toEqual(["bootout", "print", "print", "enable", "bootstrap"]);
});

test("voice refresh never publishes a new build over a still loaded worker and retries interrupted bootstrap", async () => {
  const job = "voice-server";
  const dir = "/tmp";
  const old = ["--build=old"];
  const next = ["--build=new"];
  const { path, text } = plistOf(job, dir, old);
  let loaded = false;
  let fault = "";
  const lookupCodes: number[] = [];
  let duringStop = "";
  let stops = 0;
  const run = {
    exec: (cmd: string[]) => {
      if (cmd[1] === "bootout") stops++;
      if (cmd[1] === "bootout" && fault === "stop")
        return Promise.reject(new Error("stop failed"));
      const lookup = cmd[1] === "print" ? lookupCodes.shift() : undefined;
      if (cmd[1] === "print") {
        if (lookup !== undefined) {
          // A failed lookup does not prove that the loaded worker stopped.
          duringStop = readFileSync(path, "utf8");
        } else loaded = false;
      }
      return Promise.resolve({
        code: lookup ?? (loaded ? 0 : 113),
        killed: null,
        stderr: "",
        stdout: "",
        timedOut: false,
      });
    },
    execOk: (cmd: string[]) => {
      if (cmd[1] === "bootstrap") {
        if (loaded) return Promise.reject(new Error("old job still loaded"));
        if (fault === "start") return Promise.reject(new Error("start failed"));
        loaded = true;
      }
      return Promise.resolve("");
    },
  };
  const current = () => isKeptAs(job, dir, next, () => Promise.resolve(loaded));
  try {
    await keepRunning(job, dir, old, run);
    const stage = spyOn(files, "stageBeside").mockRejectedValueOnce(
      new Error("staging failed")
    );
    try {
      await expect(keepRunning(job, dir, next, run)).rejects.toThrow(
        "staging failed"
      );
      expect(stops).toBe(1);
    } finally {
      stage.mockRestore();
    }
    fault = "stop";
    await expect(keepRunning(job, dir, next, run)).rejects.toThrow(
      "stop failed"
    );
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(await current()).toBe(false);
    fault = "start";
    lookupCodes.push(0, 1);
    await expect(keepRunning(job, dir, next, run)).rejects.toThrow(
      "start failed"
    );
    expect(duringStop).toBe(text);
    expect(readFileSync(path, "utf8")).toBe(plistOf(job, dir, next).text);
    expect(await current()).toBe(false);
    fault = "";
    await keepRunning(job, dir, next, run);
    expect(await current()).toBe(true);
  } finally {
    rmSync(path, { force: true });
  }
});

// A slow removal used to end the restart there: nothing ran until the next login.
test("launchd-reload-slow-removal: a job whose removal fails is still started", async () => {
  const calls: string[] = [];
  await reloadJob("com.example.job", "/tmp/com.example.job.plist", {
    exec: (cmd) => {
      calls.push(cmd[1] ?? "");
      return Promise.reject(new Error("no answer"));
    },
    execOk: (cmd) => {
      calls.push(cmd[1] ?? "");
      return Promise.resolve("");
    },
  });
  expect(calls).toEqual(["bootout", "enable", "bootstrap"]);
});

test("launchd-stop-unknown: a look at launchd that times out or never ran is no proof the job is gone", async () => {
  const quiet = { killed: null, stderr: "", stdout: "", timedOut: false };
  const looks = [
    { ...quiet, code: 143, killed: "SIGTERM" as const, timedOut: true },
    { ...quiet, code: -1 },
    { ...quiet, code: 113 },
  ];
  await stopJob("com.example.job", (cmd) =>
    Promise.resolve(
      cmd[1] === "print"
        ? (looks.shift() ?? { ...quiet, code: 0 })
        : { ...quiet, code: 0 }
    )
  );
  expect(looks).toEqual([]);
});

// 22 Dec 2026: a test run from a checkout rewrote voice's live jobs, 17 minutes with no voice server. 29 Dec 2026: another
// stopped the live bridges, and his WhatsApp Send was refused.
test("live-jobs-stopped-by-a-test: only Life.app's helper changes the real jobs", async () => {
  const acted: string[] = [];
  const act = (job: string) => {
    acted.push(job);
    return Promise.resolve();
  };
  await expect(onLiveJobs(act, () => false)("bridges")).rejects.toThrow(
    /would change the Life running on this Mac/
  );
  expect(acted).toEqual([]);
  await onLiveJobs(act, () => true)("bridges");
  expect(acted).toEqual(["bridges"]);
  // This very run is no helper: refused by default.
  expect(mayChangeJobs()).toBe(false);
});

test("live-jobs-stopped-by-a-test: a checkout's command is refused on the app's own state too", () => {
  const home = mkdtempSync(join(tmpdir(), "life-guard-"));
  const state = join(home, "Library", "Application Support", "Life", "state");
  try {
    const { stderr, stdout } = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `const { MAC_JOBS } = await import(${JSON.stringify(join(import.meta.dir, "../platform/launchd-mac.ts"))});
        await MAC_JOBS.stopRunning("made-up-guard-check").then(() => console.log("stopped"), (e) => console.log(e.message));`,
      ],
      {
        // Neither a test nor the live state: a home of its own, and a job that exists nowhere.
        env: {
          HOME: home,
          LIFE_OWNER_DATA_DIR: join(home, "data"),
          LIFE_STATE_DIR: state,
          PATH: process.env.PATH,
        },
        timeout: 20_000,
      }
    );
    expect(`${stdout.toString()}${stderr.toString()}`).toContain(
      "this would change the Life running on this Mac"
    );
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("live-jobs-stopped-by-a-test: the jobs every caller uses are guarded, before a plist is written", async () => {
  // A made-up job: with the guard broken, no real one is touched.
  const job = "made-up-guard-check";
  const refused = /would change the Life running on this Mac/;
  await expect(MAC_JOBS.keepRunning(job, "/tmp", ["true"])).rejects.toThrow(
    refused
  );
  await expect(MAC_JOBS.stopRunning(job)).rejects.toThrow(refused);
  await expect(
    MAC_JOBS.reloadJob(`com.example.${job}`, "/tmp/none.plist")
  ).rejects.toThrow(refused);
  expect(existsSync(plistOf(job, "", []).path)).toBe(false);
  // The raw calls the release tools use reach no real launchctl in a test either.
  await expect(stopJob(`com.example.${job}`)).rejects.toThrow(
    /never runs the real launchctl/
  );
});

test("launchd-unloaded: only launchd's own not-found says a job is gone", async () => {
  const seen = { killed: null, stderr: "", stdout: "", timedOut: false };
  const isGone = (r: { code: number; killed?: "SIGTERM"; timedOut?: true }) =>
    isUnloaded("example", () => Promise.resolve({ ...seen, ...r }));
  expect(await isGone({ code: 113 })).toBe(true);
  expect(await isGone({ code: 0 })).toBe(false);
  expect(await isGone({ code: -1 })).toBe(false);
  expect(await isGone({ code: 143, killed: "SIGTERM", timedOut: true })).toBe(
    false
  );
});
