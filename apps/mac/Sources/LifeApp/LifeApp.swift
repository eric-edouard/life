import AppKit
import LifeAppCore
import LifeAppWire
import ServiceManagement
import Sparkle
import SwiftUI
import os

/// Sparkle, when the bundle carries the release key (`scripts/packaging/app.ts`, `LIFE_SPARKLE_KEY`): a build without one never
/// looks for updates. Started once the helper answered, so his `updateChecks` setting decides, never Sparkle's own ask.
@MainActor let updates: SPUStandardUpdaterController? = {
    let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? ""
    return key.isEmpty
        ? nil : SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: nil, userDriverDelegate: nil)
}()

/// The menu-bar app: starts Life when it launches (at login too), shows what needs him in its menu (`MenuBar`), and
/// opens setup by itself while Life isn't set up or no phone is paired.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var workspaceObservers: [any NSObjectProtocol] = []
    private var loginChange: Task<Void, Never>?
    let supervisor: Supervisor

    override init() {
        supervisor = Supervisor(
            readInfo: { await Helper.info() }, process: Helper.supervisedProcess,
            refreshVoice: { await Helper.run(["voice", "start", "--refresh"]).code })
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Unknown status never opens setup. Apply launch settings after the first successful read, including a retry.
        supervisor.onOpenAtLogin = { [weak self] on in self?.applyLoginSetting(on) }
        supervisor.onFirstInfo = { [weak self] info in
            guard let self else { return }
            self.applyLaunchSettings(info)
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
        Task { await supervisor.start() }
    }

    private func applyLaunchSettings(_ info: LifeAppWire.Info) {
        Task {
            // His setting, read at launch; it overwrites a "no" Sparkle stored before. No answer from the helper: no checks.
            updates?.updater.automaticallyChecksForUpdates = info.updateChecks
            updates?.startUpdater()
            if !info.started || !info.phonePaired {
                SetupWindow.show(supervisor: supervisor)
            }
        }
    }

    private func applyLoginSetting(_ on: Bool) {
        let previous = loginChange
        loginChange = Task {
            await previous?.value
            guard supervisor.info?.openAtLogin == on else { return }
            do {
                if on { try SMAppService.mainApp.register() } else { try await SMAppService.mainApp.unregister() }
            } catch {
                Logger(subsystem: "app.life.mac", category: "login").error("Could not change the login item")
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        for observer in workspaceObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        workspaceObservers = []
        supervisor.stop()
    }

    /// A Mac step opened from his phone, Ask Life or the terminal (`openMacStep`, `host/setup/mac-steps.ts`):
    /// `life-setup://<page>` opens setup's window at that page, where he takes the key or sign-in.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls where url.scheme == "life-setup" {
            SetupWindow.show(supervisor: supervisor, step: url.host)
        }
    }
}

@main
struct LifeApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private var supervisor: Supervisor { delegate.supervisor }

    var body: some Scene {
        MenuBarExtra {
            MenuBar(supervisor: supervisor)
        } label: {
            MenuBarIcon(broken: supervisor.isBroken)
        }
        .menuBarExtraStyle(.window)
    }
}
