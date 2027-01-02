import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import projectImport from "../../apps/ios/project.yml";
import { swiftCodeOf } from "./gate-source.test";

const root = "apps/ios/";
const platform = /\/(Phone|Mac)\//u;
const declaration =
  /[{}]|^\s*(?:(?:@\w+(?:\([^\n)]*\))?|public|internal|final|nonisolated|indirect|private|fileprivate|open)\s+)*(?:struct|class|enum|actor|protocol|typealias)\s+(\w+)/gmu;
const check =
  /\b(?:targetEnvironment|os|canImport)\s*\([^)]*\)|\b(?:isMacCatalystApp|isiOSAppOnMac)\b|\buserInterfaceIdiom\s*[!=]=\s*\.mac\b/gu;

// One entry per existing check. Remove the entry when its last caller moves behind the folder boundary.
const allowed = [
  "Life/DesignSystem/Spinner.swift canImport(LifeUI)", // Also compiled outside the app.
  "Life/Dictation/Dictating.swift targetEnvironment(simulator)", // Debug microphone fixture.
  "Life/Dictation/DictationField.swift targetEnvironment(simulator)", // Inject typed words in the simulator.
  "Life/E2E/E2EComposer.swift targetEnvironment(simulator)", // The simulator's input source.
  "Life/Siri/LifePersonEntity.swift canImport(AppIntents, _version: 301.2.12.2)", // SDK version for Siri entities.
  "Life/Siri/SiriIntents.swift canImport(AppIntents, _version: 301.2.12.2)", // Matching Siri intents.
  "LifeUI/Typography.swift targetEnvironment(macCatalyst)", // LifeUI is also linked by extensions. Catalyst lacks withMatrix.
  "Shared/AppGroup.swift isMacCatalystApp", // Also in extensions. The Mac app has no group.
  "Shared/GlanceCopy.swift os(iOS)", // Shared with Watch.
  "Shared/Palette.swift os(watchOS)", // Watch color values.
];

function collectTypes(code: string, names: Set<string>) {
  let depth = 0;
  for (const [part, name] of code.matchAll(declaration)) {
    if (part === "{") depth += 1;
    if (part === "}") depth -= 1;
    if (depth === 0 && name !== undefined) names.add(name);
  }
}

function boundariesOf(sources: Record<string, string>) {
  const checks: string[] = [];
  const shared = new Map<string, string>();
  const phone = new Set<string>();
  const mac = new Set<string>();
  for (const [file, text] of Object.entries(sources)) {
    const code = swiftCodeOf(text).replaceAll(/"[^"\\\n]*"/gu, '""');
    const side = platform.exec(file)?.[1];
    if (side !== undefined) {
      collectTypes(code, side === "Phone" ? phone : mac);
    } else {
      shared.set(file, code);
      for (const [value] of code.matchAll(check))
        checks.push(`${file} ${value}`);
    }
  }
  const leaks: string[] = [];
  for (const [file, code] of shared) {
    for (const word of new Set(code.match(/\b\w+\b/gu))) {
      if (phone.has(word) !== mac.has(word))
        leaks.push(`${file} names ${word}`);
    }
  }
  return { checks: checks.sort(), leaks };
}

test("shared app files use only common types and the remaining documented platform checks", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["Life", "LifeUI", "Shared"].map((folder) => `${root}${folder}/`),
    [".swift"]
  );
  const result = boundariesOf(
    Object.fromEntries(
      files.map((file) => [
        file.slice(root.length),
        readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
      ])
    )
  );
  expect(result.leaks).toEqual([]);
  expect(result.checks).toEqual(allowed);
});

test("a seam can have two implementations but shared code cannot name either side's helpers", () => {
  expect(
    boundariesOf({
      "A/Phone/Service.swift": "struct Service {}\nfinal class Radio {}",
      "A/Mac/Service.swift": "typealias Service = Desktop\nactor Desktop {}",
      "A/View.swift":
        "let _ = Service()\nRadio()\nDesktop()\n// os(iOS)\n#if targetEnvironment(macCatalyst)\n#endif",
    })
  ).toEqual({
    checks: ["A/View.swift targetEnvironment(macCatalyst)"],
    leaks: ["A/View.swift names Radio", "A/View.swift names Desktop"],
  });
});

