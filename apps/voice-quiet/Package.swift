// swift-tools-version: 6.2
import PackageDescription

// The Mac helper: tells the server when the owner dictates to the Mac, so the phone leaves that audio out.
private let kSettings: [SwiftSetting] =
    [.treatAllWarnings(as: .error)]
    + [
        "ExistentialAny", "InferIsolatedConformances", "MemberImportVisibility",
    ].map { .enableUpcomingFeature($0) }

let package = Package(
    name: "VoiceQuiet",
    platforms: [.macOS("15.0")],
    dependencies: [.package(path: "../ios/LifeWire")],
    targets: [
        .target(
            name: "QuietCore", dependencies: [.product(name: "Wire", package: "LifeWire")], swiftSettings: kSettings),
        .executableTarget(name: "voice-quiet", dependencies: ["QuietCore"], swiftSettings: kSettings),
        .testTarget(name: "QuietCoreTests", dependencies: ["QuietCore"], swiftSettings: kSettings),
    ]
)
