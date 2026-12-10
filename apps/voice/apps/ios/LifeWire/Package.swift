// swift-tools-version: 6.2
import PackageDescription

let settings: [SwiftSetting] = [.treatAllWarnings(as: .error)]

// The pure wire types shared by Life's Apple clients, without transport or runtime dependencies.
let package = Package(
    name: "LifeWire",
    platforms: [.iOS(.v18), .macOS(.v14)],
    products: [
        .library(name: "Wire", targets: ["Wire"]),
        .library(name: "LifeWire", targets: ["LifeWire"]),
    ],
    targets: [
        .target(name: "Wire", swiftSettings: settings),
        .target(
            name: "LifeWire", dependencies: ["Wire"],
            resources: [
                .copy("Resources/design-basics.json"), .copy("Resources/design-catalog.json"),
                .copy("Resources/life-catalog.json"),
            ], swiftSettings: settings),
        .testTarget(name: "WireTests", dependencies: ["Wire"], swiftSettings: settings),
        .testTarget(name: "LifeWireTests", dependencies: ["LifeWire", "Wire"], swiftSettings: settings),
    ]
)
