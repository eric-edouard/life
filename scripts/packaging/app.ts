import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { digest } from "@life/server/src/core/hash";
import type { Pin } from "@life/server/src/core/pinned";
import {
  bundleLlama,
  cachedDownload,
  resticRelease,
  uvRelease,
} from "@life/server/src/core/pinned";
import { resticBinaryPath } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import { provePageLoads } from "@life/server/src/host/platform/browser-broker";

import { buildServer } from "../../apps/voice-server/scripts/build-server";
import { inHeavyLane } from "../gates/heavy-lane";
import { MARK_SCALE } from "../gen/life-l";
import { parseScriptArgs, timedStep } from "../shared/script-cli";
import { stageChromeForTestingMac } from "./browser-cft";
import { copyReleaseNotes } from "./bundle-release-notes";
import {
  bundleBridges,
  bundledNotice,
  bundleFfmpeg,
  bundleGit,
  bundleGog,
  bundleSynapse,
  checkAppMacOSMinimum,
  isMachOFile,
} from "./bundled-tools";
import {
  buildAndEmbedCatalystApp,
  OUTER_MACOS_MINIMUM,
  verifyEmbeddedCatalystLayout,
} from "./catalyst";
import {
  buildEmbeddedT3,
  dedupeOnnxRuntimeDylibs,
  verifyOnnxRuntimeLoad,
} from "./embedded-t3-build";
import { EMBEDDED_T3_PIN } from "./embedded-t3-pin";
import { copyGoogleClient } from "./google-client";
import { buildHelper, writeEntitlements } from "./helper";
import { bundlePicturePdfTools } from "./picture-pdf-tools";
import { smokeProjectTools, stageProjectTools } from "./project-tools";
import { writeRollbackShape } from "./rollback-shape";
import { copyTelegramApp } from "./telegram-app";

// Life.app, assembled: the app (apps/mac/, Swift) as its executable, the helper (scripts/packaging/helper.ts) in
// Contents/Helpers with its files in Contents/Resources/life, and what voice's launchd jobs run (`host/processes/voice.ts`): its
// server, restic and uv in Contents/Helpers, speaker recognition's files and the embedder's model in
// Contents/Resources, llama.cpp's server shared with the describer, git, gog and ffmpeg in
// Helpers/tools/bin and the messaging bridges in Helpers/bridges, their homeserver's wheel in
// Resources/life/synapse (`scripts/packaging/bundled-tools.ts`), and the embedded
// T3 server the agent service launches in Resources/t3 (`scripts/packaging/embedded-t3-build.ts`). Signed: with `LIFE_SIGN_IDENTITY` (an Apple-issued
// certificate, Apple Development or Developer ID, by hash or name, from `.env`) under the hardened runtime, which
// loads Sparkle only from the same team (so no self-signed one), else ad hoc. An ad hoc app is a new app to macOS at each build, so
// it loses its Keychain items and Full Disk Access; one certificate keeps them (a Developer ID for a release).
// What it downloads, and the git and bridges it builds, are kept in `BUILD_CACHE`: a second build downloads and compiles none of them.
// Usage: `bun scripts/packaging/app.ts [out]`; `--sparkle` only fetches Sparkle (the gate's Swift build needs it).

// An owner-facing build: the release lane.
await inHeavyLane("mac");

const ROOT = join(import.meta.dir, "../..");
const parsed = parseScriptArgs({
  allowPositionals: true,
  options: {
    "allow-unprovisioned-catalyst": { type: "boolean" },
    "skip-catalyst": { type: "boolean" },
    sparkle: { type: "boolean" },
  },
  usage:
    "Usage: bun scripts/packaging/app.ts [out] [--sparkle] [--skip-catalyst] [--allow-unprovisioned-catalyst]",
});
const sparkleOnly = Boolean(parsed.values.sparkle);
const skipCatalyst = Boolean(parsed.values["skip-catalyst"]);
const allowUnprovisionedCatalyst = Boolean(
  parsed.values["allow-unprovisioned-catalyst"]
);
const out =
  (!sparkleOnly ? parsed.positionals[0] : undefined) ?? join(ROOT, "dist");
const app = join(out, "Life.app");
const contents = join(app, "Contents");
const identity = process.env.LIFE_SIGN_IDENTITY ?? "-";
const version = process.env.LIFE_VERSION ?? "0.1.0";
const arch = process.arch === "arm64" ? "arm64" : "amd64";

