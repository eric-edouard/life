import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import WebKit

enum NetworkSignInWindow {
    @MainActor private static var window: NSWindow?
    @MainActor private static var flow: NetworkSignIn?
    @MainActor private static var closeObserver: (any NSObjectProtocol)?
    /// Life becoming or leaving the active app: the window floats only while Life is in front (`float`).
    @MainActor private static var activeObservers: [any NSObjectProtocol] = []

    /// Above every other Life window (setup, brought forward by the menu, a `life-setup://` link or his click) while Life
    /// is the active app, back to the normal level when he switches away, so it never covers another app's windows (his
    /// mail or Messages, for a code). Both windows are plain `.normal` windows otherwise, and the last ordered front wins.
    @MainActor
    private static func float(_ win: NSWindow) {
        win.level = NSApp.isActive ? .floating : .normal
        let center = NotificationCenter.default
        activeObservers = [
            center.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) {
                [weak win] _ in MainActor.assumeIsolated { win?.level = .floating }
            },
            center.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) {
                [weak win] _ in MainActor.assumeIsolated { win?.level = .normal }
            },
        ]
    }

    @MainActor
    private static func stopFloating() {
        for observer in activeObservers { NotificationCenter.default.removeObserver(observer) }
        activeObservers = []
    }

    @MainActor
    static func show(
        network: String, title: String, isDownloadingServer: Bool = false, supervisor: Supervisor,
        progress: SetupProgress? = nil, onDone: (@MainActor () -> Void)? = nil
    ) {
        // Suppress duplicate clicks while a sign-in for the same network is already in flight: focus the active window.
        if let active = flow, active.network == network, active.isInFlight, let existing = window {
            NSApp.activate()
            existing.makeKeyAndOrderFront(nil)
            return
        }
        close()
        // The same answer that lists the networks carries their words.
        guard let words = supervisor.info?.setup.messaging?.signIn else {
            OverviewWindow.bridge?.setSignInStage(network: network, label: nil)
            return
        }
        let signIn = NetworkSignIn(
            network: network,
            words: words,
            isDownloadingServer: isDownloadingServer,
            progress: progress,
            streamingCall: { request, onStage in
                guard let status = await MainActor.run(body: { supervisor.info?.status }) else {
                    throw NetworkSignInError.unreachable
                }
                return try await status.signInToNetwork(request, onStage: onStage)
            }
        )
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.signInCompactWidth, height: Brand.Size.signInStandard),
            styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
        win.appearance = NSAppearance(named: .darkAqua)
        win.title = MessagingWords.on(words.title, app: title)
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.backgroundColor = Brand.windowBackground
        win.isReleasedWhenClosed = false
        signIn.onStageChange = { [weak win] stage in
            switch stage {
            case "opening_browser":
                OverviewWindow.bridge?.setSignInStage(network: network, label: "Opening…")
            case "waiting_in_chrome":
                OverviewWindow.bridge?.setSignInStage(network: network, label: "Waiting in Chrome…")
            case "verifying":
                OverviewWindow.bridge?.setSignInStage(network: network, label: "Verifying…")
                NSApp.activate()
                win?.makeKeyAndOrderFront(nil)
            case "done":
                OverviewWindow.bridge?.setSignInStage(network: network, label: "First sync…")
                NSApp.activate()
                win?.makeKeyAndOrderFront(nil)
            case nil:
                OverviewWindow.bridge?.setSignInStage(network: network, label: nil)
            default:
                break
            }
        }
        win.contentView = NSHostingView(
            rootView: NetworkSignInView(
                title: title,
                flow: signIn,
                supervisor: supervisor,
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
                flow = nil
                window = nil
                if let obs = closeObserver {
                    NotificationCenter.default.removeObserver(obs)
                    closeObserver = nil
                }
                stopFloating()
                OverviewWindow.bridge?.setSignInStage(network: network, label: nil)
                Task {
                    await supervisor.refreshIntegrations()
                    if succeeded {
                        await supervisor.restart()
                        onDone?()
                        OverviewWindow.bridge?.refresh()
                        OverviewWindow.focus()
                    }
                }
            }
        }
        NSApp.activate()
        float(win)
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
        stopFloating()
    }
}
