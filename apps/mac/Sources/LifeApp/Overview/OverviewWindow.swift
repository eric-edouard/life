import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import LifeWire
import UniformTypeIdentifiers
import WebKit
import os

/// Optional first-run closing notice handed off from Mac setup (`?end=connected` or `?end=pairLater`).
enum OverviewNotice: String, Equatable, Sendable {
    case connected
    case pairLater

    static func ended(_ closing: Setup.ClosingState) -> Self {
        closing == .connected ? .connected : .pairLater
    }
}

/// Pure URL & origin guard for the shared web overview hosted inside `OverviewWindow`.
enum OverviewWebPolicy {
    /// Builds the loopback overview URL (`http://127.0.0.1:<port>/overview[?end=...&panel=...]#[key]`).
    static func overviewURL(status: Status, end: OverviewNotice? = nil, panel: String? = nil) -> URL? {
        guard var components = URLComponents(string: status.url) else { return nil }
        components.path = "/overview"
        var items: [URLQueryItem] = []
        if let end { items.append(URLQueryItem(name: "end", value: end.rawValue)) }
        if let panel { items.append(URLQueryItem(name: "panel", value: panel)) }
        components.queryItems = items.isEmpty ? nil : items
        components.fragment = status.key
        return components.url
    }

    /// True only when `url` is an HTTP URL on the exact loopback host and port of `allowed`.
    static func isLoopback(_ url: URL?, matching allowed: URL?) -> Bool {
        guard let url, let allowed,
            url.scheme?.lowercased() == "http",
            let host = url.host?.lowercased(),
            host == "127.0.0.1" || host == "localhost",
            let allowedHost = allowed.host?.lowercased(),
            allowedHost == "127.0.0.1" || allowedHost == "localhost",
            url.port == allowed.port
        else { return false }
        return true
    }

    static func isExternalWeb(_ url: URL?) -> Bool {
        guard let scheme = url?.scheme?.lowercased() else { return false }
        return scheme == "https" || scheme == "http"
    }
}

/// Native macOS actions triggered by the shared overview page's `lifeHost` script message bridge.
@MainActor
struct OverviewNativeActions {
    var showSetup: @MainActor (String) -> Void
    var openExternal: @MainActor (URL) -> Void
    var signIn: @MainActor (String, String, Bool, @escaping @MainActor () -> Void) -> Void
    var chooseRecordings: @MainActor () async -> URL?
    var importRecordings: @MainActor (URL) async -> Void
    var retry: @MainActor (String, String?) async -> Void
    var onSurface: @MainActor (String) -> Void

    static func mac(supervisor: Supervisor) -> Self {
        Self(
            showSetup: { step in
                if let comps = URLComponents(string: "life-setup://\(step)") {
                    let row = comps.queryItems?.first { $0.name == "row" }?.value
                    SetupWindow.show(supervisor: supervisor, step: comps.host ?? step, permissionRow: row)
                } else {
                    SetupWindow.show(supervisor: supervisor, step: step)
                }
            },
            openExternal: { url in
                if url.scheme == "x-apple.systempreferences" {
                    UserDefaults.standard.removeObject(forKey: Setup.returningFromSettings)
                    UserDefaults.standard.removeObject(forKey: Setup.returningPage)
                    UserDefaults.standard.removeObject(forKey: Setup.returningOrigin)
                }
                NSWorkspace.shared.open(url)
            },
            signIn: { network, title, isDownloadingServer, done in
                NetworkSignInWindow.show(
                    network: network, title: title, isDownloadingServer: isDownloadingServer,
                    supervisor: supervisor, onDone: done)
            },
            chooseRecordings: {
                await OverviewWindow.choose(
                    message: "Choose a folder made by Export recordings…",
                    types: [.folder], canChooseFiles: false)
            },
            importRecordings: { folder in
                await supervisor.perform(.voiceImport) {
                    await Helper.run(["voice", "import", folder.path]).code
                }
            },
            retry: { part, node in
                await supervisor.retry(part)
                if part == "chat-sync", let node,
                    let bridge = supervisor.integrations.first(where: { $0.network == node })
                {
                    let setup = Setup(supervisor: supervisor, host: .mac(supervisor: supervisor))
                    await setup.restartBridge(bridge)
                }
            },
            onSurface: { surface in
                OverviewWindow.recordSurface(surface)
            })
    }
}

