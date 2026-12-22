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

    /// Shows `wanted`, else (nil, or a display now gone) the one with the front window.
    func show(_ wanted: CGDirectDisplayID?) {
        turn += 1
        let mine = turn
        Task {
            do { try await start(wanted, turn: mine) } catch {
                guard mine == turn else { return }
                ended(Self.end(for: error))
            }
        }
    }

    private func start(_ wanted: CGDirectDisplayID?, turn mine: Int) async throws {
        let old = stream
        stream = nil
        // Already stopped by the system is stopped all the same.
        try? await old?.stopCapture()
        guard let shown = try await shownDisplay(wanted), mine == turn else {
            if mine == turn { ended(.noDisplay) }
            return
        }
        let filter = SCContentFilter(display: shown.display, excludingWindows: [])
        let scale = Double(filter.pointPixelScale)
        let size = ScreenFrame.fitted(
            width: Int(filter.contentRect.width * scale), height: Int(filter.contentRect.height * scale))
        let configuration = SCStreamConfiguration()
        (configuration.width, configuration.height) = (size.width, size.height)
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.queueDepth = 5
        let pictures = Pictures { [weak self] picture in
            guard let self, mine == self.turn else { return }
            self.pictured(picture)
        }
        let stops = Stops { [weak self] why in
            guard let self, mine == self.turn else { return }
            self.ended(why)
        }
        let stream = SCStream(filter: filter, configuration: configuration, delegate: stops)
        try stream.addStreamOutput(pictures, type: .screen, sampleHandlerQueue: .main)
        // SCStream holds neither of them.
        heard = (pictures, stops)
        display = shown.display.displayID
        shows(
            .init(
                display: shown.display.displayID, displays: shown.all, width: size.width, height: size.height,
                canControl: CGPreflightPostEventAccess()))
        try await stream.startCapture()
        guard mine == turn else {
            try? await stream.stopCapture()
            return
        }
        self.stream = stream
    }

    /// The display to show, waited for while a sleeping one wakes; nil once none came.
    private func shownDisplay(_ wanted: CGDirectDisplayID?) async throws -> (
        display: SCDisplay, all: [ScreenFrame.Screen.Display]
    )? {
        let start = ProcessInfo.processInfo.systemUptime
        repeat {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            let front = Self.frontDisplay(content.displays)
            if let display = content.displays.first(where: { $0.displayID == wanted }) ?? front {
                return (display, content.displays.map { .init(id: $0.displayID, name: Self.name($0.displayID)) })
            }
            try await Task.sleep(for: .milliseconds(300))
        } while ProcessInfo.processInfo.systemUptime - start < Self.longestWait
        return nil
    }

    /// The display holding most of the front app's front window, else the main one.
    private static func frontDisplay(_ displays: [SCDisplay]) -> SCDisplay? {
        let main = displays.first { $0.displayID == CGMainDisplayID() } ?? displays.first
        guard let app = NSWorkspace.shared.frontmostApplication,
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]],
            let window = windows.first(where: {
                $0[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier
                    && $0[kCGWindowLayer as String] as? Int == 0
            }),
            let bounds = (window[kCGWindowBounds as String] as? NSDictionary).flatMap({
                CGRect(dictionaryRepresentation: $0)
            })
        else { return main }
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

    nonisolated fileprivate static func end(for error: any Error) -> ScreenFrame.End {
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
