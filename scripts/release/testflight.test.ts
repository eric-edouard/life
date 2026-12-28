import { describe, expect, test as it } from "bun:test";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { uploadToPilots } from "./testflight";
import {
  pickPinnedBuildNumber,
  readTestFlightState,
  pinnedBuildNumberOf,
  reconcileBuildOnAsc,
  sanitizeTestFlightNotes,
  writeTestFlightState,
} from "./testflight-state";

const executable = 0o700;
const REPO_ROOT = join(import.meta.dir, "../..");

const stub = async (cwd: string, name: string, code: string): Promise<void> => {
  const file = join(cwd, name);
  await writeFile(file, `#!/bin/sh\nset -eu\n${code}\n`);
  await chmod(file, executable);
};

const fakeAscScript = `
case "$1 $2" in
  'apps list')
    echo '{"data":[{"id":"app-1","attributes":{"name":"Life"}}]}'
    ;;
  'testflight groups')
    if [ "$3" = "links" ]; then
      if [ "\${ASC_IN_GROUP:-yes}" = "yes" ] && [ -f "$HOME/published-build" ]; then
        echo '{"data":[{"id":"build-1"}]}'
      elif [ "\${ASC_RECONCILE_MODE:-}" = "confirmed" ]; then
        echo '{"data":[{"id":"build-1"}]}'
      else
        echo '{"data":[]}'
      fi
    else
      case "\${GROUP_MODE:-pilots}" in
        pilots) echo '{"data":[{"id":"grp-pilots","attributes":{"name":"Pilots","isInternalGroup":true}}]}' ;;
        other) echo '{"data":[{"id":"grp-other","attributes":{"name":"Example","isInternalGroup":true}}]}' ;;
        external) echo '{"data":[{"id":"grp-ext","attributes":{"name":"Pilots","isInternalGroup":false}}]}' ;;
      esac
    fi
    ;;
  'builds list')
    if [ -f "$HOME/published-build" ]; then
      b=$(cat "$HOME/published-build")
      echo "{\\"data\\":[{\\"id\\":\\"build-1\\",\\"attributes\\":{\\"version\\":\\"$b\\",\\"processingState\\":\\"\${ASC_BUILD_STATE:-VALID}\\",\\"expired\\":false}}]}"
    elif [ "\${ASC_RECONCILE_MODE:-}" = "confirmed" ]; then
      echo '{"data":[{"id":"build-1","attributes":{"version":"20261220.1200","processingState":"VALID","expired":false}}]}'
    elif [ "\${ASC_RECONCILE_MODE:-}" = "processing" ]; then
      echo '{"data":[{"id":"build-1","attributes":{"version":"20261220.1200","processingState":"PROCESSING","expired":false}}]}'
    else
      echo '{"data":[]}'
    fi
    ;;
  'builds uploads')
    echo '{"data":[]}'
    ;;
  'builds upload')
    printf '%s\n' "$*" > "$HOME/publish-args"
    case "$*" in
      *--submit*|*--confirm*) echo "external submit forbidden" >&2; exit 99 ;;
    esac
    test -f "$LIFE_TESTFLIGHT_STATE_DIR/testflight.json"
    grep -q '"status": "uploading"' "$LIFE_TESTFLIGHT_STATE_DIR/testflight.json"
    build=""
    ipa=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --ipa ]; then ipa="$2"; shift 2
      elif [ "$1" = --build-number ]; then build="$2"; shift 2
      else shift
      fi
    done
    test -f "$ipa"
    test -f "$HOME/Library/Application Support/Life/voice/dsyms/12345678-1234-1234-1234-123456789ABC/build.json"
    printf '%s' "$build" > "$HOME/published-build"
    echo publish >> "$HOME/events"
    ;;
  *) exit 1 ;;
esac`;

