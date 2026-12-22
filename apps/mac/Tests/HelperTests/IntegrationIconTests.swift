import AppKit
import Foundation
import LifeAppCore
import LifeWire
import Testing
@testable import LifeApp

@MainActor
internal struct IntegrationIconTests {
    private static var marksDirectory: URL {
        URL(filePath: #filePath)
            .deletingLastPathComponent()
            .appending(path: "../../../../assets/marks/networks")
            .standardized
    }

    @Test(
        "messaging-network-local-icons: messaging, Google and cloud storage marks load locally without installed apps",
        arguments: [
            "line", "instagram", "messenger", "linkedin", "whatsapp", "telegram",
            "google", "google-drive", "onedrive", "icloud",
        ]
    )
    internal func bundledMessagingMarksLoadWithoutInstalledApp(_ network: String) throws {
        let missingApp: String = "/nonexistent/\(network).app"
        let image: NSImage = try #require(
            Integration.iconImage(for: network, appPath: missingApp, bundledDirectory: Self.marksDirectory)
        )
        #expect(image.size.width >= 64)
        #expect(image.size.height >= 64)
    }

    @Test("messaging-network-local-icons: cloud folder names map to bundled storage marks")
    internal func cloudFolderNamesMapToBundledMarks() {
        #expect(Integration.cloudFolderIconName(for: "iCloud Drive") == "icloud")
        #expect(Integration.cloudFolderIconName(for: "OneDrive - Personal") == "onedrive")
        #expect(Integration.cloudFolderIconName(for: "Google Drive") == "google-drive")
        #expect(Integration.cloudFolderIconName(for: "External USB") == nil)
    }

    @Test("messaging-network-local-icons: local provider marks and Life L artwork resolve in dev & packaged builds")
    internal func providerMarksAndLifeLResolve() throws {
        #expect(Brand.hasLifeL)
        for name in ["claude", "openai", "deepseek"] {
            let image: NSImage = try #require(ProviderMark.image(named: name))
            #expect(!image.representations.isEmpty)
        }
        #expect(ProviderMark.from(instanceId: "claudeAgent") == .claude)
        #expect(ProviderMark.from(instanceId: "codex") == .codexCLI)
        #expect(ProviderMark.from(instanceId: "openrouter") == .openrouter)
        #expect(ProviderMark.from(instanceId: "unknown") == nil)
    }

    @Test("messaging-network-local-icons: unknown names keep the letter fallback")
    internal func unknownIntegrationReturnsNilForLetterFallback() {
        #expect(
            Integration.iconImage(
                for: "unknown-network", appPath: "/nonexistent/app", bundledDirectory: Self.marksDirectory
            ) == nil
        )
    }
}
