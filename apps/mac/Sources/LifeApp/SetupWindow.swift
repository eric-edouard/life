import AppKit
import LifeAppCore
import LifeAppWire
import Observation
import SwiftUI

/// Life's setup window: the steps a Mac needs before Life runs on it (the approved design,
/// `docs/design/2026-11-28-onboarding`), at the step he last reached. One window kept between openings, a page per step
/// (`SetupSteps/`); sign-ins and payments open in his own browser, where his passwords are.
enum SetupWindow {
    /// The window and its model, kept between openings: opening setup again brings back the same one, with its place in the
    /// steps.
    @MainActor private static var window: NSWindow?
    @MainActor private static var setup: Setup?

    /// Setup, at the step he last reached or at `step`'s id (the menu's pairing step), and reading again while it is open.
    @MainActor
    static func show(supervisor: Supervisor, step: String? = nil) {
        if let window, let setup {
            setup.openPage(step)
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
            Task { await setup.start() }
            return
        }
        let setup = Setup(
            supervisor: supervisor, host: .mac(supervisor: supervisor), pageID: step)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.title = "Life"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = Brand.windowBackground
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SetupView(setup: setup))
        window.center()
        self.window = window
        self.setup = setup
        // However it closes (his hand, the phone pairing), the window stops reading the helper: nothing runs for a window
        // nobody sees.
        NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: window, queue: .main
        ) { _ in MainActor.assumeIsolated { setup.pause() } }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        Task { await setup.start() }
    }

    /// Closed from the inside: the phone paired, and its step says this window closes.
    @MainActor
    static func close() {
        window?.close()
    }
}

extension SetupHost {
    /// This Mac's: the helper, his default browser, the setup window, the app's own defaults.
    static func mac(supervisor: Supervisor) -> SetupHost {
        let progress = SetupProgress { await Helper.run($0) }
        return SetupHost(
            progress: progress,
            run: { await Helper.run($0, input: $1) },
            stream: { await Helper.stream($0, $1) },
            computer: { await Helper.computer() },
            languageMode: { await Helper.languageMode(languages: $0, capable: $1) },
            // No signed-in iCloud account is normal: leave the optional email empty; Helper logs command errors.
            icloudAccounts: {
                await Helper.run(
                    executable: URL(filePath: "/usr/bin/env"), ["defaults", "read", "MobileMeAccounts", "Accounts"],
                    environment: Helper.toolEnvironment
                ).out
            },
            open: { Browser.open($0) },
            activate: { NSApp.activate() },
            closeWindow: { SetupWindow.close() },
            signIn: { network, title, isDownloadingServer, done in
                NetworkSignInWindow.show(
                    network: network, title: title, isDownloadingServer: isDownloadingServer, supervisor: supervisor,
                    progress: progress, onDone: done)
            },
            qrImage: { QR.image($0) },
            defaults: .standard)
    }
}
