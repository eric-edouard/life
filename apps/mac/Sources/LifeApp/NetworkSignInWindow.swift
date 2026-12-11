import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import WebKit

enum NetworkSignInWindow {
    @MainActor private static var window: NSWindow?
    @MainActor private static var flow: NetworkSignIn?
    @MainActor private static var closeObserver: (any NSObjectProtocol)?

    @MainActor
    static func show(network: String, title: String, supervisor: Supervisor, onDone: (@MainActor () -> Void)? = nil) {
        close()
        let signIn = NetworkSignIn(network: network) { request in
            guard let status = await MainActor.run(body: { supervisor.info?.status }) else {
                throw NetworkSignInError.unreachable
            }
            return try await status.signInToNetwork(request)
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.signInCompactWidth, height: Brand.Size.signInStandard),
            styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
        win.appearance = NSAppearance(named: .darkAqua)
        win.title = "Connect \(title)"
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.backgroundColor = Brand.windowBackground
        win.isReleasedWhenClosed = false
        win.contentView = NSHostingView(
            rootView: NetworkSignInView(
                title: title,
                flow: signIn,
                onWebMode: { [weak win] web in
                    guard let win else { return }
                    let size =
                        web
                        ? NSSize(width: Brand.Size.signInStandard, height: Brand.Size.signInExpandedHeight)
                        : NSSize(width: Brand.Size.signInCompactWidth, height: Brand.Size.signInStandard)
                    if win.contentLayoutRect.size != size { win.setContentSize(size) }
                },
                onClose: { [weak win] in win?.close() }
            )
        )
        win.center()
        self.window = win
        self.flow = signIn
        self.closeObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: win, queue: .main
        ) { [weak win] _ in
            MainActor.assumeIsolated {
                let succeeded = signIn.phase == .done
                signIn.stop()
                // Synchronously dismantle NSHostingView/MacSignInWebView so WKWebView and its non-persistent data store tear down on close.
                win?.contentView = nil
                self.flow = nil
                self.window = nil
                if let obs = self.closeObserver {
                    NotificationCenter.default.removeObserver(obs)
                    self.closeObserver = nil
                }
                Task {
                    await supervisor.refreshIntegrations()
                    if succeeded {
                        await supervisor.restart()
                        onDone?()
                    }
                }
            }
        }
        NSApp.activate()
        win.makeKeyAndOrderFront(nil)
        signIn.start()
    }

    @MainActor
    static func close() {
        flow?.stop()
        window?.contentView = nil
        window?.close()
        flow = nil
        window = nil
        if let obs = closeObserver {
            NotificationCenter.default.removeObserver(obs)
            closeObserver = nil
        }
    }
}
