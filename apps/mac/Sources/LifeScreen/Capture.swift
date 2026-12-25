import AppKit
import CoreGraphics
import CoreMedia
import ScreenCaptureKit
import ScreenRules

/// One display's pictures, from ScreenCaptureKit: the one shown, changed by `show`.
@MainActor final class Capture {
    private static let longestWait = 4.0

    var pictured: (CVPixelBuffer) -> Void = { _ in /* Set before the first `show`. */ }
    var shows: (ScreenFrame.Screen) -> Void = { _ in /* Set before the first `show`. */ }
    var ended: (ScreenFrame.End) -> Void = { _ in /* Set before the first `show`. */ }
    private(set) var display: CGDirectDisplayID?
    private var stream: SCStream?
    private var heard: (Pictures, Stops)?
    /// The newest `show`: an older one still starting gives way to it.
    private var turn = 0
    private var pace = (longestSide: 1920, picturesASecond: 30)
    private var content: CGSize = .zero

    /// Invalidates any in-flight capture start or current stream's stop callback before tearing down its display.
    func invalidateTurn() {
        turn += 1
    }

    /// Shows `wanted`, else (nil, or a display now gone) the one with the front window.
    /// When `requireWanted` is true (e.g. a newly created virtual display), waits up to `waitLimit` seconds for that
    /// exact display ID; on timeout or capture failure calls `onFailure` instead of ending the session.
    func show(
        _ wanted: CGDirectDisplayID?, virtualDisplayID: CGDirectDisplayID? = nil,
        requireWanted: Bool = false, waitLimit: Double = Capture.longestWait,
        onFailure: (() -> Void)? = nil
    ) {
        turn += 1
        let mine = turn
        Task {
            do {
                try await start(
                    wanted, virtualDisplayID: virtualDisplayID, requireWanted: requireWanted,
                    waitLimit: waitLimit, turn: mine, onFailure: onFailure)
            } catch {
                guard mine == turn else { return }
                if let onFailure { onFailure() } else { ended(Self.end(for: error)) }
            }
        }
    }

    private func start(
        _ wanted: CGDirectDisplayID?, virtualDisplayID: CGDirectDisplayID?,
        requireWanted: Bool, waitLimit: Double, turn mine: Int, onFailure: (() -> Void)?
    ) async throws {
        guard
            let shown = try await shownDisplay(
                wanted, virtualDisplayID: virtualDisplayID, requireWanted: requireWanted, waitLimit: waitLimit),
            mine == turn
        else {
            if mine == turn {
                if let onFailure { onFailure() } else { ended(.noDisplay) }
            }
            return
        }
        let old = stream
        stream = nil
        // Already stopped by the system is stopped all the same.
        do { try await old?.stopCapture() } catch { /* Already stopped by the system. */  }
        // Recheck generation after awaiting stopCapture so a superseded switch never publishes stale metadata.
        guard mine == turn else { return }
        let filter = SCContentFilter(display: shown.display, excludingWindows: [])
        let scale = Double(filter.pointPixelScale)
        content = CGSize(width: filter.contentRect.width * scale, height: filter.contentRect.height * scale)
        let made = pace
        let configuration = configuration()
        let maxAttempts = 3
        for attempt in 1...maxAttempts {
            let pictures = Pictures { [weak self] picture in
                guard let self, mine == self.turn else { return }
                self.pictured(picture)
            }
            let stops = Stops { [weak self] why in
                guard let self, mine == self.turn else { return }
                self.ended(why)
            }
            let candidate = SCStream(filter: filter, configuration: configuration, delegate: stops)
            try candidate.addStreamOutput(pictures, type: .screen, sampleHandlerQueue: .main)
            // Retain stream and delegates before starting so ScreenCaptureKit never loses them mid-start.
            heard = (pictures, stops)
            self.stream = candidate
            display = shown.display.displayID
            do {
                try await candidate.startCapture()
                break
            } catch {
                self.stream = nil
                self.heard = nil
                FileHandle.standardError.write(
                    Data("life-screen: startCapture attempt \(attempt)/\(maxAttempts) failed: \(error)\n".utf8)
                )
                guard mine == turn else { return }
                let isTransient = Self.end(for: error) == .failed && attempt < maxAttempts
                guard isTransient else { throw error }
                try await Task.sleep(for: .milliseconds(300 * attempt))
                guard mine == turn else { return }
            }
        }
        guard mine == turn else {
            do { try await self.stream?.stopCapture() } catch { /* Superseded capture already stopped. */  }
            self.stream = nil
            return
        }
        // Only announce the screen once ScreenCaptureKit has actually started capturing.
        shows(
            .init(
                display: shown.display.displayID, displays: shown.all, width: configuration.width,
                height: configuration.height, canControl: CGPreflightPostEventAccess(),
                supportsPhoneScreen: true,
                isPhoneScreen: virtualDisplayID != nil && shown.display.displayID == virtualDisplayID))
        // The link may have been told apart while this one started.
        if made != pace { apply() }
    }

