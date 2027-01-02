import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";
import { SWIFT_PACKAGES } from "./swift-check-steps";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const SWIFT_TARGET_DEFINITION =
  /\.target\(\s*name:\s*"(\w+)",\s*dependencies:\s*\[([^\]]*)\]/g;
const SWIFT_DEPENDENCY_NAME = /"(\w+)"/g;
const RETIRED_CONNECTOR_TARGET = /name:\s*"LifeConnector"/;
const CAPTURE_RUNTIME_IMPORT = /\bimport\s+Capture\b/;
const PRESENTATION_RUNTIME_IMPORT =
  /\bimport\s+(?:LifeCache|LifeTransport|LifeReadState|LifeMessaging|LifeThreadState|MacLink)\b/;
const YAML_TARGET_BOUNDARY = /\n {2}[A-Z]\w*:/;
const FORBIDDEN_ACCESSORY_LINK =
  /product:\s*(?:LifeCache|LifeMessaging|LifeThreadState|LifeTransport|LifeReadState|Capture|MacLinkFramework)\b/;
const BACKGROUND_CASES = /^\s*case (discovery, capturePoll[^\n]*)/gm;
const CASE_SEPARATOR = /,\s*/;
const LOSSY_EVENT_BUFFER = /buffering(?:Newest|Oldest)/;
const BOOLEAN_DELIVERY = /mayQueue:\s*Bool/;
const OPTION_ID_POLICY = /(?:option|\$0)\.id\s*[!=]=\s*"/;
const EXPENSIVE_RENDER =
  /(?:ThreadTimeline\(|ContextMarkdown\.blocks\(|UIImage\(data:|Data\(contentsOf:)/;
const VIEW_BODY_START = /(?:public )?var body: some View \{/;
const VIEW_HELPER_START = /\n {4}(?:private|@concurrent)/;

/** Every Swift file in the repo is formatted and linted by one config, the root's: `swift format` reads the nearest
 * `.swift-format` above a file, so a second one would quietly give a folder its own style. */
const strayFormatConfigsOf = (files: string[]) =>
  files.filter((f) => f.endsWith(".swift-format") && f !== ".swift-format");

test("one .swift-format, at the root", () => {
  const files = repoFiles(LIFE_CODE_DIR, ["."], [".swift-format"]);
  expect(files).toContain(".swift-format");
  expect(strayFormatConfigsOf(files)).toEqual([]);
  expect(
    strayFormatConfigsOf([".swift-format", "apps/mac/.swift-format"])
  ).toEqual(["apps/mac/.swift-format"]);
});

/** Swift 5 mode or a weaker concurrency check in any package or project: every target is Swift 6, strict. */
const LAX_CONCURRENCY =
  /swiftLanguageMode\(\s*\.v5|swiftLanguageModes:\s*\[[^\]]*\.v5|SWIFT_VERSION:\s*"?5|SWIFT_STRICT_CONCURRENCY:\s*(?:minimal|targeted)|StrictConcurrency=(?:minimal|targeted)/;

test("every Swift target builds in Swift 6 with complete concurrency checks", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps"],
    ["Package.swift", "project.yml"]
  );
  const lax: string[] = [];
  for (const f of files) {
    if (LAX_CONCURRENCY.test(readFileSync(`${LIFE_CODE_DIR}/${f}`, "utf8"))) {
      lax.push(f);
    }
  }
  expect(lax).toEqual([]);
  expect(LAX_CONCURRENCY.test("swiftSettings: [.swiftLanguageMode(.v5)]")).toBe(
    true
  );
});

const STRICT_FEATURES = [
  "ExistentialAny",
  "InferIsolatedConformances",
  "MemberImportVisibility",
];
const laxPackageErrors = (manifest: string): string[] =>
  [".treatAllWarnings(as: .error)", ...STRICT_FEATURES].filter(
    (setting: string): boolean => !manifest.includes(setting)
  );
const TARGET_CALL = /\.(?:target|testTarget|executableTarget)\(/gu;

describe("swift strictness", (): void => {
  it("accepts smaller Swift targets and rejects missing limits, empty targets and growth", () => {
    const invalid = { empty: 0, kit: 11, missing: 1 };
    expect(lineBudgetErrors(invalid, { empty: 5, kit: 10 })).toStrictEqual(
      Object.entries(invalid)
    );
    expect(lineBudgetErrors({ kit: 9 }, { kit: 10 })).toStrictEqual([]);
  });
  it("swift-strict-features: every package's targets fail on warnings under the strict Swift 6 features", async (): Promise<void> => {
    const manifests = await Promise.all(
      SWIFT_PACKAGES.map(([dir]: readonly [string, string]): Promise<string> =>
        Bun.file(`${LIFE_CODE_DIR}/${dir}/Package.swift`).text()
      )
    );
    for (const manifest of manifests) {
      expect(laxPackageErrors(manifest)).toStrictEqual([]);
      expect(manifest.match(/swiftSettings: kSettings/gu)).toHaveLength(
        (manifest.match(TARGET_CALL) ?? []).length
      );
    }
    expect(laxPackageErrors(".treatAllWarnings(as: .error)")).toStrictEqual(
      STRICT_FEATURES
    );
  });
});

const ESCAPE = /@unchecked\s+Sendable|nonisolated\(unsafe\)/;
/** Each file's escapes from the concurrency checks: counted exactly, so a new one is a decision, and the list only
 * shrinks. Each needs its reason in a comment on its line or right above it. */
const ESCAPES: Record<string, number> = {
  "apps/ios/Kit/Sources/LifeMessaging/Messaging/MemoryAudioAsset.swift": 1,
  "apps/ios/Kit/Sources/LifeTransport/LifeToken.swift": 1,
  "apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift": 2,
  "apps/ios/Kit/Sources/ServerAPI/DeviceToken.swift": 1,
  "apps/ios/Kit/Tests/LifeConnectorTests/ChatSendsTests.swift": 1,
  "apps/ios/Kit/Tests/LifeConnectorTests/LifeActionsTests.swift": 1,
  "apps/ios/Kit/Tests/LifeConnectorTests/MemoryAudioAssetTests.swift": 1,
  "apps/ios/Kit/Tests/LifeConnectorTests/MessageActsTests.swift": 1,
  "apps/ios/Kit/Tests/LifeConnectorTests/Support.swift": 1,
  "apps/ios/Kit/Tests/MacLinkTests/MacLinkTests.swift": 5,
  "apps/ios/Kit/Tests/UploadTests/PairingFenceTests.swift": 2,
  "apps/ios/Kit/Tests/UploadTests/UploadTests.swift": 1,
  "apps/ios/Life/E2E/E2ELife.swift": 2,
  "apps/ios/Life/Pendant/WatchRelay.swift": 1,
  "apps/ios/NotificationService/NotificationService.swift": 1,
  "apps/ios/Shared/AppGroup.swift": 1,
  "apps/ios/Watch/App/PhoneLink.swift": 2,
};

/** The escapes of one file with no reason: no `//` on its line, nor in the comment right above it (lines holding an
 * escape of their own are skipped over, so one comment can cover two declarations in a row). */
export function escapesWithoutReason(text: string) {
  const lines = text.split("\n");
  const bare: number[] = [];
  for (const [i, line] of lines.entries()) {
    if (!ESCAPE.test(line) || line.includes("//")) {
      continue;
    }
    let above = i - 1;
    while (above >= 0 && ESCAPE.test(lines[above] ?? "")) {
      above -= 1;
    }
    if (!(lines[above] ?? "").trim().startsWith("//")) {
      bare.push(i + 1);
    }
  }
  return bare;
}

test("each @unchecked Sendable and nonisolated(unsafe) is listed and has its reason", () => {
  const counts: Record<string, number> = {};
  const bare: string[] = [];
  for (const f of repoFiles(LIFE_CODE_DIR, ["apps"], [".swift"])) {
    const text = readFileSync(`${LIFE_CODE_DIR}/${f}`, "utf8");
    const count = text.split("\n").filter((line) => ESCAPE.test(line)).length;
    if (count > 0) {
      counts[f] = count;
    }
    for (const line of escapesWithoutReason(text)) {
      bare.push(`${f}:${line}`);
    }
  }
  expect(counts).toEqual(ESCAPES);
  expect(bare).toEqual([]);
  expect(
    escapesWithoutReason(
      "final class A: @unchecked Sendable {}\n// why\nnonisolated(unsafe) var b = 1\nnonisolated(unsafe) var c = 2"
    )
  ).toEqual([1]);
});

const MAC_SOURCES = "apps/mac/Sources/";
const WIRE_SHAPE =
  /\b(?:Decodable|Codable|JSONDecoder)\b|\bJSONSerialization\b/;
const RUNS_A_PROCESS = /\bProcess\(\)|\brestic\b/;
/** Where each Mac rule's exception lives, with its reason. */
const MAC_EXCEPTIONS: Record<string, RegExp> = {
  // The helper is the app's one door to processes and to the tools Life runs.
  "apps/mac/Sources/LifeApp/Helper.swift": RUNS_A_PROCESS,
  // `launchctl` for Life's own jobs: the recovery program uses it too, with no app or helper to go through.
  "apps/mac/Sources/MacRecovery/LifeProcesses.swift": /\bProcess\(\)/,
};

/** A Mac source's broken rules: Life's answers are decoded only in `LifeAppWire` (each shape pinned by a fixture), and
 * processes run only through the helper (`Helper.swift`). `LifeEventKit` (its rules in `ContactRules`) and `LifeScreen` (its rules in `ScreenRules`) are helpers of Life's, not the app. */
export function macRulesBrokenIn(file: string, text: string) {
  if (
    !file.startsWith(MAC_SOURCES) ||
    file.startsWith(`${MAC_SOURCES}LifeAppWire/`) ||
    file.startsWith(`${MAC_SOURCES}LifeEventKit/`) ||
    // Contacts' helper reads its own stdin, written by Life's server, never Life's answers.
    file.startsWith(`${MAC_SOURCES}ContactRules/`) ||
    // The screen's helper reads its own stdin, written by Life's server, never Life's answers.
    file.startsWith(`${MAC_SOURCES}LifeScreen/`) ||
    file.startsWith(`${MAC_SOURCES}ScreenRules/`)
  ) {
    return [];
  }
  const code = swiftCodeOf(text).replaceAll(/<\w+:\s*Decodable>/g, "<T>");
  const allowed = MAC_EXCEPTIONS[file];
  return [WIRE_SHAPE, RUNS_A_PROCESS].flatMap((rule) =>
    [...code.matchAll(new RegExp(rule, "g"))]
      .map((m) => m[0])
      .filter((hit) => allowed?.test(hit) !== true)
      .map((hit) => `${file}: ${hit}`)
  );
}

test("the Mac decodes Life's answers only in LifeAppWire and runs processes only through its helper", () => {
  expect(
    macRulesBrokenIn(
      "apps/mac/Sources/LifeAppCore/Setup.swift",
      "func read<T: Decodable>(as type: T.Type) {}"
    )
  ).toEqual([]);
  expect(
    macRulesBrokenIn(
      "apps/mac/Sources/LifeAppCore/Setup.swift",
      "struct Wrong: Decodable {}"
    )
  ).toHaveLength(1);
  const broken = repoFiles(LIFE_CODE_DIR, [MAC_SOURCES], [".swift"]).flatMap(
    (f) => macRulesBrokenIn(f, readFileSync(`${LIFE_CODE_DIR}/${f}`, "utf8"))
  );
  expect(broken).toEqual([]);
  expect(
    macRulesBrokenIn(
      "apps/mac/Sources/LifeApp/SetupWindow.swift",
      'struct Voice: Decodable {}\n// restic in a comment\nlet r = ["restic", "cat"]'
    )
  ).toEqual([
    "apps/mac/Sources/LifeApp/SetupWindow.swift: Decodable",
    "apps/mac/Sources/LifeApp/SetupWindow.swift: restic",
  ]);
});

// Each split target has one measured lower-only line allowance. Registration in baselines.ts rejects a raised budget.
const APPLE_TARGET_LIMITS: Record<string, number> = {
  BackgroundWork: 75,
  CaptureTypes: 288,
  LifeActions: 282,
  LifeMessaging: 2722,
  LifeNavigation: 398,
  LifeOnboarding: 109,
  LifeReadState: 542,
  LifeThreadState: 1913,
  LifeTransport: 1394,
  LifeWire: 9653,
};
// The new cache owner has its own lower-only budget from the first revision.
const CACHE_TARGET_LIMITS = { LifeCache: 414 };
// Targets extracted from LifeNavigation in Round 3 have their own lower-only budgets.
const EXTRACTED_TARGET_LIMITS = {
  LifeSettingsMeta: 2500,
  LifeWebPreview: 1000,
};
// Target extracted from LifeWire in #7197 has its own lower-only budget.
const NOTIFICATION_TARGET_LIMITS = { LifeNotifications: 301 };
const APPLE_SOURCES = "apps/ios/Kit/Sources/";
const APPLE_DEPENDENCIES: Record<string, string[]> = {
  BackgroundWork: [],
  CaptureTypes: ["PendantProtocol"],
  LifeActions: [
    "LifeNavigation",
    "LifeReadState",
    "LifeTransport",
    "LifeWire",
    "MacLink",
  ],
  LifeCache: ["LifeTransport", "LifeWire"],
  LifeMessaging: [
    "BackgroundWork",
    "LifeActions",
    "LifeCache",
    "LifeNavigation",
    "LifeReadState",
    "LifeSettingsCore",
    "LifeTransport",
    "LifeWire",
  ],
  LifeNavigation: ["LifeWire", "Wire"],
  LifeNotifications: ["LifeWire"],
  LifeOnboarding: ["LifeWire"],
  LifeReadState: ["LifeSettingsCore", "LifeTransport", "LifeWire"],
  LifeSettingsMeta: ["LifeNavigation", "LifeWire", "Wire"],
  LifeThreadState: [
    "Glance",
    "LifeActions",
    "LifeCache",
    "LifeNavigation",
    "LifeReadState",
    "LifeTransport",
    "LifeWire",
    "Wire",
  ],
  LifeTransport: ["LifeWire", "MacLink", "Wire"],
  LifeWebPreview: ["LifeWire"],
  LifeWire: ["Wire"],
};
// Imports are not code: MemberImportVisibility makes each file name every module it reads.
const IMPORT_LINE = /^(?:@\w+ )?(?:public )?import /u;
const codeLinesOf = (text: string): number =>
  text
    .trimEnd()
    .split("\n")
    .filter((line: string): boolean => !IMPORT_LINE.test(line)).length;
const lineBudgetErrors = (
  actual: Record<string, number>,
  limits: Record<string, number>
) =>
  Object.entries(actual).filter(
    ([name, count]) => count === 0 || count > (limits[name] ?? 0)
  );
const dependencyErrors = (
  graph: Record<string, string[]>,
  allowed: Record<string, string[]>
) =>
  Object.entries(graph).flatMap(([name, dependencies]) =>
    dependencies
      .filter((dependency) => !(allowed[name] ?? []).includes(dependency))
      .map((dependency) => `${name} -> ${dependency}`)
  );

// A size budget: listed, not blocking (the owner's ruling of 17 Dec; CONTRIBUTING "What blocks").
listedTest("split Kit targets stay within their line ceilings", () => {
  const counts: Record<string, number> = {};
  for (const name of Object.keys(APPLE_DEPENDENCIES)) {
    counts[name] = repoFiles(
      LIFE_CODE_DIR,
      [
        `${name === "LifeWire" ? "apps/ios/LifeWire/Sources/" : APPLE_SOURCES}${name}`,
      ],
      [".swift"]
    ).reduce(
      (sum, path) =>
        sum + codeLinesOf(readFileSync(`${LIFE_CODE_DIR}/${path}`, "utf8")),
      0
    );
  }
  expect(
    lineBudgetErrors(counts, {
      ...APPLE_TARGET_LIMITS,
      ...CACHE_TARGET_LIMITS,
      ...EXTRACTED_TARGET_LIMITS,
      ...NOTIFICATION_TARGET_LIMITS,
    })
  ).toEqual([]);
});

test("split Kit targets have compiler-enforced one-way responsibilities", () => {
  const manifest = readFileSync(
    `${LIFE_CODE_DIR}/apps/ios/Kit/Package.swift`,
    "utf8"
  );
  const graph: Record<string, string[]> = Object.fromEntries(
    [
      ...(
        manifest +
        readFileSync(`${LIFE_CODE_DIR}/apps/ios/LifeWire/Package.swift`, "utf8")
      ).matchAll(SWIFT_TARGET_DEFINITION),
    ].flatMap(([, name, body]) =>
      name !== undefined && name !== "" && name in APPLE_DEPENDENCIES
        ? [
            [
              name,
              [
                ...(body ?? "")
                  .replaceAll(
                    /\.product\(\s*name: "(\w+)",\s*package: "[\w-]+"\s*\)/g,
                    '"$1"'
                  )
                  .matchAll(SWIFT_DEPENDENCY_NAME),
              ]
                .flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
                .sort(),
            ] as const,
          ]
        : []
    )
  );
  graph.BackgroundWork = [];
  expect(graph).toEqual(APPLE_DEPENDENCIES);
  expect(
    dependencyErrors({ LifeWire: ["LifeReadState"] }, APPLE_DEPENDENCIES)
  ).toEqual(["LifeWire -> LifeReadState"]);
  expect(manifest).not.toMatch(RETIRED_CONNECTOR_TARGET);
});

const forbiddenPresentationImports = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, text]) => {
    const forbidden = file.includes("Widgets/")
      ? CAPTURE_RUNTIME_IMPORT
      : PRESENTATION_RUNTIME_IMPORT;
    return forbidden.test(swiftCodeOf(text)) ? [file] : [];
  });
test("accessory and shared UI targets cannot reach capture or connector runtime", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    [
      "apps/ios/LifeUI",
      "apps/ios/Widgets",
      "apps/ios/NotificationContent",
      "apps/ios/Share",
    ],
    [".swift"]
  );
  expect(
    forbiddenPresentationImports(
      Object.fromEntries(
        files.map((file) => [
          file,
          readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
        ])
      )
    )
  ).toEqual([]);
  expect(
    forbiddenPresentationImports({
      "LifeUI/bad.swift": "import LifeReadState",
      "Widgets/bad.swift": "import Capture",
    })
  ).toEqual(["LifeUI/bad.swift", "Widgets/bad.swift"]);
  const yaml = readFileSync(`${LIFE_CODE_DIR}/apps/ios/project.yml`, "utf8");
  for (const target of [
    "LifeUI",
    "LifeNotificationContent",
    "LifeWidgets",
    "LifeShare",
    "LifeLoginImport",
  ]) {
    const body =
      yaml.split(`  ${target}:`)[1]?.split(YAML_TARGET_BOUNDARY)[0] ?? "";
    expect(body.length).toBeGreaterThan(0);
    expect(body).not.toMatch(FORBIDDEN_ACCESSORY_LINK);
  }
});

