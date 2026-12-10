import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import { swiftCodeOf } from "./gate-source.test";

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

const ESCAPE = /@unchecked\s+Sendable|nonisolated\(unsafe\)/;
/** Each file's escapes from the concurrency checks: counted exactly, so a new one is a decision, and the list only
 * shrinks. Each needs its reason in a comment on its line or right above it. */
const ESCAPES: Record<string, number> = {
  "apps/voice/apps/ios/Kit/Sources/AudioPipeline/OpusCodec.swift": 1,
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/LifeToken.swift": 1,
  "apps/voice/apps/ios/Kit/Sources/LifeConnector/Messaging/MemoryAudioAsset.swift": 1,
  "apps/voice/apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift": 3,
  "apps/voice/apps/ios/Kit/Sources/ServerAPI/DeviceToken.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/ChatSendsTests.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/LifeActionsTests.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/MemoryAudioAssetTests.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/MessageActsTests.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/LifeConnectorTests/Support.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/MacLinkTests/MacLinkTests.swift": 5,
  "apps/voice/apps/ios/Kit/Tests/UploadTests/PairingFenceTests.swift": 2,
  "apps/voice/apps/ios/Kit/Tests/UploadTests/PairingTests.swift": 1,
  "apps/voice/apps/ios/Kit/Tests/UploadTests/UploadTests.swift": 1,
  "apps/voice/apps/ios/Life/E2E/E2ELife.swift": 2,
  "apps/voice/apps/ios/Life/Onboarding/QRScannerView.swift": 1,
  "apps/voice/apps/ios/Life/Pendant/WatchRelay.swift": 1,
  "apps/voice/apps/ios/Life/Root/Awake.swift": 1,
  "apps/voice/apps/ios/NotificationService/NotificationService.swift": 1,
  "apps/voice/apps/ios/Shared/AppGroup.swift": 1,
  "apps/voice/apps/ios/Watch/App/PhoneLink.swift": 2,
  "apps/voice/apps/mac-quiet/Sources/QuietCore/Helper.swift": 1,
  "apps/voice/apps/mac-quiet/Sources/voice-quiet/StayAwake.swift": 1,
  "apps/voice/apps/mac-quiet/Tests/QuietCoreTests/HelperTests.swift": 1,
};

/** The escapes of one file with no reason: no `//` on its line, nor in the comment right above it (lines holding an
 * escape of their own are skipped over, so one comment can cover two declarations in a row). */
export function escapesWithoutReason(text: string) {
  const lines = text.split("\n");
  const bare: number[] = [];
  lines.forEach((line, i) => {
    if (!ESCAPE.test(line) || line.includes("//")) {
      return;
    }
    let above = i - 1;
    while (above >= 0 && ESCAPE.test(lines[above] ?? "")) {
      above -= 1;
    }
    if (!(lines[above] ?? "").trim().startsWith("//")) {
      bare.push(i + 1);
    }
  });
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
const WIRE_SHAPE = /\b(?:Decodable|Codable)\b|\bJSONSerialization\b/;
const RUNS_A_PROCESS = /\bProcess\(\)|\brestic\b/;
/** Where each Mac rule's exception lives, with its reason. */
const MAC_EXCEPTIONS: Record<string, RegExp> = {
  // The helper is the app's one door to processes and to the tools Life runs.
  "apps/mac/Sources/LifeApp/Helper.swift": RUNS_A_PROCESS,
  // A sign-in page's own form body (the network's, not Life's wire), read for one field.
  "apps/mac/Sources/LifeAppCore/NetworkSignIn.swift": /\bJSONSerialization\b/,
};

/** A Mac source's broken rules: Life's answers are decoded only in `LifeAppWire` (each shape pinned by a fixture), and
 * processes run only through the helper (`Helper.swift`). `LifeEventKit` is a helper of Life's, not the app. */
export function macRulesBrokenIn(file: string, text: string) {
  if (
    !file.startsWith(MAC_SOURCES) ||
    file.startsWith(`${MAC_SOURCES}LifeAppWire/`) ||
    file.startsWith(`${MAC_SOURCES}LifeEventKit/`)
  ) {
    return [];
  }
  const code = swiftCodeOf(text);
  const allowed = MAC_EXCEPTIONS[file];
  return [WIRE_SHAPE, RUNS_A_PROCESS].flatMap((rule) =>
    [...code.matchAll(new RegExp(rule, "g"))]
      .map((m) => m[0])
      .filter((hit) => !allowed?.test(hit))
      .map((hit) => `${file}: ${hit}`)
  );
}

test("the Mac decodes Life's answers only in LifeAppWire and runs processes only through its helper", () => {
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