/// Bridges the shared web overview inside `WKWebView` to Mac-native setup, permissions, sign-in, and supervisor actions.
@MainActor
final class OverviewWebBridge: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    static let handlerName = "lifeHost"
    private static let log = Logger(subsystem: "app.life.mac", category: "overview")

    private let actions: OverviewNativeActions
    private(set) var allowedOrigin: URL?
    weak var webView: WKWebView?
    private var waitTask: Task<Void, Never>?
    private var actionTasks: [Task<Void, Never>] = []

    init(actions: OverviewNativeActions, allowedOrigin: URL? = nil) {
        self.actions = actions
        self.allowedOrigin = allowedOrigin
    }

    func load(url: URL) {
        allowedOrigin = url
        webView?.load(URLRequest(url: url))
    }

    func waitForStatusAndLoad(supervisor: Supervisor, end: OverviewNotice?, panel: String? = nil) {
        waitTask?.cancel()
        if let status = supervisor.info?.status,
            let url = OverviewWebPolicy.overviewURL(status: status, end: end, panel: panel)
        {
            load(url: url)
            return
        }
        waitTask = Task { @MainActor [weak self, weak supervisor] in
            while !Task.isCancelled {
                if let status = supervisor?.info?.status,
                    let url = OverviewWebPolicy.overviewURL(status: status, end: end, panel: panel)
                {
                    self?.load(url: url)
                    return
                }
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
            }
        }
    }

    func openPanel(_ panel: String) {
        let escaped = panel.replacingOccurrences(of: "'", with: "")
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('life:open-panel', { detail: '\(escaped)' }));",
            completionHandler: nil)
    }

    func setSeen(_ isSeen: Bool) {
        let flag = isSeen ? "true" : "false"
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('life:seen', { detail: \(flag) }));",
            completionHandler: nil)
    }

    func refresh() {
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('life:refresh'));", completionHandler: nil)
    }

    func setSignInStage(network: String, label: String?) {
        var payload: [String: String] = ["network": network]
        if let label { payload["label"] = label }
        let json: String
        do {
            json = try HelperRead.json(payload)
        } catch {
            Self.log.error("Overview sign-in stage encode failed: \(error.localizedDescription, privacy: .public)")
            return
        }
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('life:sign-in-stage', { detail: \(json) }));",
            completionHandler: nil)
    }

    func stop() {
        waitTask?.cancel()
        waitTask = nil
        for task in actionTasks { task.cancel() }
        actionTasks = []
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView?.configuration.userContentController.removeAllScriptMessageHandlers()
        webView = nil
    }

    func handleMessage(_ body: [String: Any]) {
        guard let kind = body["kind"] as? String else { return }
        switch kind {
        case "show_setup":
            if let step = body["step"] as? String, !step.isEmpty {
                actions.showSetup(step)
            }
        case "permission":
            guard let permission = body["permission"] as? String, !permission.isEmpty else { return }
            actions.showSetup("permissions?row=\(permission)")
        case "sign_in":
            guard let network = body["network"] as? String, !network.isEmpty else { return }
            let title = (body["title"] as? String) ?? network
            let isDownloadingServer = (body["isDownloadingServer"] as? Bool) ?? false
            actions.signIn(network, title, isDownloadingServer) { [weak self] in
                self?.refresh()
            }
        case "import_recordings":
            let task = Task { @MainActor [weak self] in
                guard let self, let folder = await self.actions.chooseRecordings() else { return }
                await self.actions.importRecordings(folder)
                self.refresh()
            }
            actionTasks.append(task)
        case "retry":
            guard let part = body["part"] as? String, !part.isEmpty else { return }
            let node = body["node"] as? String
            let task = Task { @MainActor [weak self] in
                await self?.actions.retry(part, node)
                self?.refresh()
            }
            actionTasks.append(task)
        case "surface":
            if let surface = body["surface"] as? String,
                surface == "other" || surface == "activity" || surface == "settings"
            {
                actions.onSurface(surface)
            }
        default:
            Self.log.debug("Ignoring unknown overview bridge message")
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
            OverviewWebPolicy.isLoopback(message.frameInfo.request.url, matching: allowedOrigin),
            let body = message.body as? [String: Any]
        else { return }
        handleMessage(body)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let url = navigationAction.request.url
        if OverviewWebPolicy.isLoopback(url, matching: allowedOrigin) {
            decisionHandler(.allow)
            return
        }
        if let url, OverviewWebPolicy.isExternalWeb(url) {
            actions.openExternal(url)
        }
        decisionHandler(.cancel)
    }

    /// The page's file input: WebKit on macOS takes it as cancelled without this.
    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
    ) {
        Task {
            let file = await OverviewWindow.choose(
                message: "Choose your export", types: [.zip], canChooseFiles: true, canChooseDirectories: false)
            completionHandler(file.map { [$0] })
        }
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, OverviewWebPolicy.isExternalWeb(url) {
            actions.openExternal(url)
        }
        return nil
    }
}

