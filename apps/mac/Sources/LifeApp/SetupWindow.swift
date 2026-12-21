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
    @MainActor private static var activeObserver: (any NSObjectProtocol)?

    internal struct PolicyAdapter {
        internal var current: @MainActor () -> NSApplication.ActivationPolicy
        internal var set: @MainActor (NSApplication.ActivationPolicy) -> Void
        internal var activate: @MainActor () -> Void
    }

    @MainActor internal static var policy: PolicyAdapter = .init(
        current: { NSApp.activationPolicy() },
        set: { _ = NSApp.setActivationPolicy($0) },
        activate: {
            NSApp.unhide(nil)
            NSApp.activate()
        }
    )

    @MainActor private static var priorPolicy: NSApplication.ActivationPolicy?

    /// Dock clicks and browser completions only restore a window that is still open.
    @MainActor @discardableResult
    static func focus() -> Bool {
        guard priorPolicy != nil, let window else { return false }
        if window.isMiniaturized { window.deminiaturize(nil) }
        policy.activate()
        window.makeKeyAndOrderFront(nil)
        return true
    }

    /// Setup, at the step he last reached or at `step`'s id (the menu's pairing step), and reading again while it is open.
    @MainActor
    static func show(supervisor: Supervisor, step: String? = nil) {
        show(supervisor: supervisor, step: step, host: nil)
    }

    @MainActor
    internal static func show(
        supervisor: Supervisor,
        step: String?,
        host: SetupHost?,
        gateway: (@MainActor @Sendable () -> (any WebAddressGateway)?)? = nil
    ) {
        if priorPolicy == nil {
            priorPolicy = policy.current()
            policy.set(.regular)
        }
        if window != nil, let setup {
            if activeObserver == nil {
                activeObserver = NotificationCenter.default.addObserver(
                    forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
                ) { _ in
                    Task { @MainActor in await setup.refresh() }
                }
            }
            setup.openPage(step)
            focus()
            Task { await setup.start() }
            return
        }
        let setup = Setup(
            supervisor: supervisor, host: host ?? .mac(supervisor: supervisor), gateway: gateway, pageID: step)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView], backing: .buffered, defer: false)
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
        // Recheck permissions (e.g. Full Disk Access) immediately when returning to Life from System Settings.
        if let activeObserver { NotificationCenter.default.removeObserver(activeObserver) }
        activeObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in
            Task { @MainActor in await setup.refresh() }
        }
        // However it closes (his hand, the phone pairing), the window stops reading the helper: nothing runs for a window
        // nobody sees.
        NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: window, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                if let observer = activeObserver {
                    NotificationCenter.default.removeObserver(observer)
                    activeObserver = nil
                }
                setup.pause()
                if let priorPolicy { policy.set(priorPolicy) }
                priorPolicy = nil
            }
        }
        focus()
        Task { await setup.start() }
    }

    /// Closed from the inside: the phone paired, and its step says this window closes.
    @MainActor
    static func close() {
        window?.close()
    }

    /// Recent enum-only setup timeline from the active setup window (used by MenuBar's `"Copy diagnostics…"`).
    @MainActor
    static var recentDiagnosticsEvents: [DiagnosticsExport.EventRecord] {
        setup?.host.progress.recentEvents ?? []
    }

    @MainActor
    static var currentStep: SetupStep? {
        setup?.step
    }

    /// Test-only reset to discard the cached singleton window between isolated rendered UI tests.
    @MainActor
    internal static func resetForTesting() {
        if let observer = activeObserver {
            NotificationCenter.default.removeObserver(observer)
            activeObserver = nil
        }
        setup?.pause()
        window?.close()
        window = nil
        setup = nil
        priorPolicy = nil
        policy = .init(
            current: { NSApp.activationPolicy() },
            set: { _ = NSApp.setActivationPolicy($0) },
            activate: {
                NSApp.unhide(nil)
                NSApp.activate()
            }
        )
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
            activate: { SetupWindow.focus() },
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
