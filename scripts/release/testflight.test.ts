import { describe, expect, test as it } from "bun:test";
import { chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { gitOut } from "@life/server/src/core/git";

import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import { uploadToPilots } from "./testflight";
import {
  pickPinnedBuildNumber,
  readIosProjectConfig,
  readTestFlightState,
  pinnedBuildNumberOf,
  reconcileBuildOnAsc,
  sanitizeTestFlightNotes,
  writeTestFlightState,
} from "./testflight-state";

const executable = 0o700;
const REPO_ROOT = join(import.meta.dir, "../..");
/** A binary whose symbols were kept long ago: each build deletes them. */
const OLD_UUID = "00000000-0000-0000-0000-000000000001";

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
    test -f "$HOME/Library/Application Support/Life Release/dsyms/12345678-1234-1234-1234-123456789ABC/build.json"
    test ! -e "$HOME/Library/Application Support/Life Release/dsyms/${OLD_UUID}"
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

const SIGNING_KEY = {
  id: "FAKEKEY123",
  issuer: "00000000-0000-4000-8000-000000000000",
};

/** `bun` as above, except that the real testflight-ipa.ts makes the archive and the IPA. */
const realIpaBunScript = `
case "$1" in *testflight-ipa.ts) ;; *) exit 0 ;; esac
echo "$2" >> "$HOME/events"
exec "${process.execPath}" "$@"`;

/** Xcode alone is faked: it archives an unsigned app, builds a fake simulator app, and exports as \`EXPORT_MODE\` says. */
const fakeXcodebuildScript = `
case "$*" in
  *-exportArchive*)
    printf '%s\n' "$*" > "$HOME/export-args"
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -archivePath) archive="$2" ;;
        -exportPath) out="$2" ;;
        -exportOptionsPlist) cp "$2" "$HOME/export-options" ;;
      esac
      shift
    done
    if [ "$EXPORT_MODE" = fails ]; then
      echo "error: key ${SIGNING_KEY.id} of ${SIGNING_KEY.issuer} at $HOME/AuthKey_${SIGNING_KEY.id}.p8 was refused" >&2
      exit 70
    fi
    mkdir "$out/Payload"
    cp -R "$archive/Products/Applications/Life.app" "$out/Payload/"
    if [ "$EXPORT_MODE" = loses-entitlements ]; then
      /usr/bin/codesign --force --sign - "$out/Payload/Life.app"
    fi
    /usr/bin/ditto -c -k --keepParent "$out/Payload" "$out/Life.ipa"
    ;;
  *"iOS Simulator"*)
    derived=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = -derivedDataPath ]; then derived="$2"; shift 2
      else shift
      fi
    done
    out="$derived/Build/Products/Release-iphonesimulator"
    mkdir -p "$out"
    cp -R "$HOME/template.xcarchive/Products/Applications/Life.app" "$out/Life.app"
    /usr/bin/lipo -thin arm64e /usr/bin/true -output "$out/Life.app/Life"
    ;;
  *)
    for arg in "$@"; do
      case "$arg" in
        MARKETING_VERSION=*) marketing="\${arg#*=}" ;;
        *.xcarchive) archive="$arg" ;;
      esac
    done
    cp -R "$HOME/template.xcarchive" "$archive"
    find "$archive" -name Info.plist -exec sed -i '' "s/@VERSION@/$marketing/" {} +
    ;;
esac`;

/** Fake xcrun so TestFlight tests never call the real simulator runtime or devices. */
const fakeXcrunScript = `
[ "$1" = simctl ] || exit 1
shift
case "$1" in
  list)
    if [ "$2" = runtimes ]; then
      if [ "\${SIM_RUNTIME_MODE:-ok}" = missing ]; then
        echo '{"runtimes":[]}'
      else
        echo '{"runtimes":[{"identifier":"com.apple.CoreSimulator.SimRuntime.iOS-26-5","isAvailable":true,"platform":"iOS","supportedDeviceTypes":[{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-Duo","productFamily":"iPhone"}]}]}'
      fi
    else
      echo '{"devices":{}}'
    fi
    ;;
  create) echo "FAKE-SIM-UDID" ;;
  # The app that would be launched must carry the phone's 1 MB main stack.
  install)
    /usr/bin/otool -l "$3/Life" | grep -q "stacksize 1048576" || {
      echo "installed app has no 1 MB main stack" >&2
      exit 1
    }
    ;;
  boot|bootstatus|delete) exit 0 ;;
  shutdown)
    if [ -f "$HOME/sim-pid" ]; then
      kill "$(cat "$HOME/sim-pid")" 2>/dev/null || true
      rm -f "$HOME/sim-pid"
    fi
    ;;
  launch)
    e2e_dir=""
    while [ "$#" -gt 0 ]; do
      if [ "$1" = -e2eDir ]; then e2e_dir="$2"; shift 2
      else shift
      fi
    done
    if [ -n "$e2e_dir" ]; then
      mkdir -p "$e2e_dir"
      echo '{"tool":"read_life_conversation"}' > "$e2e_dir/calls.jsonl"
    fi
    sleep 30 </dev/null >/dev/null 2>&1 &
    pid=$!
    echo "$pid" > "$HOME/sim-pid"
    echo "com.ericedouard.life: $pid"
    ;;
  *) exit 1 ;;
esac`;

const BUNDLES: Record<string, string> = {
  "": "Life.app",
  ".login-import": "Life.app/PlugIns/LifeLoginImport.appex",
  ".notification-content": "Life.app/PlugIns/NotificationContent.appex",
  ".notification-service": "Life.app/PlugIns/NotificationService.appex",
  ".share": "Life.app/PlugIns/Share.appex",
  ".watchkitapp": "Life.app/Watch/LifeWatch.app",
  ".watchkitapp.widgets": "Life.app/Watch/LifeWatch.app/PlugIns/Watch.appex",
  ".widgets": "Life.app/PlugIns/LifeWidgets.appex",
};

const prepareRealIpa = async (home: string): Promise<void> => {
  const { bundleId } = await readIosProjectConfig(REPO_ROOT);
  const template = join(home, "template.xcarchive");
  await mkdir(join(template, "dSYMs/Life.dSYM"), { recursive: true });
  await Promise.all(
    Object.entries(BUNDLES).map(async ([suffix, path]) => {
      const bundle = join(template, "Products/Applications", path);
      const name = basename(path).replace(/\..*$/u, "");
      await mkdir(bundle, { recursive: true });
      await copyFile("/usr/bin/true", join(bundle, name));
      const plist = Object.entries({
        CFBundleExecutable: name,
        CFBundleIdentifier: `${bundleId}${suffix}`,
        CFBundleShortVersionString: "@VERSION@",
      })
        .map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
        .join("\n");
      await writeFile(
        join(bundle, "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${plist}\n</dict></plist>\n`
      );
    })
  );
  await mkdir(join(home, ".asc"));
  await writeFile(
    join(home, ".asc/config.json"),
    JSON.stringify(
      Object.fromEntries([
        ["issuer_id", SIGNING_KEY.issuer],
        ["key_id", SIGNING_KEY.id],
        ["private_key_path", join(home, `AuthKey_${SIGNING_KEY.id}.p8`)],
      ])
    )
  );
  await stub(home, "bun", realIpaBunScript);
  await stub(home, "xcodegen", "exit 0");
  await stub(home, "xcodebuild", fakeXcodebuildScript);
  await stub(home, "xcrun", fakeXcrunScript);
};

const simulate = async (options: {
  args?: string[];
  /** Runs the real testflight-ipa.ts, with an Xcode whose export does this. */
  exportMode?: "fails" | "loses-entitlements" | "works";
  extraEnv?: Record<string, string>;
  groupMode?: "external" | "other" | "pilots";
  mode?: "complete" | "empty" | "error" | "partial";
  seedState?: Parameters<typeof writeTestFlightState>[1];
}): Promise<{
  code: number;
  events: string[];
  exportArgs: string;
  exportOptions: string;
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
  await Bun.write(
    join(
      home,
      `Library/Application Support/Life Release/dsyms/${OLD_UUID}/build.json`
    ),
    JSON.stringify({ archivedAt: "2026-01-01T00:00:00.000Z" })
  );
  await stub(home, "bun", fakeBunScript);
  if (options.exportMode !== undefined) {
    await prepareRealIpa(home);
  }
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
    ["EXPORT_MODE", options.exportMode ?? ""],
    ["GROUP_MODE", options.groupMode ?? "pilots"],
    ["HEAVY_HELD", "1"],
    ["HOME", home],
    // Empty turns it off: a test never runs the owner's own command.
    ["LIFE_PHONE_COMPILE", ""],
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
  const written = async (name: string): Promise<string> => {
    const file = Bun.file(join(home, name));
    return (await file.exists()) ? await file.text() : "";
  };
  const events = (await written("events")).split("\n").filter(Boolean);
  return {
    code: result.code,
    events,
    exportArgs: await written("export-args"),
    exportOptions: await written("export-options"),
    publishArgs: await written("publish-args"),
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

  it.skipIf(process.platform !== "darwin")(
    "signs for the App Store with the App Store Connect key, keeps every entitlement, then uploads",
    async () => {
      const result = await simulate({ exportMode: "works" });
      expect(result.code, result.stderr).toBe(0);
      expect(result.events).toStrictEqual(["archive", "export", "publish"]);
      expect(result.exportArgs).toContain("-allowProvisioningUpdates");
      expect(result.exportArgs).toMatch(
        /-authenticationKeyPath \S+\/AuthKey_FAKEKEY123\.p8 /u
      );
      expect(result.exportArgs).toContain(
        `-authenticationKeyID ${SIGNING_KEY.id} -authenticationKeyIssuerID ${SIGNING_KEY.issuer}`
      );
      expect(result.exportOptions).toContain(
        "<string>app-store-connect</string>"
      );
    },
    25_000
  );

  it.skipIf(process.platform !== "darwin").each([
    { exportMode: "fails", reason: "App Store export failed" },
    { exportMode: "loses-entitlements", reason: "Life.app lost " },
  ] as const)(
    "uploads nothing when the export $exportMode, and never names the key",
    async ({ exportMode, reason }) => {
      const result = await simulate({ exportMode });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain(reason);
      expect(result.stderr).not.toContain(SIGNING_KEY.id);
      expect(result.stderr).not.toContain(SIGNING_KEY.issuer);
      expect(result.events).toStrictEqual(["archive", "export"]);
      expect(
        (await readTestFlightState(result.stateDir)).manualAttempts
      ).toStrictEqual([]);
    },
    25_000
  );

  it.skipIf(process.platform !== "darwin")(
    "maps testflight-ipa exit 75 (missing simulator runtime) to LaunchCheckUnavailable before export",
    async () => {
      const result = await simulate({
        exportMode: "works",
        extraEnv: { SIM_RUNTIME_MODE: "missing" },
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("no available iOS Simulator runtime");
      expect(result.stderr).not.toContain("testflight-ipa archive failed");
      expect(result.events).toStrictEqual(["archive"]);
    },
    25_000
  );

  it.skipIf(process.platform !== "darwin")(
    "runs this Mac's launch gate when the commit that passed elsewhere is not the source's",
    async () => {
      using ws = testWorkspace();
      await prepareRealIpa(ws.path);
      const result = execSyncResult(
        [
          process.execPath,
          join(import.meta.dir, "testflight-ipa.ts"),
          "archive",
          "--source",
          REPO_ROOT,
          "--out",
          join(ws.path, "out"),
          "--build",
          "1",
          "--marketing",
          "1.0.0",
          "--launch-checked",
          "0".repeat(40),
        ],
        {
          env: Object.fromEntries([
            ["HOME", ws.path],
            ["PATH", `${ws.path}:/usr/bin:/bin`],
            ["SIM_RUNTIME_MODE", "missing"],
          ]),
        }
      );
      expect(result.code, result.stderr).toBe(75);
      expect(result.stderr).toContain("no available iOS Simulator runtime");
    },
    25_000
  );

  // Only a committed tree goes to the command.
  const isCommitted = gitOut(REPO_ROOT, ["status", "--porcelain"]) === "";
  it.skipIf(process.platform !== "darwin" || !isCommitted).each([
    {
      body: `app=made/Life.xcarchive/Products/Applications/Life.app
mkdir -p "$app"; echo "$1" >"$app/build-stamp.txt"
echo "Heavy chat 1: 95400000000 instructions (good 1)" >&2
tar -czf "$2" -C made Life.xcarchive`,
      events: ["gate", "archive", "export", "publish"],
      exit: 0,
      said: "Heavy chat 1: 95400000000 instructions\n",
      verdict: "passes",
    },
    {
      body: 'echo "Life (pid 7) died after 2 s" >&2; exit 65',
      events: ["gate"],
      exit: 1,
      said: "Life (pid 7) died after 2 s",
      verdict: "fails",
    },
  ])(
    "a compile command that $verdict the commit decides before the archive, without this Mac's simulator",
    async ({ body, events, exit, said }) => {
      using ws = testWorkspace();
      await stub(ws.path, "command", `echo gate >>"$HOME/events"\n${body}`);
      const result = await simulate({
        exportMode: "works",
        extraEnv: {
          LIFE_PHONE_COMPILE: join(ws.path, "command"),
          SIM_RUNTIME_MODE: "missing",
        },
      });
      expect(result.code, result.stderr).toBe(exit);
      expect(result.stdout + result.stderr).toContain(said);
      expect(result.events).toStrictEqual([...events]);
    },
    25_000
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
