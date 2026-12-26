import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import ScreenRules
import UniformTypeIdentifiers
import VideoToolbox

/// `life-screen still`: one small picture of the display in use, for the laptop drawn on the phone's Settings > Computer,
/// then it leaves. Not a view: no sign, no input, no permission asked and no display woken. A locked screen or a dark
/// display is said, never pictured.
@MainActor enum Still {
    /// The laptop's screen is 180 pt wide on the phone: 540 pixels, and a little more.
    private static let longest = 640
    private static let quality = 0.6
    private static let contentDeadline = 2.0
    private static let screenshotDeadline = 2.0
    private static let streamDeadline = 3.0

    @MainActor private final class FoundDisplay {
        var display: SCDisplay?
    }

    static func write() async {
        let answer: Data
        do { answer = try await take() } catch {
            FileHandle.standardError.write(Data("life-screen: still failed: \(error)\n".utf8))
            answer = ScreenFrame.end(Capture.end(for: error))
        }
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
        let found = FoundDisplay()
        let picked: Bool? = try await ScreenDeadline.run(seconds: contentDeadline) { @MainActor in
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            found.display = Capture.frontDisplay(content.displays)
            return true
        }
        guard picked == true, let display = found.display, CGDisplayIsAsleep(display.displayID) == 0 else {
            return ScreenFrame.end(.noDisplay)
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let configuration = SCStreamConfiguration()
        (configuration.width, configuration.height) = ScreenFrame.fitted(
            width: Int(filter.contentRect.width), height: Int(filter.contentRect.height), longest: longest)
        let picture: CGImage?
        if let direct = try await captureScreenshot(filter: filter, configuration: configuration) {
            picture = direct
        } else {
            // macOS ScreenCaptureKit can drop SCScreenshotManager's completion handler without calling it; fall back to
            // a single SCStream frame so Settings > Computer still gets its preview and TCC errors surface cleanly.
            picture = try await captureOneFrame(filter: filter, configuration: configuration)
        }
        // Locked while it was taken: what was behind the lock never leaves.
        guard !ScreenView.isLocked else { return ScreenFrame.end(.locked) }
        return picture.flatMap(jpeg).map(ScreenFrame.still) ?? ScreenFrame.end(.failed)
    }

    private static func captureScreenshot(
        filter: SCContentFilter, configuration: SCStreamConfiguration
    ) async throws -> CGImage? {
        try await ScreenDeadline.callback(seconds: screenshotDeadline) { finish in
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { image, error in
                if let error {
                    finish(.failure(error))
                } else {
                    finish(.success(image))
                }
            }
        }
    }

    private static func captureOneFrame(
        filter: SCContentFilter, configuration: SCStreamConfiguration
    ) async throws -> CGImage? {
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.queueDepth = 2
        let holder = StillStreamHolder()
        defer { holder.stop() }
        return try await ScreenDeadline.callback(seconds: streamDeadline) { finish in
            let output = StillOutput { image in finish(.success(image)) }
            let stops = StillStops { error in finish(.failure(error)) }
            let candidate = SCStream(filter: filter, configuration: configuration, delegate: stops)
            do {
                try candidate.addStreamOutput(output, type: .screen, sampleHandlerQueue: .main)
                holder.hold(stream: candidate, output: output, stops: stops)
                candidate.startCapture { error in
                    if let error { finish(.failure(error)) }
                }
            } catch {
                finish(.failure(error))
            }
        }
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

@MainActor private final class StillStreamHolder {
    private var stream: SCStream?
    private var output: StillOutput?
    private var stops: StillStops?

    func hold(stream: SCStream, output: StillOutput, stops: StillStops) {
        self.stream = stream
        self.output = output
        self.stops = stops
    }

    func stop() {
        let active = stream
        (stream, output, stops) = (nil, nil, nil)
        if let active {
            Task {
                do { try await active.stopCapture() } catch { /* Already stopped by the system. */  }
            }
        }
    }
}

@MainActor private final class StillOutput: NSObject, SCStreamOutput {
    private var delivered = false
    private let onImage: @Sendable (CGImage) -> Void

    init(_ onImage: @escaping @Sendable (CGImage) -> Void) { self.onImage = onImage }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of _: SCStreamOutputType) {
        guard !delivered, let buffer = sample.imageBuffer else { return }
        var image: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr, let image else {
            return
        }
        delivered = true
        onImage(image)
    }
}

private final class StillStops: NSObject, SCStreamDelegate {
    private let onError: @Sendable (any Error) -> Void

    init(_ onError: @escaping @Sendable (any Error) -> Void) { self.onError = onError }

    func stream(_: SCStream, didStopWithError error: any Error) {
        onError(error)
    }
}
