import AppKit
@preconcurrency import ApplicationServices
import CoreGraphics
import Darwin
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
    @MainActor private(set) static var window: NSWindow?
    @MainActor private(set) static var setup: Setup?
    @MainActor private static var closing: (any NSObjectProtocol)?

    /// Whether setup was unfinished when it opened: only then does its last page show.
    @MainActor private static var isFirstRun = false
    @MainActor internal static var activate: @MainActor () -> Void = {
        if NSApp.activationPolicy() != .regular {
            NSApp.setActivationPolicy(.regular)
        }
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
        window.orderFrontRegardless()
        window.makeKeyAndOrderFront(nil)
    }

    /// Setup, at the step he last reached or at `step`'s id (the menu's pairing step), and reading again while it is open.
    @MainActor
    static func show(
        supervisor: Supervisor,
        step: String? = nil,
        permissionRow: String? = nil,
        moveMode: MoveMode? = nil
    ) {
        show(supervisor: supervisor, step: step, permissionRow: permissionRow, host: nil, moveMode: moveMode)
    }

    @MainActor
    internal static func show(
        supervisor: Supervisor,
        step: String?,
        permissionRow: String? = nil,
        host: SetupHost?,
        gateway: (@MainActor @Sendable () -> (any WebAddressGateway)?)? = nil,
        moveMode: MoveMode? = nil
    ) {
        let isHelper = supervisor.currentRole == .helper
        let effectiveStep = isHelper ? SetupStep.move.rawValue : step
        let effectiveMoveMode = isHelper ? MoveMode.helper : moveMode
        if !isOpen {
            isFirstRun =
                !isHelper
                && effectiveStep == nil
                && (supervisor.info.map { Setup.needsSetup($0) }
                    ?? !UserDefaults.standard.bool(forKey: Setup.reachedEnd))
        }
        isOpen = true
        let setup: Setup
        if let kept = self.setup {
            kept.openPage(effectiveStep, permissionRow: isHelper ? nil : permissionRow)
            setup = kept
        } else {
            setup = Setup(
                supervisor: supervisor, host: host ?? .mac(supervisor: supervisor), gateway: gateway,
                pageID: effectiveStep, permissionRow: isHelper ? nil : permissionRow)
            setup.onEnd = { ended($0, supervisor: supervisor) }
            setup.onBackupKey = {
                if !isOpen { showUnsavedKey(supervisor: supervisor) }
            }
            self.setup = setup
            if effectiveStep == nil, !UserDefaults.standard.bool(forKey: Setup.returningFromSettings) {
                setup.openPage(nil)
            }
        }
        if let effectiveMoveMode { setup.openMove(mode: effectiveMoveMode) }
        let window = self.window ?? makeWindow(setup)
        self.window = window
        front(window)
        UsageReporter.shared.enterSurface("onboarding")
        if effectiveMoveMode != .helper {
            Task { await setup.start() }
        }
    }

    /// Setup at a recovery key he has not saved: nothing else shows it. False when there is none.
    @MainActor @discardableResult
    static func showUnsavedKey(supervisor: Supervisor) -> Bool {
        guard setup?.backupKey != nil else { return false }
        show(supervisor: supervisor, step: nil)
        return true
    }

    @MainActor internal static var makeWindow: @MainActor (Setup) -> NSWindow = defaultMakeWindow

    @MainActor
    private static func defaultMakeWindow(for setup: Setup) -> NSWindow {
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
                setup.cancelSettingsReturn()
                setup.pause()
                UsageReporter.shared.leaveCurrentSurface()
            }
        }
        return window
    }

    @MainActor static var openAfterSetup: (@MainActor () async -> Bool)?

    /// Setup reached its end: the first time, its window becomes the map's, on setup's last page; a page opened later just
    /// closes, back to the map.
    @MainActor
    private static func ended(_ closingState: Setup.ClosingState, supervisor: Supervisor) {
        guard let window = open else { return }
        guard let openAfterSetup else {
            finishNatively(closingState, supervisor: supervisor, window: window)
            return
        }
        Task {
            let opened = await openAfterSetup()
            guard open === window else { return }
            if opened { window.close() } else { finishNatively(closingState, supervisor: supervisor, window: window) }
        }
    }

    @MainActor
    private static func finishNatively(_ closingState: Setup.ClosingState, supervisor: Supervisor, window: NSWindow) {
        guard isFirstRun, setup?.endedFirstRun == true, OverviewWindow.window == nil else {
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
        let progress = SetupProgress { await Helper.runCancellable($0, timeout: .seconds(15)) }
        return SetupHost(
            progress: progress,
            run: {
                if $0 == ["move", "discover"] || $0 == ["computer-screen", "status"] || $0 == ["settings"] {
                    return await Helper.runCancellable($0, timeout: .seconds(5))
                }
                return $0.first == "connect-google" || $0 == ["backup", "unsaved-key"]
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
            openLoginItems: { SMAppService.openSystemSettingsLoginItems() },
            readPermissions: { await readMacPermissions(includeQuick: $0) },
            askPermission: { id, state in await askMacPermission(id, currentState: state) },
            clearPermission: { await clearMacPermission($0) },
            systemSettingsVisits: { systemSettingsVisits },
            launchID: launchID,
            reopenApp: { relaunchLifeApp() })
    }

    private static let unlockDaemonPlist = "com.ericedouard.life.unlock.plist"

    /// Reads all ten macOS permissions directly from Life.app's own runtime (works before `init`, never SSH).
    @MainActor
    static func readMacPermissions(includeQuick: Bool) async -> PermissionsSnapshot {
        var states: [PermissionID: PermissionState] = [:]
        var freshScreenRecording = PermissionState.fail

        // 1. Full Disk Access: direct TCC.db readability check in Life.app's own process.
        let fd = Darwin.open("/Library/Application Support/com.apple.TCC/TCC.db", O_RDONLY)
        if fd >= 0 {
            Darwin.close(fd)
            states[.fullDiskAccess] = .on
        } else {
            states[.fullDiskAccess] = errno == EPERM || errno == EACCES ? .off : .fail
        }

        // 2. Screen & System Audio Recording
        states[.screenRecording] = CGPreflightScreenCaptureAccess() ? .on : .off

        // 3. Accessibility / Device Control and Data Access
        states[.accessibility] = AXIsProcessTrusted() ? .on : .off

        // 4. Login Items (main app only; unlock helper asks on its own page)
        states[.loginItems] = SMAppService.mainApp.status == .enabled ? .on : .off

        // 5-10. Six quick permissions via bundled `life-eventkit` (inherits Life.app's responsible app TCC identity).
        let eventKitURL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life-eventkit")
        if includeQuick && FileManager.default.isExecutableFile(atPath: eventKitURL.path) {
            let ran = await Helper.runCancellable(
                executable: eventKitURL, ["access", "status"], environment: Helper.toolEnvironment, timeout: .seconds(5)
            )
            if ran.code == 0 {
                do {
                    let raw = try EventKitAccessWire.decodeStatus(from: Data(ran.out.utf8))
                    for id in PermissionID.quick {
                        states[id] = PermissionState.fromEventKit(raw[id.rawValue])
                    }
                    freshScreenRecording = .fromEventKit(raw[PermissionID.screenRecording.rawValue])
                } catch {
                    Logger(subsystem: "app.life.mac", category: "setup")
                        .error("life-eventkit status decode failed: \(error.localizedDescription, privacy: .public)")
                    for id in PermissionID.quick { states[id] = .fail }
                }
            } else {
                for id in PermissionID.quick { states[id] = .fail }
            }
        } else {
            for id in PermissionID.quick { states[id] = .fail }
        }

        // Check whether Apple Mail's local store exists when Full Disk Access is on (not a permission gap).
        var mailNeverOpened = false
        if includeQuick && states[.fullDiskAccess] == .on {
            let mailDir = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Mail")
            mailNeverOpened = !FileManager.default.fileExists(atPath: mailDir.path)
        }

        let sessionDict = CGSessionCopyCurrentDictionary() as? [String: Any]
        let isLocked = (sessionDict?["CGSSessionScreenIsLocked"] as? Bool) == true

        return PermissionsSnapshot(
            states: states, isMacLocked: isLocked, mailNeverOpened: mailNeverOpened,
            freshScreenRecording: freshScreenRecording)
    }

    @MainActor
    private static var promptedPermissions: Set<PermissionID> = []

    private static let launchID = UUID().uuidString
    @MainActor
    private static var systemSettingsVisits = 0

    /// Called once as Life opens, before any window: a visit made with no window open counts too.
    @MainActor
    static func countSystemSettingsVisits() -> any NSObjectProtocol {
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            guard app?.bundleIdentifier == "com.apple.systempreferences" else { return }
            MainActor.assumeIsolated { systemSettingsVisits += 1 }
        }
    }

    /// Clears Life's own entry, by its own bundle id, for one permission: the next ask starts fresh.
    @MainActor
    private static func clearMacPermission(_ id: PermissionID) async -> Bool {
        guard let args = id.clearArguments(bundleID: Bundle.main.bundleIdentifier) else { return false }
        let ran = await Helper.runCancellable(
            executable: URL(filePath: "/usr/bin/tccutil"), args,
            environment: Helper.toolEnvironment, timeout: .seconds(10))
        guard ran.code == 0 else {
            Logger(subsystem: "app.life.mac", category: "setup")
                .error("Could not clear \(id.rawValue, privacy: .public): \(ran.code)")
            return false
        }
        promptedPermissions.remove(id)
        return true
    }

    /// The second Mac's Allow for its screen, read by a new process: this one keeps macOS's first answer until it quits.
    @MainActor
    static func allowScreenOnSecondMac() async {
        let missing = await Helper.satelliteStatus()?.missingPermissions
        switch ScreenAllowStep(missing: missing, hasAsked: promptedPermissions.contains(.screenRecording)) {
        case .nothing: return
        case .openSettings: await askMacPermission(.screenRecording, currentState: .denied)
        case .clearThenAsk:
            let isCleared = await clearMacPermission(.screenRecording)
            await askMacPermission(.screenRecording, currentState: isCleared ? .off : .denied)
        }
    }

    /// Prompts for or opens System Settings for a single permission row from Life.app's own runtime.
    @MainActor
    private static func askMacPermission(_ id: PermissionID, currentState: PermissionState) async {
        switch id {
        case .fullDiskAccess:
            if let url = id.settingsPaneURL { Browser.open(url) }
        case .screenRecording:
            let alreadyPrompted = !promptedPermissions.insert(.screenRecording).inserted
            if alreadyPrompted || currentState == .denied {
                if let url = id.settingsPaneURL { Browser.open(url) }
            } else {
                _ = CGRequestScreenCaptureAccess()
            }
        case .accessibility:
            let alreadyPrompted = !promptedPermissions.insert(.accessibility).inserted
            if alreadyPrompted || currentState == .denied {
                if let url = id.settingsPaneURL { Browser.open(url) }
            } else {
                let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
            }
        case .loginItems:
            if SMAppService.mainApp.status == .notRegistered {
                do {
                    try SMAppService.mainApp.register()
                } catch {
                    Logger(subsystem: "app.life.mac", category: "login")
                        .error("login item register failed: \(error.localizedDescription, privacy: .public)")
                }
            }
            if SMAppService.mainApp.status != .enabled {
                SMAppService.openSystemSettingsLoginItems()
            }
        case .contacts, .calendars, .reminders, .photos, .messages:
            if currentState == .denied {
                if let url = id.settingsPaneURL { Browser.open(url) }
                return
            }
            let eventKitURL = Bundle.main.bundleURL.appending(path: "Contents/Helpers/life-eventkit")
            guard FileManager.default.isExecutableFile(atPath: eventKitURL.path) else {
                if let url = id.settingsPaneURL { Browser.open(url) }
                return
            }
            _ = await Helper.run(
                executable: eventKitURL, ["access", "ask", "--of=\(id.rawValue)"], environment: Helper.toolEnvironment)
        }
    }

    @MainActor
    private static func relaunchLifeApp() {
        guard let attempt = SetupWindow.setup?.permissionAttempt else { return }
        Task { @MainActor in
            let ready = await RunningLife.requestRelaunch {
                guard !Task.isCancelled, SetupWindow.open != nil, SetupWindow.setup?.permissionAttempt == attempt,
                    UserDefaults.standard.bool(forKey: Setup.returningFromSettings)
                else { return false }
                let config = NSWorkspace.OpenConfiguration()
                config.createsNewApplicationInstance = true
                do {
                    let child = try await NSWorkspace.shared.openApplication(
                        at: Bundle.main.bundleURL, configuration: config)
                    guard !Task.isCancelled else { return false }
                    return await RunningLife.waitForReplacement(child)
                } catch { HelperRead.log(error) }
                return false
            }
            guard SetupWindow.open != nil, SetupWindow.setup?.permissionAttempt == attempt,
                UserDefaults.standard.bool(forKey: Setup.returningFromSettings)
            else {
                if ready == true { RunningLife.cancelRelaunch() }
                return
            }
            if ready == true { RunningLife.terminateForReplacement() }
            if ready != nil { SetupWindow.setup?.reportReopenFailure() }
        }
    }

    @MainActor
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
