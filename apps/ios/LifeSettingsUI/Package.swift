// swift-tools-version: 6.2
import PackageDescription

private let kSettings: [SwiftSetting] =
    [.treatAllWarnings(as: .error)]
    + [
        "ExistentialAny", "InferIsolatedConformances", "MemberImportVisibility",
    ].map { .enableUpcomingFeature($0) }

// Cross-platform settings primitives and SwiftUI editors shared by Life's iOS and macOS apps.
let package = Package(
    name: "LifeSettingsUI",
    platforms: [.iOS(.v18), .macOS(.v14)],
    products: [
        .library(name: "LifeSettingsCore", targets: ["LifeSettingsCore"]),
        .library(name: "LifeSettingsUI", targets: ["LifeSettingsUI"]),
    ],
    dependencies: [
        .package(path: "../LifeWire")
    ],
    targets: [
        .target(
            name: "LifeSettingsCore",
            dependencies: [.product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "LifeSettingsUI",
            dependencies: [
                "LifeSettingsCore",
                .product(name: "LifeWire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .testTarget(
            name: "LifeSettingsCoreTests",
            dependencies: [
                "LifeSettingsCore",
                "LifeSettingsUI",
                .product(name: "LifeWire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
    ]
)