const hardened =
  identity === "-" ? [] : ["--options", "runtime", "--timestamp"];
const run = (cmd: string[], cwd = ROOT) =>
  execOk(cmd, { cwd, timeout: 1_800_000 });
const sign = (file: string) =>
  run(["codesign", "--force", "--sign", identity, ...hardened, file]);
const signWith = (entitlementsFile: string, file: string): Promise<string> =>
  run([
    "codesign",
    "--force",
    "--sign",
    identity,
    ...hardened,
    "--entitlements",
    entitlementsFile,
    file,
  ]);

/** Sparkle, pinned: its release for Swift packages, checked against this checksum before it is unpacked. */
const SPARKLE = {
  sha256: "17e28312b8e18ab7cdbbe09a6fb28cc55a5479ec6c371dbc07cdecd2a14fd959",
  url: "https://github.com/sparkle-project/Sparkle/releases/download/2.10.0/Sparkle-for-Swift-Package-Manager.zip",
};
const MAC = join(ROOT, "apps", "mac");
const FRAMEWORKS = join(MAC, "Frameworks");

/** What the build keeps from one run to the next, for every checkout: outside any output folder, which a run may wipe. */
const BUILD_CACHE = join(homedir(), "Library", "Caches", "app.life.build");
const fetched = (pin: Pin) => cachedDownload(pin, BUILD_CACHE);

/** Sparkle's xcframework in apps/mac/Frameworks, unpacked once per pin: the unpacked one's checksum is written last. */
async function sparkle() {
  const unpacked = join(FRAMEWORKS, ".sha256");
  if (
    existsSync(unpacked) &&
    (await readFile(unpacked, "utf-8")) === SPARKLE.sha256
  ) {
    return;
  }
  const zip = await fetched(SPARKLE);
  await rm(FRAMEWORKS, { force: true, recursive: true });
  await mkdir(FRAMEWORKS, { recursive: true });
  await run(["ditto", "-x", "-k", zip, FRAMEWORKS]);
  await writeFile(unpacked, SPARKLE.sha256);
}

/** What macOS shows when Life asks for a permission, and its setup window's link (`life-setup://<page>`, a Mac step). */
const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Life</string>
  <key>CFBundleIconFile</key><string>Life</string>
  <key>CFBundleIdentifier</key><string>app.life.mac</string>
  <key>CFBundleName</key><string>Life</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>${OUTER_MACOS_MINIMUM}</string>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>app.life.mac.setup</string>
    <key>CFBundleURLSchemes</key><array><string>life-setup</string></array>
  </dict></array>
  <key>ATSApplicationFontsPath</key><string>life/assets/fonts</string>
  <key>NSAppTransportSecurity</key><dict><key>NSExceptionDomains</key><dict><key>localhost</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict></dict></dict>
  <key>SUScheduledCheckInterval</key><integer>3600</integer>
  <key>SUAllowsAutomaticUpdates</key><false/>
  <key>SUAutomaticallyUpdate</key><false/>
  <key>SUFeedURL</key><string>${process.env.LIFE_APPCAST_URL ?? ""}</string>
  <key>SUPublicEDKey</key><string>${process.env.LIFE_SPARKLE_KEY ?? ""}</string>
  <key>LifeMainUpdater</key><string>${process.env.LIFE_MAIN_UPDATER ?? ""}</string>
  <key>NSLocalNetworkUsageDescription</key><string>Life connects to your paired devices on this network. macOS asks separately for Life Desktop.</string>
  <key>NSContactsUsageDescription</key><string>Life reads your contacts to know who wrote to you, and saves the numbers and addresses you give it.</string>
  <key>NSCalendarsFullAccessUsageDescription</key><string>Life reads your schedule and adds the events you approve.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>Life reads your reminders, and changes the ones you ask it to.</string>
  <key>NSAppleEventsUsageDescription</key><string>Life uses Messages and Mail to send what you approve, and Messages to react, reply, edit and unsend when you ask.</string>
  <key>NSPhotoLibraryUsageDescription</key><string>Life finds photos, receipts and screenshots when you ask.</string>
</dict></plist>
`;

/** Embedded SMAppService root daemon for revealing the Touch ID lock screen and pressing Return (`Life --unlock-daemon`). */
const UNLOCK_DAEMON_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ericedouard.life.unlock</string>
  <key>BundleProgram</key><string>Contents/MacOS/Life</string>
  <key>ProgramArguments</key><array>
    <string>Contents/MacOS/Life</string>
    <string>--unlock-daemon</string>
  </array>
  <key>AssociatedBundleIdentifiers</key><array>
    <string>app.life.mac</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
`;