test("the desktop never owns the pendant, even if a caller requests live capture", () => {
  const read = (file: string) =>
    swiftCodeOf(
      readFileSync(`${LIFE_CODE_DIR}/${root}Life/${file}.swift`, "utf8")
    );
  expect(read("Pendant/Mac/PhoneServices")).toContain(
    "permissions: [PhonePermission] = [.notifications, .microphone]"
  );
  expect(read("Pendant/Phone/PhoneServices")).toContain(
    "permissions: [PhonePermission] = PhonePermission.allCases"
  );
  const store = read("Pendant/CaptureStore");
  expect(store).toContain(
    "isLive = live && PhoneServices.permissions.contains(.bluetooth)"
  );
  for (const entry of [
    "init(live:",
    "func askBluetooth(",
    "func start(",
    "func discoverPendant(",
    "func forgetPendant(",
  ]) {
    const body = store.split(entry)[1]?.split("\n    }")[0];
    expect(body).toContain("guard isLive");
  }
  expect(read("Root/LifeApp")).toContain(
    "if PhoneServices.permissions.contains(.bluetooth) { capture.start("
  );
});

test("each app opens the settings its own system has", () => {
  const read = (file: string) =>
    swiftCodeOf(
      readFileSync(`${LIFE_CODE_DIR}/${root}Life/${file}.swift`, "utf8")
    );
  const mac = read("Pendant/Mac/PhoneServices");
  expect(mac).toContain("pane.url(app: Bundle.main.bundleIdentifier)");
  expect(mac).toContain(
    "notificationSettingsURL = settingsURL(.notifications)"
  );
  expect(mac).not.toContain("SettingsURLString");
  const phone = read("Pendant/Phone/PhoneServices");
  expect(phone).toContain("{ UIApplication.openSettingsURLString }");
  expect(phone).toContain(
    "notificationSettingsURL = UIApplication.openNotificationSettingsURLString"
  );
});

test("the Mac never sends an admin password, and its sheets hold every store the app does", () => {
  const read = (file: string) =>
    swiftCodeOf(
      readFileSync(`${LIFE_CODE_DIR}/${root}Life/${file}.swift`, "utf8")
    );
  expect(read("Pendant/Mac/PhoneServices")).toContain(
    "canUnlockComputer = false"
  );
  // The guard stands before anything that asks for the password or calls `/admin/run`.
  const run = read("Connector/LifeStore+Admin").split("func runAsAdmin(")[1];
  expect(run?.split("macPassword.approve")[0]).toContain(
    "guard PhoneServices.canUnlockComputer else"
  );
  const app = read("Root/LifeApp").split("func stores(of app: AppDelegate)")[1];
  const own = app?.split("func stores(in")[0] ?? "";
  const stores = [...own.matchAll(/environment\(app\.(\w+)\)/g)].map(
    ([, name]) => name
  );
  expect(stores).toContain("reportedPendant");
  const sheet = read("Root/Mac/SheetEnvironment");
  for (const name of stores) expect(sheet).toContain(`.environment(${name})`);
});

const filters = z.array(z.string()).optional();
const dependencies = z.array(
  z.object({
    package: z.string().optional(),
    target: z.string().optional(),
    destinationFilters: filters,
  })
);
const project = z.object({
  targetTemplates: z.object({
    LifeApp: z.object({
      sources: z.array(
        z.union([
          z.string().transform((path) => ({ path })),
          z.object({
            path: z.string(),
            includes: z.array(z.string()).optional(),
            excludes: z.array(z.string()).optional(),
            destinationFilters: filters,
          }),
        ])
      ),
      dependencies,
    }),
  }),
  targets: z.object({ Life: z.object({ dependencies }) }),
});