/// Life's window once it is set up: one native macOS app window hosting the shared `/overview` web page in a
/// `WKWebView`, polling only while visible and releasing WebKit completely when closed.
@MainActor
enum OverviewWindow {
    private static let size = NSSize(width: 1100, height: 818)
    private static let smallest = NSSize(width: 980, height: 740)
    private static let largest = NSSize(width: 1680, height: 1200)
    private static let frameName = "Overview"

    private(set) static var window: NSWindow?
    private(set) static var webView: WKWebView?
    private(set) static var bridge: OverviewWebBridge?
    private(set) static var currentSurface: String?
    private(set) static var lastEndNotice: OverviewNotice?
    private static var observers: [any NSObjectProtocol] = []
    internal static var actionsOf: @MainActor (Supervisor) -> OverviewNativeActions = { .mac(supervisor: $0) }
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

    static func show(supervisor: Supervisor, openPanel: String? = nil) {
        if supervisor.currentRole == .helper {
            SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .helper)
            return
        }
        if focus() {
            if let openPanel { bridge?.openPanel(openPanel) }
            return
        }
        show(supervisor: supervisor, in: NSWindow.life(size, resizable: true), end: nil, panel: openPanel)
        window?.setFrameAutosaveName(frameName)
    }

    /// Setup's last page: the shared overview opens out of it in the window setup was in, grown around where it stood.
    static func take(_ setupWindow: NSWindow, supervisor: Supervisor, end: OverviewNotice) {
        if supervisor.currentRole == .helper {
            SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .helper)
            return
        }
        setupWindow.styleMask.insert(.resizable)
        show(supervisor: supervisor, in: setupWindow, end: end)
        let old = setupWindow.frame
        let grown = NSRect(
            x: old.midX - size.width / 2, y: old.midY - size.height / 2, width: size.width, height: size.height)
        let isStill = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        setupWindow.setFrame(fitting(grown, on: setupWindow.screen), display: true, animate: !isStill)
        setupWindow.setFrameAutosaveName(frameName)
    }

    internal static func show(
        supervisor: Supervisor, in window: NSWindow, end: OverviewNotice?, panel: String? = nil
    ) {
        let actions = actionsOf(supervisor)
        let bridge = OverviewWebBridge(actions: actions)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(bridge, name: OverviewWebBridge.handlerName)

        let webView = WKWebView(frame: window.contentRect(forFrameRect: window.frame), configuration: configuration)
        webView.setValue(false, forKey: "drawsBackground")
        webView.navigationDelegate = bridge
        webView.uiDelegate = bridge
        bridge.webView = webView

        window.contentView = webView
        window.contentMinSize = smallest
        window.contentMaxSize = largest
        if !window.isVisible {
            if !window.setFrameUsingName(frameName) { window.center() }
            window.setFrame(fitting(window.frame, on: window.screen), display: false)
        }
        self.window = window
        self.webView = webView
        self.bridge = bridge
        self.currentSurface = "other"
        self.lastEndNotice = end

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
        bridge.waitForStatusAndLoad(supervisor: supervisor, end: end, panel: panel)
    }

    internal static func recordSurface(_ surface: String) {
        currentSurface = surface
        if window?.occlusionState.contains(.visible) == true {
            UsageReporter.shared.enterSurface(surface)
        }
    }

    /// Read while it can be seen: never behind other windows, in the Dock, on another desktop or a locked screen.
    internal static func seen(_ isSeen: Bool) {
        bridge?.setSeen(isSeen)
        if isSeen {
            if let surface = currentSurface { UsageReporter.shared.enterSurface(surface) }
        } else {
            UsageReporter.shared.leaveCurrentSurface()
        }
    }

    /// Closed, it tears down `WKWebView` completely so WebKit drops its WebContent process and uses zero idle RAM.
    private static func letGo() {
        bridge?.stop()
        UsageReporter.shared.leaveCurrentSurface()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        let closed = window
        window = nil
        webView = nil
        bridge = nil
        currentSurface = nil
        lastEndNotice = nil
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
    static func choose(
        message: String, types: [UTType], canChooseFiles: Bool, canChooseDirectories: Bool = true
    ) async -> URL? {
        let panel = NSOpenPanel()
        panel.message = message
        panel.allowedContentTypes = types
        panel.canChooseFiles = canChooseFiles
        panel.canChooseDirectories = canChooseDirectories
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