/** `bun` as the delivery runs it: signing is a no-op, and testflight-ipa.ts makes the archive, then the IPA. */
const fakeBunScript = `
case "$1" in *testflight-ipa.ts) ;; *) exit 0 ;; esac
action="$2"; shift 2
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out) out="$2" ;;
    --marketing) marketing="$2" ;;
  esac
  shift 2
done
echo "$action" >> "$HOME/events"
case "$action" in
  archive)
    mkdir -p "$out/Life.xcarchive/dSYMs/Life.dSYM" "$out/Life.xcarchive/Products/Applications/Life.app/PlugIns/LifeWidgets.appex" "$out/Life.xcarchive/Products/Applications/Life.app/Watch/LifeWatch.app"
    ver="\${ASC_ARCHIVE_VERSION:-$marketing}"
    widget_ver="\${ASC_WIDGET_VERSION:-$marketing}"
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>%s</string></dict></plist>\n' "$ver" > "$out/Life.xcarchive/Products/Applications/Life.app/Info.plist"
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>%s</string></dict></plist>\n' "$widget_ver" > "$out/Life.xcarchive/Products/Applications/Life.app/PlugIns/LifeWidgets.appex/Info.plist"
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>%s</string></dict></plist>\n' "$marketing" > "$out/Life.xcarchive/Products/Applications/Life.app/Watch/LifeWatch.app/Info.plist"
    ;;
  export) touch "$out/Life.ipa" ;;
esac`;

