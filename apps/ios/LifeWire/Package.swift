// swift-tools-version: 6.2
import PackageDescription

private let kSettings: [SwiftSetting] =
    [.treatAllWarnings(as: .error)]
    + [
        "ExistentialAny", "InferIsolatedConformances", "MemberImportVisibility",
    ].map { .enableUpcomingFeature($0) }

// Pure wire models, notification payload DTOs/IDs, and shared value contracts used by Life's Apple apps and
// extensions, without UserNotifications, transport, or runtime dependencies.
let package = Package(
    name: "LifeWire",
    platforms: [.iOS(.v18), .macOS(.v14)],
    products: [
        .library(name: "Wire", targets: ["Wire"]),
        .library(name: "LifeWire", targets: ["LifeWire"]),
    ],
    targets: [
        .target(name: "Wire", swiftSettings: kSettings),
        .target(
            name: "LifeWire", dependencies: ["Wire"],
            resources: [
                .copy("Resources/design-basics.json")
            ], swiftSettings: kSettings),
        .testTarget(name: "WireTests", dependencies: ["Wire"], swiftSettings: kSettings),
        .testTarget(name: "LifeWireTests", dependencies: ["LifeWire", "Wire"], swiftSettings: kSettings),
    ]
)
