import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery
import ServiceManagement
import SwiftUI
import os

/// The menu-bar app: starts Life when it launches (at login too), shows what needs him in its menu (`MenuBar`), and
/// opens setup by itself while Life isn't set up or no phone is paired.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var workspaceObservers: [any NSObjectProtocol] = []
    private var loginChange: Task<Void, Never>?
    let supervisor: Supervisor
    let updates = MacUpdates.release()

    override init() {
        supervisor = Supervisor(
            admitStartup: { await Helper.run(["admit"]).code },
            startGatewayBeforeAdmission: true,
            readInfo: { await Helper.info() }, process: Helper.supervisedProcess,
            refreshVoice: { await Helper.run(["voice", "start", "--refresh"]).code },
            readEmbedderModel: { await $0.status.embedderModel() },
            setSemanticModelAction: { info, enabled in await info.status.setSemanticModel(enabled: enabled) })
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Run from its disk image or a translocated copy: move to Applications before anything points at this path.
        let place = MoveToApplications.plan()
        guard place == .stay else {
            // One hop only: a Life this move already opened that still isn't in place asks him to move it by hand.
            if ProcessInfo.processInfo.arguments.contains(MoveToApplications.relaunched) {
                MoveToApplications.showMoveByHand()
            } else {
                MoveToApplications.follow(place)
            }
            return
        }
        // Unknown status never opens setup. Apply launch settings after the first successful read, including a retry.
        updates?.supervisor = supervisor
        supervisor.onOpenAtLogin = { [weak self] on in self?.applyLoginSetting(on) }
        supervisor.onOpenLoginItems = { SMAppService.openSystemSettingsLoginItems() }
        supervisor.onUpdateChecks = { [weak self] on in self?.updates?.apply(automatic: on) }
        let returning = UserDefaults.standard.bool(forKey: Setup.returningFromSettings)
        if returning {
            let kept = UserDefaults.standard.string(forKey: Setup.keptStep)
            UserDefaults.standard.removeObject(forKey: Setup.returningFromSettings)
            SetupWindow.show(supervisor: supervisor, step: kept)
        }
        supervisor.onFirstInfo = { [weak self] info in
            guard let self, !returning, Setup.needsSetup(info) else { return }
            SetupWindow.show(supervisor: self.supervisor, step: Setup.unsavedKeyPage(info)?.rawValue)
        }
        let center = NSWorkspace.shared.notificationCenter
        workspaceObservers = [
            center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.supervisor.willSleep() }
            },
            center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in await self?.supervisor.didWake() }
            },
        ]
        Task {
            if Bundle.main.bundleURL.path == Files.app.path { await Self.healUpdate() }
            await supervisor.start()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !SetupWindow.focus(), let info = supervisor.info, Setup.needsSetup(info) {
            SetupWindow.show(supervisor: supervisor, step: Setup.unsavedKeyPage(info)?.rawValue)
        }
        return false
    }

    @concurrent nonisolated private static func healUpdate() async { Transaction.heal() }

    private func applyLoginSetting(_ on: Bool) {
        let previous = loginChange
        loginChange = Task {
            await previous?.value
            guard supervisor.info?.openAtLogin == on else { return }
            let needsApproval = await Self.syncLoginItem(
                enabled: on,
                status: { SMAppService.mainApp.status },
                register: { try SMAppService.mainApp.register() },
                unregister: { try await SMAppService.mainApp.unregister() })
            supervisor.loginItemNeedsApproval = needsApproval
        }
    }

    /// Registers or unregisters the macOS Login Item and reports whether user approval in Login Items is needed.
    /// Development/unsigned builds (`.notFound`) log registration failures without showing bogus Login Items approval prompts.
    internal static func syncLoginItem(
        enabled: Bool,
        status: () -> SMAppService.Status,
        register: () throws -> Void,
        unregister: () async throws -> Void
    ) async -> Bool {
        if enabled {
            let current = status()
            if current == .enabled { return false }
            if current == .requiresApproval { return true }
            do {
                try register()
            } catch {
                Logger(subsystem: "app.life.mac", category: "login").error("Could not register the login item")
                return status() == .requiresApproval
            }
            return status() == .requiresApproval
        }
        if status() != .notRegistered {
            do {
                try await unregister()
            } catch {
                Logger(subsystem: "app.life.mac", category: "login").error("Could not unregister the login item")
            }
        }
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        for observer in workspaceObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        workspaceObservers = []
        supervisor.stop()
    }

    /// A Mac step opened from his phone, Ask Life or the terminal (`openMacSetupStep`, `host/setup/mac-steps.ts`):
    /// `life-setup://<page>` opens setup's window at that page, where he takes the key or sign-in.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "life-setup" {
            SetupWindow.show(supervisor: supervisor, step: url.host)
        }
    }
}

private struct LifeMenuBarLabel: View {
    let broken: Bool
    @ObservedObject var updates: MacUpdates

    var body: some View {
        MenuBarIcon(broken: broken, hasUpdate: updates.hasUpdate)
    }
}

@main
struct LifeApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private var supervisor: Supervisor { delegate.supervisor }

    var body: some Scene {
        MenuBarExtra {
            MenuBar(supervisor: supervisor, updates: delegate.updates)
        } label: {
            if let updates = delegate.updates {
                LifeMenuBarLabel(broken: supervisor.isBroken, updates: updates)
            } else {
                MenuBarIcon(broken: supervisor.isBroken)
            }
        }
        .menuBarExtraStyle(.window)
    }
}
