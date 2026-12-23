import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import ScreenRules
import UniformTypeIdentifiers

/// `life-screen still`: one small picture of the display in use, for the laptop drawn on the phone's Settings > Computer,
/// then it leaves. Not a view: no sign, no input, no permission asked and no display woken. A locked screen or a dark
/// display is said, never pictured.
@MainActor enum Still {
    /// The laptop's screen is 180 pt wide on the phone: 540 pixels, and a little more.
    private static let longest = 640
    private static let quality = 0.6

    static func write() async {
        let answer: Data
        do { answer = try await take() } catch { answer = ScreenFrame.end(Capture.end(for: error)) }
        do {
            try FileHandle.standardOutput.write(contentsOf: answer)
        } catch {
            // The server gone: no one is left to tell.
        }
        exit(0)
    }

    private static func take() async throws -> Data {
        guard !ScreenView.isLocked else { return ScreenFrame.end(.locked) }
        guard CGPreflightScreenCaptureAccess() else { return ScreenFrame.end(.permission) }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = Capture.frontDisplay(content.displays), CGDisplayIsAsleep(display.displayID) == 0 else {
            return ScreenFrame.end(.noDisplay)
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let configuration = SCStreamConfiguration()
        (configuration.width, configuration.height) = ScreenFrame.fitted(
            width: Int(filter.contentRect.width), height: Int(filter.contentRect.height), longest: longest)
        let picture = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        // Locked while it was taken: what was behind the lock never leaves.
        guard !ScreenView.isLocked else { return ScreenFrame.end(.locked) }
        return jpeg(picture).map(ScreenFrame.still) ?? ScreenFrame.end(.failed)
    }

    private static func jpeg(_ picture: CGImage) -> Data? {
        let data = NSMutableData()
        guard
            let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(
            file, picture, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }
}
