// swift-tools-version: 6.2
import PackageDescription

// The Mac helper: tells the server when the owner dictates to the Mac, so the phone leaves that audio out.
let settings: [SwiftSetting] = [.treatAllWarnings(as: .error)]

let package = Package(
    name: "MacQuiet",
    platforms: [.macOS("15.0")],
    targets: [
        .target(name: "QuietCore", swiftSettings: settings),
        .executableTarget(name: "lifelog-quiet", dependencies: ["QuietCore"], swiftSettings: settings),
        .testTarget(name: "QuietCoreTests", dependencies: ["QuietCore"], swiftSettings: settings),
    ]
)
