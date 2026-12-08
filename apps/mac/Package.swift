// swift-tools-version: 6.0
// Life.app: the menu-bar app that runs Life's helper (updated by Sparkle) and life-eventkit, the permissions helper an
// access card checks and asks through, and the Past calendar on an Apple calendar through EventKit (`scripts/app.ts` assembles the bundle).
import PackageDescription

let package = Package(
  name: "LifeApp",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "LifeApp", targets: ["LifeApp"]),
    .executable(name: "life-eventkit", targets: ["LifeEventKit"]),
  ],
  targets: [
    // Sparkle's release build, fetched and checked by `scripts/app.ts` (SwiftPM's own download stalls here).
    .binaryTarget(name: "Sparkle", path: "Frameworks/Sparkle.xcframework"),
    .executableTarget(
      name: "LifeApp", dependencies: ["Sparkle", "LifeAppWire"], path: "Sources/LifeApp",
      linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]),
    // What the app decodes from the helper and the gateway (Foundation only), tested against the fixtures the server's
    // tests write (`apps/voice/fixtures/wire/life/`).
    .target(name: "LifeAppWire", path: "Sources/LifeAppWire"),
    .testTarget(name: "LifeAppWireTests", dependencies: ["LifeAppWire"], path: "Tests/LifeAppWireTests"),
    // A one-shot command: its top-level state is single-threaded.
    .executableTarget(
      name: "LifeEventKit", path: "Sources/LifeEventKit",
      swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)
