import AppKit
import Foundation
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
        "messaging-network-local-icons: LINE, Instagram, Messenger, LinkedIn, WhatsApp and Telegram load bundled marks",
        arguments: ["line", "instagram", "messenger", "linkedin", "whatsapp", "telegram"]
    )
    internal func bundledMessagingMarksLoadWithoutInstalledApp(_ network: String) throws {
        let missingApp: String = "/nonexistent/\(network).app"
        let image: NSImage = try #require(
            Integration.iconImage(for: network, appPath: missingApp, bundledDirectory: Self.marksDirectory)
        )
        #expect(image.size.width >= 64)
        #expect(image.size.height >= 64)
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
