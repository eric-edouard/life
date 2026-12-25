import AppKit
import Carbon.HIToolbox
import CoreGraphics
import ScreenCaptureKit
import ScreenRules
import Vision

/// `life-screen words`: the words of the front window, each time it changed and settled, until stdin ends. The picture
/// is read in memory by macOS' own text recognition and dropped at once: never on disk, never written out, never logged.
/// It asks macOS for nothing: without Screen Recording it says so and leaves.
@MainActor final class WordsReader {
    private static let every = 3.0
    /// The small picture a change is judged on, in points per pixel.
    private static let smallScale = 6.0

    private let excluded: ExcludedApps
    private var windows = SettledWindows()
    private var target: (window: SCWindow, bounds: CGRect)?
    private var isLooking = false

    init(excluding: [String]) { excluded = ExcludedApps(excluding) }

    func start() {
        // Its input is its life: Life gone, or remembering turned off, and it leaves mid-reading.
        Thread.detachNewThread {
            while readLine() != nil { /* Nothing is said to it. */  }
            exit(0)
        }
        guard CGPreflightScreenCaptureAccess() else { leaveNotAllowed() }
        write(try? ScreenWordsLine.state(.watching))
        let timer = Timer(timeInterval: Self.every, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        timer.tolerance = 1
        RunLoop.main.add(timer, forMode: .common)
    }

    private func tick() {
        guard !isLooking, Self.moment.canLook, let front = FrontWindow.read(),
            !excluded.holds(bundle: front.bundle, name: front.appName)
        else { return }
        isLooking = true
        Task {
            await look(front)
            isLooking = false
        }
    }

    private func look(_ front: FrontWindow) async {
        do {
            guard let window = try await shareable(front) else { return }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let small = try await picture(filter, scale: 1 / Self.smallScale)
            guard windows.isDue(front.id, Self.grey(small)) else { return }
            let whole = try await picture(filter, scale: Double(filter.pointPixelScale))
            // A password field may have taken the keyboard, or the screen locked, while it was taken.
            guard Self.moment.canLook else { return }
            let lines = try await Self.recognizeWords(in: whole)
            write(
                try ScreenWordsLine.look(
                    .init(
                        app: front.bundle ?? "", appName: front.appName ?? "", title: front.title, lines: lines)))
        } catch {
            target = nil
            if (error as? SCStreamError)?.code == .userDeclined { leaveNotAllowed() }
            // Else the window went meanwhile: the next look is another's.
        }
    }

    /// ScreenCaptureKit's own record of the front window, listed again only once another or a resized one is in front.
    private func shareable(_ front: FrontWindow) async throws -> SCWindow? {
        if let target, target.window.windowID == front.id, target.bounds.size == front.bounds.size {
            return target.window
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        target = content.windows.first { $0.windowID == front.id }.map { ($0, front.bounds) }
        return target?.window
    }

    private func picture(_ filter: SCContentFilter, scale: Double) async throws -> CGImage {
        let configuration = SCStreamConfiguration()
        configuration.width = max(1, Int(filter.contentRect.width * scale))
        configuration.height = max(1, Int(filter.contentRect.height * scale))
        configuration.showsCursor = false
        configuration.ignoreShadowsSingleWindow = true
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    }

    static func grey(_ image: CGImage) -> [UInt8] {
        var pixels = [UInt8](repeating: 0, count: image.width * image.height)
        pixels.withUnsafeMutableBytes { bytes in
            let context = CGContext(
                data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue)
            context?.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        }
        return pixels
    }

    nonisolated private static func recognizeWords(in image: CGImage) async throws -> [String] {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .background).async {
                do {
                    continuation.resume(returning: try Self.words(in: image))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    nonisolated static func words(in image: CGImage) throws -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.automaticallyDetectsLanguage = true
        // Names, codes and mixed languages as they are, never as a dictionary would have them.
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    }

    private static var moment: ScreenMoment {
        ScreenMoment(
            isLocked: ScreenView.isLocked, isSecureInput: IsSecureEventInputEnabled(),
            isDisplayAsleep: CGDisplayIsAsleep(CGMainDisplayID()) != 0,
            isLowPower: ProcessInfo.processInfo.isLowPowerModeEnabled,
            secondsSinceInput: CGEventSource.secondsSinceLastEventType(
                .combinedSessionState, eventType: CGEventType(rawValue: ~0) ?? .null))
    }

    private func write(_ line: Data?) {
        guard let line else { return }
        // The server gone: nothing is left to look for.
        do { try FileHandle.standardOutput.write(contentsOf: line) } catch { exit(0) }
    }

    private func leaveNotAllowed() -> Never {
        write(try? ScreenWordsLine.state(.notAllowed))
        exit(0)
    }
}
