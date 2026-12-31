// swift-tools-version: 6.2
// Life.app: the app that runs Life's helper (updated by Sparkle), its rules in LifeAppCore, and life-eventkit,
// the permissions helper an access card checks and asks through, and the Past calendar on an Apple calendar through
// EventKit (`scripts/packaging/app.ts` assembles the bundle).
import PackageDescription

private let kSettings: [SwiftSetting] =
    [.treatAllWarnings(as: .error)]
    + [
        "ExistentialAny", "InferIsolatedConformances", "MemberImportVisibility",
    ].map { .enableUpcomingFeature($0) }

let package = Package(
    name: "LifeApp",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "LifeRecovery", targets: ["LifeRecovery"]),
        .executable(name: "LifeApp", targets: ["LifeApp"]),
        .executable(name: "life-eventkit", targets: ["LifeEventKit"]),
        .executable(name: "life-screen", targets: ["LifeScreen"]),
        .executable(name: "life-unlock", targets: ["LifeUnlock"]),
    ],
    dependencies: [
        .package(path: "../ios/LifeWire")
    ],
    targets: [
        .target(name: "MacRecovery", dependencies: ["LifeAppWire"], swiftSettings: kSettings),
        .executableTarget(
            name: "LifeRecovery", dependencies: ["MacRecovery", "LifeAppWire"], swiftSettings: kSettings),
        // Sparkle's release build, fetched and checked by `scripts/packaging/app.ts` (SwiftPM's own download stalls here).
        .binaryTarget(name: "Sparkle", path: "Frameworks/Sparkle.xcframework"),
        .executableTarget(
            name: "LifeApp",
            dependencies: [
                "MacRecovery", "Sparkle", "LifeAppWire", "LifeAppCore", "UnlockRules",
            ],
            path: "Sources/LifeApp",
            swiftSettings: kSettings,
            linkerSettings: [
                .unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"]),
                .linkedLibrary("bsm"),
            ]),
        .testTarget(
            name: "HelperTests",
            dependencies: [
                "LifeApp", "LifeAppWire", "MacRecovery", "Sparkle",
                .product(name: "Wire", package: "LifeWire"),
            ],
            path: "Tests/HelperTests",
            swiftSettings: kSettings),
        // The helper and gateway answers, using LifeWire's integration shape and the server-written wire fixtures.
        .target(
            name: "LifeAppWire",
            dependencies: [
                .product(name: "LifeWire", package: "LifeWire"),
                .product(name: "Wire", package: "LifeWire"),
            ],
            path: "Sources/LifeAppWire", swiftSettings: kSettings),
        .testTarget(
            name: "LifeAppWireTests",
            dependencies: ["LifeAppWire", .product(name: "Wire", package: "LifeWire")],
            path: "Tests/LifeAppWireTests",
            swiftSettings: kSettings),
        // The app's rules without its windows, pure rules plus the sign-in driver (SwiftUI only for `Layout`): setup's step
        // order, language mode and phone check, the network sign-in and its web view's policy, the pills' wrapping,
        // and the supervisor lifecycle with host effects supplied by LifeApp.
        // WrapLayout stays beside its pure origins algorithm so the geometry and its deterministic tests share one target.
        .target(
            name: "LifeAppCore",
            dependencies: ["LifeAppWire", .product(name: "LifeWire", package: "LifeWire")], path: "Sources/LifeAppCore",
            swiftSettings: kSettings),
        .testTarget(
            name: "LifeAppCoreTests",
            dependencies: ["LifeAppCore", .product(name: "Wire", package: "LifeWire")],
            path: "Tests/LifeAppCoreTests",
            swiftSettings: kSettings),
        // Minimal dlopen bridge for the six private ReminderKit operations EventKit does not expose.
        .target(name: "LifeReminderKit", path: "Sources/LifeReminderKit", swiftSettings: kSettings),
        // A one-shot command on the main actor; EventKit's and the access prompts' async APIs are awaited in turn.
        .executableTarget(
            name: "LifeEventKit", dependencies: ["ContactRules", "LifeReminderKit"], path: "Sources/LifeEventKit",
            swiftSettings: kSettings),
        // Which card a handle he gave goes on, saved by the permissions helper.
        .target(name: "ContactRules", path: "Sources/ContactRules", swiftSettings: kSettings),
        .testTarget(
            name: "ContactRulesTests", dependencies: ["ContactRules"], path: "Tests/ContactRulesTests",
            swiftSettings: kSettings),
        // His computer's screen and his hands on it, for his phone: run by Life's server while he watches, and its rules.
        .target(name: "ScreenRules", path: "Sources/ScreenRules", swiftSettings: kSettings),
        .executableTarget(
            name: "LifeScreen", dependencies: ["ScreenRules"], path: "Sources/LifeScreen", swiftSettings: kSettings),
        .testTarget(
            name: "ScreenRulesTests", dependencies: ["ScreenRules"], path: "Tests/ScreenRulesTests",
            swiftSettings: kSettings),
        // Unlock from iPhone: one try at the lock screen, run by Life's server on his Face ID, and its rules.
        .target(name: "UnlockRules", path: "Sources/UnlockRules", swiftSettings: kSettings),
        .executableTarget(
            name: "LifeUnlock", dependencies: ["UnlockRules", .product(name: "LifeWire", package: "LifeWire")],
            path: "Sources/LifeUnlock", swiftSettings: kSettings),
        .testTarget(
            name: "UnlockRulesTests", dependencies: ["UnlockRules"], path: "Tests/UnlockRulesTests",
            swiftSettings: kSettings),
    ]
)