const simulate = async (options: {
  args?: string[];
  extraEnv?: Record<string, string>;
  groupMode?: "external" | "other" | "pilots";
  mode?: "complete" | "empty" | "error" | "partial";
  seedState?: Parameters<typeof writeTestFlightState>[1];
}): Promise<{
  code: number;
  events: string[];
  publishArgs: string;
  stateDir: string;
  stderr: string;
  stdout: string;
}> => {
  using ws = testWorkspace();
  const home = ws.path;
  const stateDir = join(home, "state");
  await mkdir(stateDir, { recursive: true });
  if (options.seedState !== undefined) {
    await writeTestFlightState(stateDir, options.seedState);
  }
  await stub(home, "bun", fakeBunScript);
  await stub(home, "asc", fakeAscScript);
  await stub(
    home,
    "plutil",
    `
if [ "$1" != "-extract" ] || [ "$3" != "raw" ] || [ "$4" != "-o" ] || [ "$5" != "-" ]; then
  echo "unexpected plutil args: $*" >&2
  exit 1
fi
sed -n "s/.*<key>$2<\\/key><string>\\([^<]*\\)<\\/string>.*/\\1/p" "$6"`
  );
  await stub(
    home,
    "dwarfdump",
    `
case "$2" in
  */Life.app/Life) echo "UUID: 12345678-1234-1234-1234-123456789ABC (arm64) $2"; exit 0 ;;
esac
case "$MODE" in
  empty) exit 0 ;;
  partial) echo "UUID: 00000000-1234-1234-1234-123456789ABC (arm64) $2/Contents/Resources/DWARF/Widget" ;;
  *) echo "UUID: 12345678-1234-1234-1234-123456789ABC (arm64) $2/Contents/Resources/DWARF/Life" ;;
esac
if [ "$MODE" = error ]; then exit 1; fi`
  );
  const env = Object.fromEntries([
    ["GROUP_MODE", options.groupMode ?? "pilots"],
    ["HEAVY_HELD", "1"],
    ["HOME", home],
    ["LIFE_TESTFLIGHT_STATE_DIR", stateDir],
    ["MODE", options.mode ?? "complete"],
    ["PATH", `${home}:/usr/bin:/bin`],
    ...Object.entries(options.extraEnv ?? {}),
  ]);
  const result = execSyncResult(
    [
      process.execPath,
      join(import.meta.dir, "testflight.ts"),
      ...(options.args ?? []),
    ],
    { env }
  );
  const eventsFile = Bun.file(join(home, "events"));
  const events = (await eventsFile.exists())
    ? (await readFile(join(home, "events"), "utf8")).trim().split("\n")
    : [];
  const publishArgsFile = Bun.file(join(home, "publish-args"));
  const publishArgs = (await publishArgsFile.exists())
    ? await publishArgsFile.text()
    : "";
  return {
    code: result.code,
    events,
    publishArgs,
    stateDir,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

describe("private TestFlight symbols and receipt safety", () => {
  it("retains symbols and writes durable uploading receipt before IPA reaches Pilots", async () => {
    const result = await simulate({ mode: "complete" });
    expect(result.code, result.stderr).toBe(0);
    expect(result.events).toStrictEqual(["archive", "export", "publish"]);
    expect(result.publishArgs).toContain("--ipa");
    expect(result.publishArgs).not.toContain("--submit");
    expect(result.publishArgs).not.toContain("--confirm");
    expect(result.stdout).toContain("group Pilots.");
  });

  it("does not export or upload a build without symbols", async () => {
    const result = await simulate({ mode: "empty" });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("no dSYMs");
    expect(result.events).toStrictEqual(["archive"]);
  });

  it.each(["partial", "error"] as const)(
    "stops before export on %s symbol extraction",
    async (mode) => {
      const result = await simulate({ mode });
      expect(result.code).not.toBe(0);
      expect(result.events).toStrictEqual(["archive"]);
    }
  );

  it.each(["other", "external"] as const)(
    "refuses delivery when internal group Pilots is %s",
    async (groupMode) => {
      const result = await simulate({ groupMode });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("Pilots");
      expect(result.events).toStrictEqual([]);
    }
  );

  it("refuses duplicate manual upload for an already-confirmed clean commit unless forced", async () => {
    const head = gitOut(REPO_ROOT, ["rev-parse", "HEAD"]);
    const isClean = gitOut(REPO_ROOT, ["status", "--porcelain"]) === "";
    const seedState = {
      confirmed: [
        {
          appId: "app-1",
          buildId: "build-prev",
          buildNumber: "20261220.1200",
          commit: head,
          confirmedAt: "2026-12-20T12:00:00.000Z",
          groupId: "grp-pilots",
          groupName: "Pilots" as const,
          source: "manual" as const,
        },
      ],
      manualAttempts: [],
    };
    const blocked = await simulate({
      args: isClean ? [] : ["--force"],
      seedState,
    });
    expect(blocked.code === 0).toBe(!isClean);
    expect(blocked.events.length === 0).toBe(isClean);
  });

  it("finds a pinned build Apple reports without its leading zero", async () => {
    const reconciled = await reconcileBuildOnAsc(
      (args) => {
        if (args[0] === "builds" && args[1] === "list") {
          return Promise.resolve(
            JSON.stringify({
              data: [
                {
                  attributes: {
                    processingState: "VALID",
                    version: "20261221.641",
                  },
                  id: "build-641",
                },
              ],
            })
          );
        }
        if (args[0] === "testflight" && args[2] === "links") {
          return Promise.resolve(
            JSON.stringify({ data: [{ id: "build-641" }] })
          );
        }
        return Promise.reject(new Error(`unexpected ${args.join(" ")}`));
      },
      { appId: "app-1", buildNumber: "20261221.0641", groupId: "grp-pilots" }
    );
    expect(reconciled).toStrictEqual({
      buildId: "build-641",
      outcome: "confirmed",
    });
    expect(pinnedBuildNumberOf("20261221.641")).toBe("20261221.0641");
    expect(pinnedBuildNumberOf("20261221.5")).toBe("20261221.0005");
    expect(pinnedBuildNumberOf("20261221.1805")).toBe("20261221.1805");
    expect(pinnedBuildNumberOf("1.2.3")).toBe("1.2.3");
  });

  it("links a build Apple renumbered as soon as it is valid, without asc's own wait", async () => {
    const calls: string[][] = [];
    // Apple after the upload: not listed, unreachable, processing, then valid.
    const states = [undefined, "ERROR", "PROCESSING", "VALID"];
    let reads = 0;
    let isLinked = false;
    await uploadToPilots(
      (args) => {
        calls.push(args);
        const key = args.slice(0, 2).join(" ");
        if (key === "builds list") {
          const state = states[Math.min(reads, states.length - 1)];
          reads += 1;
          if (state === "ERROR") return Promise.reject(new Error("offline"));
          const attributes = { processingState: state, version: "20261222.53" };
          return Promise.resolve(
            JSON.stringify({
              data: state === undefined ? [] : [{ attributes, id: "build-53" }],
            })
          );
        }
        if (key === "testflight groups") {
          const group = {
            attributes: { isInternalGroup: true, name: "Pilots" },
            id: "grp-pilots",
          };
          const links = isLinked ? [{ id: "build-53" }] : [];
          return Promise.resolve(
            JSON.stringify({ data: args[2] === "links" ? links : [group] })
          );
        }
        if (key === "publish testflight") isLinked = true;
        return Promise.resolve('{"data":[]}');
      },
      {
        appId: "app-1",
        buildNumber: "20261222.0053",
        groupId: "grp-pilots",
        ipaPath: "Life.ipa",
        notes: "Try it 🎉",
      },
      1
    );
    expect(reads).toBe(states.length);
    expect(calls.filter((args) => args.includes("--ipa"))).toStrictEqual([
      [
        "builds",
        "upload",
        "--app",
        "app-1",
        "--ipa",
        "Life.ipa",
        "--build-number",
        "20261222.0053",
      ],
    ]);
    const published = calls.filter((args) => args[0] === "publish");
    expect(published).toHaveLength(1);
    expect(published[0]?.join(" ")).toContain(
      "--build build-53 --group grp-pilots --test-notes Try it --locale en-US"
    );
    expect(
      sanitizeTestFlightNotes("Welcome to **Life 1.0**! 🎉\n\nCafé — ready ✨")
    ).toBe("Welcome to **Life 1.0**!\n\nCafé — ready");
    expect(sanitizeTestFlightNotes("🎉🚀")).toBe("");
  });

  it("bumps pinned build numbers past existing ASC builds and reconciles ASC states accurately", async () => {
    const used = new Set(["20261220.1805", "20261220.1806"]);
    expect(
      pickPinnedBuildNumber(new Date("2026-12-20T18:05:00.000Z"), used)
    ).toBe("20261220.1807");

    const reconciled = await reconcileBuildOnAsc(
      (args) => {
        if (args[0] === "builds" && args[1] === "list") {
          return Promise.resolve(JSON.stringify({ data: [] }));
        }
        if (args[0] === "builds" && args[1] === "uploads") {
          return Promise.resolve(
            JSON.stringify({
              data: [
                {
                  attributes: {
                    cfBundleVersion: "20261220.1807",
                    state: { state: "PROCESSING" },
                  },
                  id: "upload-9",
                },
              ],
            })
          );
        }
        return Promise.reject(new Error(`unexpected ${args.join(" ")}`));
      },
      { appId: "app-1", buildNumber: "20261220.1807", groupId: "grp-pilots" }
    );
    expect(reconciled.outcome).toBe("processing");

    using ws = testWorkspace();
    const stateDir = join(ws.path, "state");
    const head = "a".repeat(40);
    await writeTestFlightState(stateDir, {
      confirmed: [],
      manualAttempts: [
        {
          appId: "app-1",
          buildNumber: "20261220.1200",
          commit: head,
          dirty: false,
          groupId: "grp-pilots",
          groupName: "Pilots",
          startedAt: "2026-12-20T12:00:00.000Z",
          status: "uploading",
          updatedAt: "2026-12-20T12:00:00.000Z",
        },
      ],
    });
    const loaded = await readTestFlightState(stateDir);
    expect(loaded.manualAttempts).toHaveLength(1);
    expect(loaded.manualAttempts[0]?.status).toBe("uploading");
  });

  it("aborts before export and upload when archived CFBundleShortVersionString mismatches MARKETING_VERSION", async () => {
    const appMismatch = await simulate({
      extraEnv: { ASC_ARCHIVE_VERSION: "0.0.99" },
      mode: "complete",
    });
    expect(appMismatch.code).not.toBe(0);
    expect(appMismatch.stderr).toContain(
      'has CFBundleShortVersionString "0.0.99"'
    );
    expect(appMismatch.events).toEqual(["archive"]);

    const extMismatch = await simulate({
      extraEnv: { ASC_WIDGET_VERSION: "0.0.99" },
      mode: "complete",
    });
    expect(extMismatch.code).not.toBe(0);
    expect(extMismatch.stderr).toContain("LifeWidgets.appex/Info.plist");
    expect(extMismatch.events).toEqual(["archive"]);
  });
});