/** The helper is Bun: its JIT needs these under the hardened runtime. */
const HELPER_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
`;

/** What the app and life-eventkit ask macOS for, under the hardened runtime. */
const APP_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.personal-information.calendars</key><true/>
  <key>com.apple.security.personal-information.reminders</key><true/>
  <key>com.apple.security.personal-information.addressbook</key><true/>
  <key>com.apple.security.personal-information.photos-library</key><true/>
  <key>com.apple.security.automation.apple-events</key><true/>
</dict></plist>
`;

if (sparkleOnly) {
  await sparkle();
  process.exit(0);
}
const helpers = join(contents, "Helpers");
const resources = join(contents, "Resources");
const framework = join(contents, "Frameworks", "Sparkle.framework");
const tools = join(helpers, "tools");
const {
  appEntitlements,
  entitlements,
}: Awaited<ReturnType<typeof writeEntitlements>> = await writeEntitlements(
  out,
  HELPER_ENTITLEMENTS,
  APP_ENTITLEMENTS
);

await rm(app, { force: true, recursive: true });
await Promise.all([
  mkdir(join(contents, "MacOS"), { recursive: true }),
  mkdir(helpers, { recursive: true }),
  mkdir(resources, { recursive: true }),
  mkdir(join(contents, "Frameworks"), { recursive: true }),
]);

const buildMacApp = async (): Promise<void> => {
  await sparkle();
  await run(["swift", "build", "-c", "release"], MAC);
  const bin = (
    await run(["swift", "build", "-c", "release", "--show-bin-path"], MAC)
  ).trim();
  await Promise.all([
    cp(join(bin, "LifeApp"), join(contents, "MacOS", "Life")),
    cp(join(bin, "LifeRecovery"), join(helpers, "LifeRecovery")),
    cp(join(bin, "life-eventkit"), join(helpers, "life-eventkit")),
    cp(join(bin, "life-screen"), join(helpers, "life-screen")),
    cp(join(bin, "life-unlock"), join(helpers, "life-unlock")),
    run(["ditto", "--norsrc", join(bin, "Sparkle.framework"), framework]),
  ]);
  await rm(join(framework, "Versions", "B", "XPCServices"), {
    force: true,
    recursive: true,
  });
  // Inside out (no --deep): Sparkle's Autoupdate and Updater.app in parallel, then Sparkle.framework.
  await Promise.all([
    sign(join(helpers, "LifeRecovery")),
    signWith(appEntitlements, join(helpers, "life-eventkit")),
    sign(join(helpers, "life-screen")),
    sign(join(helpers, "life-unlock")),
    sign(join(framework, "Versions", "B", "Autoupdate")),
    sign(join(framework, "Versions", "B", "Updater.app")),
  ]);
  await sign(framework);
};

const buildVoiceServer = async (): Promise<void> => {
  const voiceBundle = join(resources, "voice-server");
  await buildServer(voiceBundle);
  await Promise.all([
    cp(join(voiceBundle, "NOTICE"), join(resources, "voice-NOTICE")),
    cp(
      join(ROOT, "apps/voice-server/scripts/retrain-wake-model.py"),
      join(resources, "retrain-wake-model.py")
    ),
    cp(
      join(ROOT, "apps/voice-server/assets/lk_ship_std.onnx"),
      join(resources, "lk_ship_std.onnx")
    ),
  ]);
};

const buildLifeHelper = async (): Promise<void> => {
  const lifeResources = join(resources, "life");
  const bunDest = join(helpers, "bun");
  await Promise.all([
    buildHelper(join(helpers, "life"), lifeResources, version),
    cp(process.execPath, bunDest),
  ]);
  await Promise.all([
    copyGoogleClient(lifeResources),
    copyTelegramApp(lifeResources),
    signWith(entitlements, join(helpers, "life")),
    signWith(entitlements, bunDest),
  ]);
};

const unpackVoiceTools = async (): Promise<void> => {
  const resticDest = resticBinaryPath(helpers, "darwin");
  const uv = uvRelease(arch);
  const [resticArchive, uvArchive] = await Promise.all([
    fetched(resticRelease(arch)),
    fetched(uv),
  ]);
  await Promise.all([
    run([
      "sh",
      "-c",
      'bunzip2 -c "$1" > "$2"',
      "sh",
      resticArchive,
      resticDest,
    ]),
    run([
      "tar",
      "-xzf",
      uvArchive,
      "-C",
      helpers,
      "--strip-components",
      "1",
      `${basename(uv.url, ".tar.gz")}/uv`,
    ]),
  ]);
  const uvDest = join(helpers, "uv");
  await run(["chmod", "755", resticDest, uvDest]);
  await Promise.all([sign(resticDest), sign(uvDest)]);
};

