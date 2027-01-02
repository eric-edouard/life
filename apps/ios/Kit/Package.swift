// swift-tools-version: 6.2
import PackageDescription

// Platform-independent logic lives here so it builds and tests fast on macOS.
private let kSettings: [SwiftSetting] =
    [.treatAllWarnings(as: .error)]
    + [
        "ExistentialAny", "InferIsolatedConformances", "MemberImportVisibility",
    ].map { .enableUpcomingFeature($0) }

let package = Package(
    name: "LifeKit",
    platforms: [.iOS("26.5"), .macOS("27.0"), .watchOS("27.0")],
    products: [
        .library(name: "PendantProtocol", targets: ["PendantProtocol"]),
        .library(name: "SourceStore", targets: ["SourceStore"]),
        .library(name: "Capture", targets: ["Capture"]),
        .library(name: "CaptureTypes", targets: ["CaptureTypes"]),
        .library(name: "Timeline", targets: ["Timeline"]),
        .library(name: "Incidents", targets: ["Incidents"]),
        .library(name: "OwnerSettings", targets: ["OwnerSettings"]),
        // The one module the Watch needs: no Bluetooth, storage or audio.
        .library(name: "Glance", targets: ["Glance"]),
        // One "Hey Life" ask on the phone, from its wake to his words going out.
        .library(name: "HeyLife", targets: ["HeyLife"]),
        // What he shares to Life from another app, between the share extension and the composer.
        .library(name: "Sharing", targets: ["Sharing"]),
        .library(name: "Library", targets: ["Library"]),
        .library(name: "Export", targets: ["Export"]),
        .library(name: "AudioPipeline", targets: ["AudioPipeline"]),
        .library(name: "ServerAPI", targets: ["ServerAPI"]),
        // A field's dictation: the press, the runs.
        .library(name: "FieldDictation", targets: ["FieldDictation"]),
        // The Mac link (iroh), dynamic: the app and its extensions share one copy of IrohLib. Never on the Watch.
        .library(name: "MacLinkFramework", type: .dynamic, targets: ["MacLink"]),
        .library(name: "Upload", targets: ["Upload"]),
        .library(name: "Health", targets: ["Health"]),
        // Life's connector: the phone's one client of Life (OAuth, MCP, the reads' models and states).
        .library(name: "LifeActions", targets: ["LifeActions"]),
        .library(name: "LifeCache", targets: ["LifeCache"]),
        .library(name: "LifeMessaging", targets: ["LifeMessaging"]),
        .library(name: "LifeNavigation", targets: ["LifeNavigation"]),
        .library(name: "LifeNotifications", targets: ["LifeNotifications"]),
        .library(name: "LifeSettingsMeta", targets: ["LifeSettingsMeta"]),
        .library(name: "LifeWebPreview", targets: ["LifeWebPreview"]),
        .library(name: "LifeReadState", targets: ["LifeReadState"]),
        .library(name: "LifeThreadState", targets: ["LifeThreadState"]),
        .library(name: "LifeTransport", targets: ["LifeTransport"]),
        .library(name: "LifeOnboarding", targets: ["LifeOnboarding"]),
        // A card's context as blocks to draw: the one reader of Markdown, apart so the Watch and extensions skip it.
        .library(name: "ContextMarkdown", targets: ["ContextMarkdown"]),
    ],
    // Apple's own Markdown parser (the context sheet's spec, decision 81) and iroh (the Mac link): the only packages from
    // outside the repo.
    dependencies: [
        .package(path: "../LifeWire"),
        .package(path: "../LifeSettingsUI"),
        .package(url: "https://github.com/swiftlang/swift-markdown.git", exact: "0.9.0"),
        .package(url: "https://github.com/n0-computer/iroh-ffi.git", exact: "1.2.0"),
    ],
    targets: [
        .testTarget(
            name: "LifeOnboardingTests",
            dependencies: ["LifeOnboarding", .product(name: "LifeWire", package: "LifeWire")], swiftSettings: kSettings),
        .testTarget(
            name: "LifeReadStateTests",
            dependencies: [
                "LifeReadState",
                .product(name: "LifeSettingsCore", package: "LifeSettingsUI"),
                .product(name: "LifeWire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "LifeOnboarding", dependencies: [.product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "LifeActions",
            dependencies: [
                .product(name: "LifeWire", package: "LifeWire"), "LifeNavigation", "LifeTransport", "LifeReadState",
                "MacLink",
            ],
            swiftSettings: kSettings),
        .target(name: "CaptureTypes", dependencies: ["PendantProtocol"], swiftSettings: kSettings),
        .target(name: "BackgroundWork", swiftSettings: kSettings),
        .testTarget(name: "BackgroundWorkTests", dependencies: ["BackgroundWork"], swiftSettings: kSettings),
        .target(name: "PendantProtocol", exclude: ["PROVENANCE.md"], swiftSettings: kSettings),
        .target(
            name: "SourceStore",
            dependencies: [.product(name: "Wire", package: "LifeWire"), "CaptureTypes", "Timeline"],
            swiftSettings: kSettings),
        .target(
            name: "Capture",
            dependencies: ["BackgroundWork", "CaptureTypes", "PendantProtocol", "SourceStore", "Timeline"],
            swiftSettings: kSettings),
        .target(name: "Timeline", swiftSettings: kSettings),
        .target(name: "Glance", swiftSettings: kSettings),
        .target(name: "Sharing", swiftSettings: kSettings),
        .testTarget(name: "SharingTests", dependencies: ["Sharing"], swiftSettings: kSettings),
        .target(
            name: "Incidents", dependencies: ["CaptureTypes", "PendantProtocol", "Glance"], swiftSettings: kSettings),
        .target(
            name: "OwnerSettings", dependencies: [.product(name: "Wire", package: "LifeWire"), "Incidents"],
            swiftSettings: kSettings),
        .testTarget(
            name: "OwnerSettingsTests", dependencies: ["OwnerSettings", "Incidents"], swiftSettings: kSettings),
        .executableTarget(name: "DurabilityCrashHelper", dependencies: ["SourceStore"], swiftSettings: kSettings),
        .testTarget(
            name: "SourceStoreTests", dependencies: ["SourceStore", "DurabilityCrashHelper"], swiftSettings: kSettings),
        .testTarget(
            name: "PendantProtocolTests", dependencies: ["PendantProtocol"], resources: [.copy("Fixtures")],
            swiftSettings: kSettings),
        .testTarget(
            name: "CaptureTests",
            dependencies: ["CaptureTypes", "Capture", "PendantProtocol", "SourceStore", "Timeline", "Upload"],
            swiftSettings: kSettings),
        .testTarget(name: "TimelineTests", dependencies: ["Timeline"], swiftSettings: kSettings),
        .testTarget(
            name: "IncidentsTests",
            dependencies: ["Incidents", "CaptureTypes", "Capture", "Glance", "PendantProtocol"],
            swiftSettings: kSettings),
        .target(
            name: "Library", dependencies: ["SourceStore", "Timeline", .product(name: "Wire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "Export",
            dependencies: [
                .product(name: "Wire", package: "LifeWire"), "AudioPipeline", "Library", "SourceStore", "Timeline",
            ],
            swiftSettings: kSettings),
        .testTarget(
            name: "LibraryTests", dependencies: ["Library", "SourceStore", "Timeline"], swiftSettings: kSettings),
        .testTarget(
            name: "ExportTests", dependencies: ["Export", "AudioPipeline", "Library", "SourceStore", "Timeline"],
            swiftSettings: kSettings),
        .target(
            name: "AudioPipeline",
            dependencies: [
                .product(name: "Wire", package: "LifeWire"), "BackgroundWork", "PendantProtocol", "SourceStore",
                "Timeline",
            ],
            exclude: ["Resources/SILERO.md"],
            resources: [.copy("Resources/silero-vad-unified-v6.0.0.mlmodelc")],
            swiftSettings: kSettings),
        .testTarget(
            name: "AudioPipelineTests", dependencies: ["AudioPipeline", "PendantProtocol", "SourceStore", "Timeline"],
            resources: [.copy("Fixtures")], swiftSettings: kSettings),
        // The server's API, for every store that talks to it: one file per domain, as in `apps/server/src/routes`.
        .target(
            name: "ServerAPI",
            dependencies: [
                "Glance", "Incidents", "Library", "LifeTransport", "MacLink", "Timeline",
                .product(name: "LifeWire", package: "LifeWire"),
                .product(name: "Wire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "FieldDictation",
            dependencies: ["ServerAPI", .product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .testTarget(
            name: "FieldDictationTests",
            dependencies: ["FieldDictation", "ServerAPI", .product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        // How the phone reaches the Mac from anywhere: the pairing link, and requests over iroh to a Mac with a key.
        .target(
            name: "MacLink", dependencies: [.product(name: "IrohLib", package: "iroh-ffi")], swiftSettings: kSettings),
        .testTarget(name: "MacLinkTests", dependencies: ["MacLink"], swiftSettings: kSettings),
        // The phone's side after capture: the scanned timeline, its facts, blocks and their uploader, edit replay.
        .target(
            name: "Upload",
            dependencies: [
                .product(name: "Wire", package: "LifeWire"),
                "BackgroundWork", "AudioPipeline", "CaptureTypes", "Capture", "Library", "PendantProtocol", "ServerAPI",
                "SourceStore",
                "Timeline",
            ],
            swiftSettings: kSettings),
        .testTarget(
            name: "UploadTests",
            dependencies: [
                "LifeTransport",
                "AudioPipeline", "CaptureTypes", "Capture", "FieldDictation", "Glance", "Library", "MacLink",
                "PendantProtocol", "ServerAPI", "SourceStore",
                "Timeline", "Upload", .product(name: "Wire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "Health",
            dependencies: [
                .product(name: "Wire", package: "LifeWire"), "BackgroundWork", "CaptureTypes", "Capture", "Incidents",
                "PendantProtocol",
            ],
            swiftSettings: kSettings),
        .testTarget(
            name: "HealthTests", dependencies: ["Health", "CaptureTypes", "Capture", "PendantProtocol"],
            swiftSettings: kSettings),
        .target(
            name: "LifeCache", dependencies: ["LifeTransport", .product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "LifeMessaging",
            dependencies: [
                "BackgroundWork", "LifeActions", "LifeNavigation", "LifeReadState", "LifeCache", "LifeTransport",
                .product(name: "LifeSettingsCore", package: "LifeSettingsUI"),
                .product(name: "LifeWire", package: "LifeWire"),
            ], swiftSettings: kSettings),
        .target(name: "HeyLife", dependencies: ["AudioPipeline", "Glance", "Timeline"], swiftSettings: kSettings),
        .testTarget(
            name: "HeyLifeTests", dependencies: ["HeyLife", "AudioPipeline", "Glance", "LifeThreadState"],
            swiftSettings: kSettings),
        .target(
            name: "LifeNavigation",
            dependencies: [
                .product(name: "LifeWire", package: "LifeWire"), .product(name: "Wire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "LifeNotifications",
            dependencies: [.product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "LifeSettingsMeta",
            dependencies: [
                "LifeNavigation", .product(name: "LifeWire", package: "LifeWire"),
                .product(name: "Wire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "LifeWebPreview",
            dependencies: [.product(name: "LifeWire", package: "LifeWire")],
            swiftSettings: kSettings),
        .target(
            name: "LifeReadState",
            dependencies: [
                "LifeTransport",
                .product(name: "LifeWire", package: "LifeWire"),
                .product(name: "LifeSettingsCore", package: "LifeSettingsUI"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "LifeThreadState",
            dependencies: [
                .product(name: "Wire", package: "LifeWire"),
                "Glance", "LifeActions", "LifeNavigation", "LifeReadState", "LifeCache", "LifeTransport",
                .product(name: "LifeWire", package: "LifeWire"),
            ],
            swiftSettings: kSettings),
        .target(
            name: "LifeTransport",
            dependencies: [
                .product(name: "LifeWire", package: "LifeWire"), "MacLink", .product(name: "Wire", package: "LifeWire"),
            ], swiftSettings: kSettings),
        .testTarget(
            name: "LifeConnectorTests",
            dependencies: [
                "LifeOnboarding", "LifeActions", "LifeMessaging", "LifeNavigation", "LifeNotifications",
                "LifeSettingsMeta",
                "LifeWebPreview", "LifeReadState", "LifeThreadState",
                "Glance", "LifeCache", "LifeTransport", .product(name: "LifeWire", package: "LifeWire"), "MacLink",
                "ServerAPI",
                .product(name: "Wire", package: "LifeWire"),
            ],
            resources: [.copy("Fixtures")], swiftSettings: kSettings),
        .target(
            name: "ContextMarkdown", dependencies: [.product(name: "Markdown", package: "swift-markdown")],
            swiftSettings: kSettings),
        .testTarget(name: "ContextMarkdownTests", dependencies: ["ContextMarkdown"], swiftSettings: kSettings),
    ]
)
