import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import UniformTypeIdentifiers

/// Life's window once it is set up: one at a time, reading only while it can be seen, and nothing of it left once closed.
@MainActor
enum OverviewWindow {
    private static let size = NSSize(width: 1100, height: 818)
    private static let smallest = NSSize(width: 980, height: 740)
    private static let largest = NSSize(width: 1680, height: 1200)
    private static let frameName = "Overview"

    private(set) static var window: NSWindow?
    private(set) static var model: OverviewModel?
    private static let imports = OverviewImports()
    private static var observers: [any NSObjectProtocol] = []
    internal static var hostOf: @MainActor (Supervisor) -> OverviewHost = { .mac(supervisor: $0) }
    internal static var activate: @MainActor () -> Void = {
        NSApp.unhide(nil)
        NSApp.activate()
    }

    /// Dock clicks and browser completions only restore a window that is still open.
    @discardableResult
    static func focus() -> Bool {
        guard let window else { return false }
        if window.isMiniaturized { window.deminiaturize(nil) }
        activate()
        window.makeKeyAndOrderFront(nil)
        return true
    }

    static func show(supervisor: Supervisor) {
        guard !focus() else { return }
        show(model: model(supervisor: supervisor), in: NSWindow.life(size, resizable: true))
        window?.setFrameAutosaveName(frameName)
    }

    /// Setup's last page: the map opens out of it in the window setup was in, grown around where it stood.
    static func take(_ setupWindow: NSWindow, supervisor: Supervisor, end: OverviewNotice) {
        setupWindow.styleMask.insert(.resizable)
        show(model: model(supervisor: supervisor, end: end), in: setupWindow)
        let old = setupWindow.frame
        let grown = NSRect(
            x: old.midX - size.width / 2, y: old.midY - size.height / 2, width: size.width, height: size.height)
        let isStill = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        setupWindow.setFrame(fitting(grown, on: setupWindow.screen), display: true, animate: !isStill)
        setupWindow.setFrameAutosaveName(frameName)
    }

    private static func model(supervisor: Supervisor, end: OverviewNotice? = nil) -> OverviewModel {
        OverviewModel(
            supervisor: supervisor, host: hostOf(supervisor),
            setup: Setup(supervisor: supervisor, host: .mac(supervisor: supervisor)), imports: imports, end: end)
    }

    internal static func show(model: OverviewModel, in window: NSWindow) {
        let content = NSHostingView(rootView: OverviewView(model: model))
        // The window decides its size, whatever a panel holds.
        content.sizingOptions = []
        window.contentView = content
        window.contentMinSize = smallest
        window.contentMaxSize = largest
        if !window.isVisible {
            if !window.setFrameUsingName(frameName) { window.center() }
            window.setFrame(fitting(window.frame, on: window.screen), display: false)
        }
        self.window = window
        self.model = model
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { _ in
                MainActor.assumeIsolated { letGo() }
            },
            center.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: window, queue: .main) {
                [weak window] _ in
                MainActor.assumeIsolated { seen(window?.occlusionState.contains(.visible) == true) }
            },
        ]
        focus()
        seen(true)
    }

    /// Read while it can be seen: never behind other windows, in the Dock, on another desktop or a locked screen.
    internal static func seen(_ isSeen: Bool) {
        if isSeen {
            model?.start()
            if let surface = model?.mode.telemetrySurface { UsageReporter.shared.enterSurface(surface) }
        } else {
            model?.stop()
            UsageReporter.shared.leaveCurrentSurface()
        }
    }

    /// Closed, it lets go of its views and its reads. The content goes once the window has finished closing.
    private static func letGo() {
        model?.stop()
        UsageReporter.shared.leaveCurrentSurface()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        let closed = window
        window = nil
        model = nil
        Task { closed?.contentView = nil }
    }

    static func close() { window?.close() }

    private static func fitting(_ frame: NSRect, on screen: NSScreen?) -> NSRect {
        guard let space = (screen ?? .main)?.visibleFrame else { return frame }
        var fitted = frame
        fitted.size.width = min(frame.width, space.width)
        fitted.size.height = min(frame.height, space.height)
        fitted.origin.x = min(max(frame.minX, space.minX), space.maxX - fitted.width)
        fitted.origin.y = min(max(frame.minY, space.minY), space.maxY - fitted.height)
        return fitted
    }

    /// macOS's own chooser, over this window.
    static func choose(message: String, types: [UTType], canChooseFiles: Bool) async -> URL? {
        let panel = NSOpenPanel()
        panel.message = message
        panel.allowedContentTypes = types
        panel.canChooseFiles = canChooseFiles
        panel.canChooseDirectories = true
        // An update still ends Life while it is open.
        panel.preventsApplicationTerminationWhenModal = false
        guard let window else { return panel.runModal() == .OK ? panel.url : nil }
        return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
    }
}

extension NSWindow {
    /// A window of Life's: its page runs to the top, under the traffic lights.
    static func life(_ size: NSSize, resizable: Bool = false) -> NSWindow {
        var style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
        if resizable { style.insert(.resizable) }
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size), styleMask: style, backing: .buffered, defer: false)
        window.title = "Life"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = Brand.windowBackground
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        return window
    }
}