const copyResources = async (): Promise<void> => {
  writeRollbackShape(resources);
  await Promise.all([
    copyReleaseNotes(resources),
    mkdir(join(resources, "embedder"), { recursive: true }),
    mkdir(join(resources, "identity"), { recursive: true }),
    mkdir(join(contents, "Library", "LaunchDaemons"), { recursive: true }),
  ]);
  await Promise.all([
    // Life's notice and the Apache licence of the logic it adapts (Apache-2.0 §4(d)).
    cp(join(ROOT, "NOTICE"), join(resources, "NOTICE")),
    cp(
      join(ROOT, "licenses", "Apache-2.0.txt"),
      join(resources, "Apache-2.0.txt")
    ),
    writeFile(
      join(resources, "embedder", "NOTICE"),
      "The model (EmbeddingGemma-300M) is Gemma, provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms.\n"
    ),
    ...[
      "app.py",
      "audio.py",
      "check.py",
      "dictation.py",
      "models.py",
      "scheduler.py",
      "server.py",
      "state.py",
      "pyproject.toml",
      "uv.lock",
    ].map((f) =>
      cp(
        join(ROOT, "apps", "voice-identity", f),
        join(resources, "identity", f)
      )
    ),
    writeFile(join(resources, "bundled-tools-NOTICE"), bundledNotice()),
    writeFile(join(contents, "Info.plist"), PLIST),
    writeFile(
      join(
        contents,
        "Library",
        "LaunchDaemons",
        "com.ericedouard.life.unlock.plist"
      ),
      UNLOCK_DAEMON_PLIST
    ),
  ]);
};

/**
 * The embedded T3 server in Resources/t3: built from its pin once per pin, build script and chip into `BUILD_CACHE`
 * (outside Life's tree, which the build refuses), copied in, then every Mach-O inside signed (its native modules, their
 * helpers and libraries), its Node last under the helper's entitlements (V8's JIT; native modules this build signed).
 * Never fetched or installed on the user's Mac: it ships only inside a signed Life.app.
 */
