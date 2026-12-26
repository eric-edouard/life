import AppKit
import LifeAppCore
import LifeAppWire
import Observation
import ServiceManagement
import SwiftUI
import os

/// Life's setup window: the steps a Mac needs before Life runs on it (the approved design,
/// `docs/design/2026-11-28-onboarding`), at the step he last reached. One window kept between openings, a page per step
/// (`SetupSteps/`); sign-ins and payments open in his own browser, where his passwords are.
enum SetupWindow {
    /// The window and its model, kept between openings: opening setup again brings back the same one, with its place in the
    /// steps.
    @MainActor private static var window: NSWindow?
    @MainActor private(set) static var setup: Setup?
    @MainActor private static var closing: (any NSObjectProtocol)?

    /// Whether setup was unfinished when it opened: only then does its last page show.
    @MainActor private static var isFirstRun = false
    @MainActor internal static var activate: @MainActor () -> Void = {
        NSApp.unhide(nil)
        NSApp.activate()
    }

    @MainActor private static var isOpen = false
    /// The window while he can come back to it: closed, it is kept but not open.
    @MainActor static var open: NSWindow? { isOpen ? window : nil }

    /// Dock clicks and browser completions only restore a window that is still open.
    @MainActor @discardableResult
    static func focus() -> Bool {
        guard let open else { return false }
        front(open)
        return true
    }

    @MainActor
    private static func front(_ window: NSWindow) {
        if window.isMiniaturized { window.deminiaturize(nil) }
        activate()
        window.makeKeyAndOrderFront(nil)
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
        if !isOpen {
            isFirstRun =
                supervisor.info.map { Setup.needsSetup($0) } ?? !UserDefaults.standard.bool(forKey: Setup.reachedEnd)
        }
        isOpen = true
        let setup: Setup
        if let kept = self.setup {
            kept.openPage(step)
            setup = kept
        } else {
            setup = Setup(
                supervisor: supervisor, host: host ?? .mac(supervisor: supervisor), gateway: gateway, pageID: step)
            setup.onEnd = { ended($0, supervisor: supervisor) }
            setup.onBackupKey = {
                if let key = setup.backupKey {
                    Keychain.saveSyncedBackupKey(key, place: setup.folder?.name ?? "Backup")
                }
                if !isOpen { showUnsavedKey(supervisor: supervisor) }
            }
            setup.onPrepareMove = {
                Keychain.backfillSyncedBackupKey()
            }
            self.setup = setup
            if step == nil { setup.openPage(nil) }
        }
        let window = self.window ?? makeWindow(for: setup)
        self.window = window
        front(window)
        UsageReporter.shared.enterSurface("onboarding")
        Task { await setup.start() }
    }

    /// Setup at a recovery key he has not saved: nothing else shows it. False when there is none.
    @MainActor @discardableResult
    static func showUnsavedKey(supervisor: Supervisor) -> Bool {
        guard setup?.backupKey != nil else { return false }
        show(supervisor: supervisor, step: SetupStep.backup.rawValue)
        return true
    }

    @MainActor
    private static func makeWindow(for setup: Setup) -> NSWindow {
        let window = NSWindow.life(NSSize(width: Brand.Size.setupWidth, height: Brand.Size.setupHeight))
        window.contentView = NSHostingView(rootView: SetupView(setup: setup))
        window.center()
        // However it closes (his hand, a page that is done), the window stops reading the helper: nothing runs for a
        // window nobody sees.
        closing = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: window, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                isOpen = false
                setup.pause()
                UsageReporter.shared.leaveCurrentSurface()
            }
        }
        return window
    }

    /// Setup reached its end: the first time, its window becomes the map's, on setup's last page; a page opened later just
    /// closes, back to the map.
    @MainActor
    private static func ended(_ closingState: Setup.ClosingState, supervisor: Supervisor) {
        guard let window = open else { return }
        guard isFirstRun, OverviewWindow.window == nil else {
            window.close()
            OverviewWindow.show(supervisor: supervisor)
            return
        }
        isFirstRun = false
        isOpen = false
        setup?.pause()
        UsageReporter.shared.leaveCurrentSurface()
        if let closing { NotificationCenter.default.removeObserver(closing) }
        closing = nil
        self.window = nil
        OverviewWindow.take(window, supervisor: supervisor, end: .ended(closingState))
    }

    /// Whether any of the window shows on a screen: closed, minimized or covered, it doesn't.
    @MainActor static var isVisible: Bool { window?.occlusionState.contains(.visible) == true }

    /// Closed from the inside: the phone paired, and its step says this window closes.
    @MainActor
    static func close() {
        window?.close()
    }

    /// Recent enum-only setup timeline from the active setup window (used by MenuBar's `"Save diagnostics"`).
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
        setup?.pause()
        window?.close()
        window = nil
        setup = nil
        isOpen = false
        isFirstRun = false
    }
}

extension SetupHost {
    /// This Mac's: the helper, his default browser, the setup window, the app's own defaults.
    static func mac(supervisor: Supervisor) -> SetupHost {
        let progress = SetupProgress { await Helper.run($0) }
        return SetupHost(
            progress: progress,
            run: {
                $0.first == "connect-google" || $0 == ["backup", "unsaved-key"]
                    ? await Helper.runCancellable($0) : await Helper.run($0, input: $1)
            },
            stream: { await Helper.stream($0, $1) },
            streamInput: { await Helper.stream($0, input: $1, $2) },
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
            defaults: .standard,
            isWindowVisible: { SetupWindow.isVisible },
            unlockDaemonStatus: { unlockDaemonStatusOf(SMAppService.daemon(plistName: unlockDaemonPlist).status) },
            registerUnlockDaemon: {
                let service = SMAppService.daemon(plistName: unlockDaemonPlist)
                if service.status != .enabled && service.status != .requiresApproval {
                    do {
                        try service.register()
                    } catch {
                        Logger(subsystem: "app.life.mac", category: "login")
                            .error("Could not register the unlock daemon")
                    }
                }
                return unlockDaemonStatusOf(service.status)
            },
            openLoginItems: { SMAppService.openSystemSettingsLoginItems() })
    }

    private static let unlockDaemonPlist = "com.ericedouard.life.unlock.plist"

    private static func unlockDaemonStatusOf(_ status: SMAppService.Status) -> UnlockDaemonStatus {
        switch status {
        case .enabled: .enabled
        case .requiresApproval: .requiresApproval
        case .notRegistered: .notRegistered
        case .notFound: .notFound
        @unknown default: .notFound
        }
    }
}
