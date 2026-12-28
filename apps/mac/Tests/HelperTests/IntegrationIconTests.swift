import AppKit
import Foundation
import LifeAppCore
import LifeWire
import SwiftUI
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
        for name in ["claude", "openai", "deepseek", "openrouter"] {
            let image: NSImage = try #require(ProviderMark.image(named: name))
            #expect(!image.representations.isEmpty)
        }
        #expect(ProviderMark.from(instanceId: "claudeAgent") == .claude)
        #expect(ProviderMark.from(instanceId: "codex") == .codexCLI)
        #expect(ProviderMark.from(instanceId: "openrouter") == .openrouter)
        #expect(ProviderMark.from(instanceId: "unknown") == nil)
    }

    @Test("qr-light-mode-contrast: pairing QR renders high-contrast dark modules on white quiet zone in light mode")
    internal func pairingQRStaysHighContrastInLightMode() throws {
        RenderedSetupHarness.launchAppOnce
        let qrImage: CGImage = try #require(QR.image("https://life.example.test/pair?code=ABC234"))
        let hosting: NSHostingView<AnyView> = NSHostingView(
            rootView: AnyView(QRCode(image: qrImage).environment(\.colorScheme, .light))
        )
        hosting.appearance = NSAppearance(named: .aqua)
        let size: NSSize = NSSize(width: 220, height: 220)
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.layoutSubtreeIfNeeded()
        let rep: NSBitmapImageRep = try #require(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)

        var brightPixels: Int = 0
        var darkPixels: Int = 0
        for y in stride(from: 20, to: Int(size.height) - 20, by: 2) {
            for x in stride(from: 20, to: Int(size.width) - 20, by: 2) {
                guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                let lum: CGFloat = 0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent
                if lum > 0.92 { brightPixels += 1 }
                if lum < 0.15 { darkPixels += 1 }
            }
        }
        #expect(brightPixels > 500)
        #expect(darkPixels > 500)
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