const bundleEmbeddedT3 = async (): Promise<void> => {
  const key = digest(
    "sha256",
    JSON.stringify([
      EMBEDDED_T3_PIN,
      await readFile(join(import.meta.dir, "embedded-t3-build.ts"), "utf-8"),
      process.arch,
    ]),
    16
  );
  const root = join(BUILD_CACHE, "embedded-t3");
  const built = join(root, "out", key);
  if (!existsSync(join(built, "build-record.json"))) {
    await buildEmbeddedT3(EMBEDDED_T3_PIN, { out: built, root });
  }
  const dest = join(resources, "t3");
  await cp(built, dest, { recursive: true, verbatimSymlinks: true });
  // Deduplicate identical darwin libonnxruntime copies inside Life.app only (after copying from the cache)
  // so `windows-t3.ts` (`regularFilesOf`) still reads a symlink-free Mac cache build.
  await dedupeOnnxRuntimeDylibs(join(dest, "node_modules"));
  await stageProjectTools(dest, false);
  const node = join(dest, "bin", "node");
  const files = (await readdir(dest, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((f) => f !== node);
  // Bound open files even with the package managers' dependency trees.
  const machOs: string[] = [];
  for (let i = 0; i < files.length; i += 128) {
    const batch = files.slice(i, i + 128);
    const matches = await Promise.all(batch.map(isMachOFile));
    machOs.push(...batch.filter((_, index) => matches[index] === true));
  }
  await Promise.all(machOs.map(sign));
  await signWith(entitlements, node);
  await verifyOnnxRuntimeLoad(dest);
};

/** The menu bar's L at full size, in points: the height the bar's other icons are drawn at. */
const MENU_BAR_L_FULL_HEIGHT = 18;

const buildIcons = async (): Promise<void> => {
  // Life's icon from assets/icon (rsvg-convert, Homebrew's librsvg): app.svg as the bundle's icon at every size macOS
  // asks for, plus the L (the menu bar's and setup's) as a vector template image at 72 dpi (1 px = 1 pt: 18 pt at
  // the L's `MARK_SCALE`, whole points so it stays crisp).
  const iconset = join(out, "Life.iconset");
  await mkdir(iconset, { recursive: true });
  await Promise.all([
    ...[16, 32, 128, 256, 512].flatMap((size) =>
      [1, 2].map((scale) =>
        run([
          "rsvg-convert",
          "-w",
          String(size * scale),
          "-h",
          String(size * scale),
          "-o",
          join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`),
          join(ROOT, "assets", "icon", "app.svg"),
        ])
      )
    ),
    run([
      "rsvg-convert",
      "-f",
      "pdf",
      "-d",
      "72",
      "-p",
      "72",
      "-h",
      String(Math.round(MENU_BAR_L_FULL_HEIGHT * MARK_SCALE)),
      "-o",
      join(resources, "life-l.pdf"),
      join(ROOT, "assets", "brand", "life-l.svg"),
    ]),
  ]);
  await run([
    "iconutil",
    "-c",
    "icns",
    "-o",
    join(resources, "Life.icns"),
    iconset,
  ]);
};

// Every independent part builds, unpacks and signs its own inner binaries concurrently; the outer app signs last.
// Each part prints its own time (`[<s>s] <name>`); the concurrent ones overlap.
await timedStep("parallel parts", () =>
  Promise.all([
    timedStep("swift app", buildMacApp),
    timedStep("voice server", buildVoiceServer),
    timedStep("helper", buildLifeHelper),
    // llama.cpp's server for the describer (photo descriptions), with the libraries it loads from beside it, signed.
    timedStep("llama", () =>
      bundleLlama(
        join(helpers, "llama"),
        join(resources, "llama.cpp-LICENSE"),
        BUILD_CACHE,
        sign
      )
    ),
    timedStep("voice tools", unpackVoiceTools),
    timedStep("resources", copyResources),
    timedStep("embedded t3", bundleEmbeddedT3),
    timedStep("browser (CfT)", () =>
      stageChromeForTestingMac({
        arch,
        buildCache: BUILD_CACHE,
        destDir: join(helpers, "browser"),
        entitlementsOut: join(out, "cft.entitlements"),
        identity,
      })
    ),
    // git and gog on one PATH folder; ffmpeg and the bridges build after the Swift/Bun/Git wave so 3-core runners don't thrash.
    timedStep("git", () => bundleGit(tools, BUILD_CACHE, sign)),
    timedStep("gog", () => bundleGog(tools, BUILD_CACHE, sign)),
    timedStep("icons", buildIcons),
  ])
);

await timedStep("browser loads a page", () =>
  provePageLoads({
    executablePath: join(
      helpers,
      "browser",
      "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    ),
    // Signed and checked as it was staged; a build without the owner's identity has no publisher to check.
    verify: () => Promise.resolve(),
  })
);

await timedStep("ffmpeg", () =>
  bundleFfmpeg(tools, join(resources, "ffmpeg-LICENSE"), BUILD_CACHE, sign)
);

await timedStep("picture and PDF tools", () =>
  bundlePicturePdfTools(tools, resources, BUILD_CACHE, {
    sign,
    uv: join(helpers, "uv"),
  })
);

await smokeProjectTools(join(resources, "t3"), join(helpers, "bun"));

await timedStep("bridges", () =>
  bundleBridges(join(helpers, "bridges"), BUILD_CACHE, { sign })
);

await timedStep("synapse", () =>
  bundleSynapse(join(resources, "life", "synapse"), BUILD_CACHE, sign)
);

const embeddedCatalyst = await timedStep("catalyst app", () =>
  buildAndEmbedCatalystApp({
    allowUnprovisioned: allowUnprovisionedCatalyst,
    app,
    buildCache: BUILD_CACHE,
    identity,
    out,
    root: ROOT,
    sign,
    signWith,
    skip: skipCatalyst,
    version,
    // A release's window comes from its own job, on the Xcode it needs (release.yml, `window`).
    window: process.env.LIFE_APP_WINDOW,
  })
);
if (embeddedCatalyst) {
  await verifyEmbeddedCatalystLayout(app);
}

await timedStep("macOS minimum", () => checkAppMacOSMinimum(app));

await timedStep("sign and verify app", async () => {
  await signWith(appEntitlements, app);
  await run(["codesign", "--verify", "--deep", "--strict", app]);
});
process.stdout.write(
  `Life.app: ${app} (${identity === "-" ? "ad hoc" : identity})\n`
);