function checkDestinations(config: z.infer<typeof project>) {
  const app = config.targetTemplates.LifeApp;
  const phone = "**/Phone/**";
  const mac = "**/Mac/**";
  // Nested firmware belongs to the Phone glob. No extra unfiltered Life source can re-add it.
  expect(app.sources.filter(({ path }) => /^Life(?:\/|$)/u.test(path))).toEqual(
    [
      {
        path: "Life",
        excludes: ["Info.plist", "Life.entitlements", "README.md", phone, mac],
      },
      { path: "Life", includes: [phone], destinationFilters: ["iOS"] },
      { path: "Life", includes: [mac], destinationFilters: ["macCatalyst"] },
    ]
  );
  expect(app.sources.filter(({ path }) => path === "Shared")).toEqual([
    {
      path: "Shared",
      excludes: ["Palette.swift", "Metrics.swift", "LifeActivity.swift"],
    },
    {
      path: "Shared",
      includes: ["LifeActivity.swift"],
      destinationFilters: ["iOS"],
    },
  ]);
  const all = [...app.dependencies, ...config.targets.Life.dependencies];
  for (const name of [
    "LiveKitWakeWord",
    "McuManager",
    "LifeWidgets",
    "LifeWatch",
    "LifeNotificationService",
    "LifeNotificationContent",
    "LifeShare",
    "LifeLoginImport",
  ]) {
    expect(
      all
        .filter((dep) => (dep.package ?? dep.target) === name)
        .map((dep) => dep.destinationFilters)
    ).toEqual([["iOS"]]);
  }
}

test("XcodeGen isolates platform sources, firmware, packages and embedded targets", () => {
  checkDestinations(project.parse(projectImport));
  const firmware = repoFiles(LIFE_CODE_DIR, [`${root}Life/`], [".bin"]).filter(
    (file) => file.includes("/OmiFirmware/")
  );
  expect(firmware.length).toBeGreaterThan(0);
  for (const file of firmware) expect(file).toContain("/Phone/OmiFirmware/");
  for (const side of ["Phone", "Mac"]) {
    const source = readFileSync(
      `${LIFE_CODE_DIR}/${root}Life/Pendant/${side}/PhoneServices.swift`,
      "utf8"
    );
    expect(swiftCodeOf(source)).toContain(
      `pairingDestination = PairLink.Destination.${side.toLowerCase()}`
    );
  }
});

test("a missing or incorrect destination cannot silently expose a phone resource", () => {
  const config = project.parse(projectImport);
  const app = config.targetTemplates.LifeApp;
  for (const entry of [
    ...app.sources,
    ...app.dependencies,
    ...config.targets.Life.dependencies,
  ]) {
    if (!("destinationFilters" in entry) || !entry.destinationFilters) continue;
    const original = entry.destinationFilters;
    delete entry.destinationFilters;
    expect(() => checkDestinations(config)).toThrow();
    entry.destinationFilters = original.includes("iOS")
      ? ["macCatalyst"]
      : ["iOS"];
    expect(() => checkDestinations(config)).toThrow();
    entry.destinationFilters = original;
  }
});

test("the Mac app never trusts the app group folder macOS names for it", () => {
  const asks = repoFiles(LIFE_CODE_DIR, [root], [".swift"]).filter(
    (file) =>
      !file.includes("/Tests/") &&
      readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf-8").includes(
        "containerURL(forSecurityApplicationGroupIdentifier"
      )
  );
  expect(asks.toSorted()).toEqual([
    "apps/ios/Kit/Sources/MacLink/MacLinkSecret.swift",
    "apps/ios/Shared/AppGroup.swift",
  ]);
  for (const file of asks) {
    const code = readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf-8");
    expect(code.split("containerURL(forSecurity")).toHaveLength(2);
    expect(code).toMatch(/isMacCatalystApp\s*\?\s*nil/u);
  }
});