const BACKGROUND_WORKERS: Record<string, string> = {
  backup: "Upload/Uploader+Backup.swift",
  capturePoll: "Capture/DrainCoordinator.swift",
  derivedAudio: "AudioPipeline/DerivedAudioWorker.swift",
  discovery: "Capture/DrainCoordinator.swift",
  health: "Health/HealthOutbox.swift",
  messaging: "LifeMessaging/Messaging/MessagingStore.swift",
  speech: "Upload/Uploader+Transfer.swift",
  sync: "Upload/Driver.swift",
};
const missingBudgetWorkers = (
  table: Record<string, string>,
  sources: Record<string, string>
) =>
  Object.entries(table)
    .filter(
      ([activity, file]) =>
        !sources[file]?.match(
          new RegExp(`BackgroundBudgetMeter\\(\\.${activity}(?:,|\\))`)
        )
    )
    .map(([activity]) => activity);
test("a cold HealthKit wake restores the sleep observer synchronously after setup", () => {
  const reader = readFileSync(
    `${LIFE_CODE_DIR}/apps/ios/Life/Health/AppleHealthReader.swift`,
    "utf8"
  );
  const launch = reader.slice(
    reader.indexOf("func start(client:"),
    reader.indexOf("task = Task {")
  );
  expect(launch).toContain(
    "if UserDefaults.standard.bool(forKey: Self.sleepWatchKey)"
  );
  expect(launch).toContain("installSleepObserverIfNeeded()");
  expect(launch).not.toContain("isProtectedDataAvailable");
  expect(launch).toContain(
    "UIApplication.shared.applicationState != .background"
  );
  expect(reader).toContain("if syncOnLaunch { await sync(client()) }");
  expect(reader).toContain(
    "UserDefaults.standard.set(asked, forKey: Self.sleepWatchKey)"
  );
});