    /// What the link allows from now on. The pictures' shape stays, so the phone only meets a new whole picture.
    func pace(longestSide: Int, picturesASecond: Int) {
        guard pace != (longestSide, picturesASecond) else { return }
        pace = (longestSide, picturesASecond)
        apply()
    }

    private func apply() {
        // Refused, the pictures go on as they were.
        stream?.updateConfiguration(configuration()) { _ in }
    }

    private func configuration() -> SCStreamConfiguration {
        let size = ScreenFrame.fitted(
            width: Int(content.width), height: Int(content.height), longest: pace.longestSide)
        let configuration = SCStreamConfiguration()
        (configuration.width, configuration.height) = (size.width, size.height)
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(pace.picturesASecond))
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.queueDepth = 5
        return configuration
    }

    @MainActor private final class FoundDisplay {
        var display: SCDisplay?
        var ids: [CGDirectDisplayID] = []
    }

    /// The display to show, bounded by an independent deadline so a slow `SCShareableContent` call cannot overrun it.
    private func shownDisplay(
        _ wanted: CGDirectDisplayID?, virtualDisplayID: CGDirectDisplayID?,
        requireWanted: Bool, waitLimit: Double
    ) async throws -> (display: SCDisplay, all: [ScreenFrame.Screen.Display])? {
        let frontBounds = FrontWindow.read()?.bounds
        let found = FoundDisplay()
        let picked: Bool? = try await ScreenDeadline.run(seconds: waitLimit) { @MainActor in
            while !Task.isCancelled {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                let ids = content.displays.map(\.displayID)
                if let wanted, let exact = content.displays.first(where: { $0.displayID == wanted }) {
                    found.display = exact
                    found.ids = ids
                    return true
                }
                if !requireWanted, let front = Self.frontDisplay(content.displays, frontBounds: frontBounds) {
                    found.display = front
                    found.ids = ids
                    return true
                }
                try await Task.sleep(for: .milliseconds(150))
            }
            return nil
        }
        guard picked == true, let display = found.display else { return nil }
        let physical = found.ids
            .filter { $0 != virtualDisplayID }
            .map { ScreenFrame.Screen.Display(id: $0, name: Self.name($0)) }
        return (display, physical)
    }

    /// The display holding most of the front app's front window, else the main one.
    static func frontDisplay(_ displays: [SCDisplay]) -> SCDisplay? {
        frontDisplay(displays, frontBounds: FrontWindow.read()?.bounds)
    }

    private static func frontDisplay(_ displays: [SCDisplay], frontBounds: CGRect?) -> SCDisplay? {
        let main = displays.first { $0.displayID == CGMainDisplayID() } ?? displays.first
        guard let bounds = frontBounds else { return main }
        func shared(_ display: SCDisplay) -> CGFloat {
            let part = CGDisplayBounds(display.displayID).intersection(bounds)
            return part.isNull ? 0 : part.width * part.height
        }
        return displays.max { shared($0) < shared($1) }.flatMap { shared($0) > 0 ? $0 : nil } ?? main
    }

    private static func name(_ id: CGDirectDisplayID) -> String {
        let key = NSDeviceDescriptionKey("NSScreenNumber")
        return NSScreen.screens.first { $0.deviceDescription[key] as? CGDirectDisplayID == id }?.localizedName
            ?? "Display"
    }

    nonisolated static func end(for error: any Error) -> ScreenFrame.End {
        switch (error as? SCStreamError)?.code {
        case .userDeclined: .permission
        // His Stop in macOS' own recording menu.
        case .userStopped: .stopped
        case .noDisplayList, .noCaptureSource: .noDisplay
        default: .failed
        }
    }
}

/// The pictures, which ScreenCaptureKit hands over on the main queue.
@MainActor private final class Pictures: NSObject, SCStreamOutput {
    private let pictured: (CVPixelBuffer) -> Void

    init(_ pictured: @escaping (CVPixelBuffer) -> Void) { self.pictured = pictured }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of _: SCStreamOutputType) {
        // A still screen sends samples with no picture.
        if let picture = sample.imageBuffer { pictured(picture) }
    }
}

/// The stream's own end, told on any queue.
private final class Stops: NSObject, SCStreamDelegate {
    private let stopped: @MainActor @Sendable (ScreenFrame.End) -> Void

    init(_ stopped: @escaping @MainActor @Sendable (ScreenFrame.End) -> Void) { self.stopped = stopped }

    func stream(_: SCStream, didStopWithError error: any Error) {
        let why = Capture.end(for: error)
        Task { @MainActor [stopped] in stopped(why) }
    }
}