test("every background activity is admitted by its worker and crash proof is never shipped", () => {
  const sources = Object.fromEntries(
    Object.values(BACKGROUND_WORKERS).map((file) => [
      file,
      readFileSync(`${LIFE_CODE_DIR}/${APPLE_SOURCES}${file}`, "utf8"),
    ])
  );
  expect(missingBudgetWorkers(BACKGROUND_WORKERS, sources)).toEqual([]);
  expect(
    missingBudgetWorkers(
      { health: "Health.swift" },
      { "Health.swift": "func flush() {}" }
    )
  ).toEqual(["health"]);
  const budget = readFileSync(
    `${LIFE_CODE_DIR}/${APPLE_SOURCES}BackgroundWork/BackgroundBudget.swift`,
    "utf8"
  );
  expect(
    [...budget.matchAll(BACKGROUND_CASES)]
      .flatMap((m) => (m[1] ?? "").split(CASE_SEPARATOR))
      .sort()
  ).toEqual(Object.keys(BACKGROUND_WORKERS).sort());
  const manifest = readFileSync(
    `${LIFE_CODE_DIR}/apps/ios/Kit/Package.swift`,
    "utf8"
  );
  expect(manifest.split("dependencies:")[0]).not.toContain(
    "DurabilityCrashHelper"
  );
  expect(
    readFileSync(`${LIFE_CODE_DIR}/apps/ios/project.yml`, "utf8")
  ).not.toContain("DurabilityCrashHelper");
  const stream = readFileSync(
    `${LIFE_CODE_DIR}/${APPLE_SOURCES}Capture/CoreBluetoothTransport.swift`,
    "utf8"
  );
  expect(stream).toContain(".unbounded");
  expect(stream).not.toMatch(LOSSY_EVENT_BUFFER);
});

const appleContractErrors = (text: string) =>
  [
    text.includes("for target: PairingTarget?") && "optional target",
    BOOLEAN_DELIVERY.test(text) && "boolean delivery",
    OPTION_ID_POLICY.test(text) && "option id policy",
  ].filter(Boolean);
test("Apple pairing and wire semantics cannot fall back to implicit targets or option IDs", () => {
  const root = "apps/ios/Kit/Sources";
  const api = readFileSync(
    `${LIFE_CODE_DIR}/${root}/LifeTransport/LifeAPI.swift`,
    "utf8"
  );
  const route = readFileSync(
    `${LIFE_CODE_DIR}/apps/ios/LifeWire/Sources/LifeWire/AnswerRoute.swift`,
    "utf8"
  );
  expect(appleContractErrors(api + route)).toEqual([]);
  expect(
    appleContractErrors(
      'func f(for target: PairingTarget? = nil, mayQueue: Bool) { option.id == "start" }'
    )
  ).toEqual(["optional target", "boolean delivery", "option id policy"]);
});

const renderBodyErrors = (text: string) => EXPENSIVE_RENDER.test(text);
test("Apple render bodies cannot rebuild timelines or decode images and markdown", () => {
  for (const file of [
    "Life/Thread/ThreadView.swift",
    "Life/Messaging/ChatPage.swift",
    "LifeUI/Design/MarkdownView.swift",
  ]) {
    const source = readFileSync(`${LIFE_CODE_DIR}/apps/ios/${file}`, "utf8");
    const body =
      source.split(VIEW_BODY_START)[1]?.split(VIEW_HELPER_START)[0] ?? "";
    expect(body.length).toBeGreaterThan(0);
    expect(renderBodyErrors(body)).toBe(false);
  }
  expect(
    renderBodyErrors("var body: some View { ThreadTimeline(entries) }")
  ).toBe(true);
  expect(renderBodyErrors("var body: some View { UIImage(data: bytes) }")).toBe(
    true
  );
  // MarkdownView may parse only inside its off-main @concurrent async helper, never a sync property or body.
  const markdown = readFileSync(
    `${LIFE_CODE_DIR}/apps/ios/LifeUI/Design/MarkdownView.swift`,
    "utf8"
  );
  // A streaming table can redraw on every token. Resolve fonts outside the cell loops.
  const table =
    markdown.split("Grid(alignment:")[1]?.split(".font(bodyStep)")[0] ?? "";
  expect(table).toContain("GridRow");
  expect(table).not.toMatch(/\b(?:bodyFaces|faces\()/);
  expect(markdown.match(/ContextMarkdown\.blocks\(/g) ?? []).toHaveLength(1);
  expect(markdown).toMatch(
    /@concurrent\s+nonisolated\s+private\s+static\s+func\s+parse\([^)]*\)\s+async\s*->\s*\[ContextBlock\]\s*\{\s*ContextMarkdown\.blocks\(/u
  );
});

/** A failed state read is handled explicitly, never collapsed to an optional default. */
const MAC_STATE_SOURCE = /^apps\/mac\/Sources\/LifeApp(?:Core|Wire)?\//;
export function macStateTriesOf(file: string, source: string) {
  if (!MAC_STATE_SOURCE.test(file)) {
    return [];
  }
  return [...swiftCodeOf(source).matchAll(/\btry\?/g)].map(
    (m) => `${file}: ${m[0]}`
  );
}

test("Mac state reads never swallow errors with try?", () => {
  expect(
    macStateTriesOf(
      "apps/mac/Sources/LifeApp/Helper.swift",
      "let x = try? read()"
    )
  ).toHaveLength(1);
  const files = repoFiles(LIFE_CODE_DIR, ["apps/mac/Sources"], [".swift"]);
  expect(
    files.flatMap((file) =>
      macStateTriesOf(file, readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"))
    )
  ).toEqual([]);
  expect(
    macStateTriesOf(
      "apps/mac/Sources/LifeAppCore/Setup.swift",
      "let x = try? JSONDecoder().decode(X.self, from: data)"
    )
  ).toHaveLength(1);
  expect(
    macStateTriesOf(
      "apps/mac/Sources/LifeAppWire/Status.swift",
      "let x = try? await URLSession.shared.data(for: request)"
    )
  ).toHaveLength(1);
  expect(
    macRulesBrokenIn(
      "apps/mac/Sources/LifeAppCore/Setup.swift",
      "let x = JSONDecoder()"
    )
  ).toHaveLength(1);
});

const misplacedMacStepsOf = (files: string[]) =>
  files.filter(
    (file) =>
      file.startsWith("apps/mac/Sources/LifeApp/") &&
      file.endsWith("Step.swift") &&
      !file.startsWith("apps/mac/Sources/LifeApp/SetupSteps/")
  );
test("Mac setup step views live beside their steps", () => {
  expect(
    misplacedMacStepsOf(
      repoFiles(LIFE_CODE_DIR, ["apps/mac/Sources/LifeApp"], [".swift"])
    )
  ).toEqual([]);
  expect(
    misplacedMacStepsOf(["apps/mac/Sources/LifeApp/FooStep.swift"])
  ).toHaveLength(1);
});
