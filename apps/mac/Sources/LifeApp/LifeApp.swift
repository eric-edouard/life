import AppKit
import LifeAppCore
import LifeAppWire
import MacRecovery
import ServiceManagement
import SwiftUI
import UnlockRules
import os

/// Life.app: starts Life when it launches (at login too), shows what needs him in its menu (`MenuBar`), and opens its window
/// or the embedded app when he launches it himself or clicks it in the Dock.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var workspaceObservers: [any NSObjectProtocol] = []
    private var loginChange: Task<Void, Never>?
    private var unlockDaemonChange: Task<Void, Never>?
    private var unlockDaemonRepair = UnlockDaemonRepair()
    private static let unlockDaemonPlist = "com.ericedouard.life.unlock.plist"
    private static let supersededUnlockDaemonPlist = "com.ericedouard.life.unlock.daemon.plist"
    let supervisor: Supervisor
    let updates = MacUpdates.release()
    private let launcher = AppLauncher()
    private var healing: Task<Void, Never>?
    private var role: MacRole { MacRole.at(Helper.support) }
    /// The window opened before the helper said whether setup is finished: the first answer corrects it.
    private var isGuessing = false
    /// Whether host callbacks, updater and sleep observers have been wired for this process.
    internal private(set) var isHostWired = false
    /// This is the one Life that runs (`OneLife`). Until then nothing opens, and links wait.
    private var isRunning = false
    private var links: [URL] = []
    /// Said once per run why the app itself didn't open.
    private var hasToldProblem = false
    private lazy var helperUpdates = HelperUpdates(
        releaseFeed: HelperUpdates.releaseFeed(
            bundled: updates == nil ? nil : Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String))
    private lazy var helperMac = HelperMac(
        .init(
            role: { [weak self] in self?.role ?? .host },
            retireHost: { [weak self] in self?.becomeHelper() ?? false },
            readStatus: { await Helper.satelliteStatus() },
            openAtLogin: { on in
                _ = await Self.syncLoginItem(
                    enabled: on,
                    status: { SMAppService.mainApp.status },
                    register: { try SMAppService.mainApp.register() },
                    unregister: { try await SMAppService.mainApp.unregister() })
            },
            restartCollector: {
                let args = ["satellite", "install-agent"]
                let code = await Helper.runSatellite(args).code
                Helper.logSatellite(args, code: code)
                return code == 0
            },
            follow: { [weak self] in await self?.helperUpdates.follow($0) }))
    private var storageLoop: Task<Void, Never>?
    private var helperLoop: Task<Void, Never>?
    private(set) lazy var quitting = Quitting(
        stop: { [supervisor] in
            UserDefaults.standard.removeObject(forKey: Setup.returningFromSettings)
            UserDefaults.standard.removeObject(forKey: Setup.returningPermissionRow)
            UserDefaults.standard.removeObject(forKey: Setup.returningPage)
            UserDefaults.standard.removeObject(forKey: Setup.returningOrigin)
            supervisor.stop()
        },
        lift: { [weak self] in
            // A locked folder says nothing of the role, and nothing may write there.
            guard await self?.shouldLiftNeverSleep == true else { return }
            _ = await Helper.run(["settings", "never-sleep", "lift"])
        }, terminate: { NSApp.terminate(nil) })

    var shouldLiftNeverSleep: Bool {
        isRunning && LifeStorage.live.isReady && role == .host
    }

    override init() {
        supervisor = Supervisor(
            role: { MacRole.at(Helper.support) },
            admitStartup: { await Helper.runCancellable(["admit"], timeout: .seconds(60)).code },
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
            if ProcessInfo.processInfo.arguments.contains(LaunchArgument.relaunched) {
                MoveToApplications.showMoveByHand()
            } else {
                MoveToApplications.follow(place)
            }
            return
        }
        let updated = LaunchOrigin.takeUpdate()
        let origin = LaunchOrigin.of(
            NSAppleEventManager.shared().currentAppleEvent, arguments: ProcessInfo.processInfo.arguments,
            updated: updated?.at)
        let reopens =
            updated?.hadWindow == true || ProcessInfo.processInfo.arguments.contains(LaunchArgument.reopensWindow)
        if RunningLife.mayRun(with: RunningLife.takeLock()) {
            openThenRun(origin, reopens: reopens)
            return
        }
        Task {
            if await RunningLife.settle(showsLife: origin != .machine, links: { links }) {
                openThenRun(origin, reopens: reopens)
            } else {
                // The mark belongs to the Life an update opens, not to this one.
                if let updated { LaunchOrigin.markUpdate(now: updated.at, hadWindow: updated.hadWindow) }
                NSApp.terminate(nil)
            }
        }
    }

    /// Life's folder first: which role this Mac has, and all of Life's state, is inside it.
    private func openThenRun(_ origin: LaunchOrigin, reopens: Bool) {
        // A later launch ends a Life that doesn't answer, and opening the folder may take longer than it waits.
        RunningLife.listen(isQuitting: { [quitting] in quitting.isQuitting }) { [weak self] ask in
            guard let self, ask.showsLife else { return }
            if isRunning { showLife() } else { NSApp.activate() }
        }
        guard !LifeStorage.live.isReady || StorageConverting.isDue || StorageConverting.isNewLife else {
            run(origin, reopens: reopens)
            return
        }
        Task {
            guard await StorageConverting.finish(), RunningLife.keepsLock(), await StorageConverting.encryptNewLife(),
                RunningLife.keepsLock(), await StorageOpening.open()
            else {
                NSApp.terminate(nil)
                return
            }
            run(origin, reopens: reopens)
        }
    }

    /// The one Life on this Mac starts.
    private func run(_ origin: LaunchOrigin, reopens: Bool) {
        isRunning = true
        let isReturning = UserDefaults.standard.bool(forKey: Setup.returningFromSettings)
        syncActivationPolicy(
            showsNativeWindow: Self.showsNativeWindowAtLaunch(
                origin: origin, role: role, hasLinks: !links.isEmpty,
                isReturningFromSettings: isReturning, needsSetup: needsSetup))
        NSApp.disableRelaunchOnLogin()
        StorageState.shared.isOpen = true
        SetupWindow.openAfterSetup = { [weak self] in await self?.openOrFocusApp() == true }
        supervisor.onBecomingHost = { [weak self] in self?.activateHostWiring() }
        role.start(
            host: { runHost(origin) },
            manualUpdates: {
                if role == .parked {
                    updates?.apply(automatic: false, hostHeartbeat: false)
                    applyLoginSetting(false)
                    applyUnlockDaemonSetting(false)
                }
                if role == .helper {
                    updates?.helper = helperUpdates
                    applyUnlockDaemonSetting(false)
                }
                if origin == .person && links.isEmpty { showLife() }
                observeHelperSleep()
            })
        if reopens {
            Task {
                await healing?.value
                await launcher.reopen(role: role)
            }
        }
        if Bundle.main.bundleURL.path == Files.app.path {
            storageLoop = Task { [updates] in await StorageConverting.listen(updates) }
            helperLoop = Task { [weak self] in
                while !Task.isCancelled {
                    await self?.helperMac.tick()
                    await StorageConverting.reseal()
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                }
            }
        }
        open(links)
        links = []
    }

    private func observeHelperSleep() {
        let center = NSWorkspace.shared.notificationCenter
        workspaceObservers.forEach(center.removeObserver)
        workspaceObservers = [
            SetupHost.countSystemSettingsVisits(),
            center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { _ in
                Task { _ = await Helper.runSatellite(["satellite", "heartbeat", "sleeping"]) }
            },
            center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    _ = await Helper.runSatellite(["satellite", "heartbeat", "awake"])
                    self?.helperMac.hurry()
                }
            },
        ]
    }

    /// Paired from setup's window while Life ran as the host, or a helper from the start.
    private func becomeHelper() -> Bool {
        isHostWired = false
        supervisor.stop()
        applyLoginSetting(false)
        applyUnlockDaemonSetting(false)
        guard updates?.retire() != false else { return false }
        observeHelperSleep()
        updates?.helper = helperUpdates
        return true
    }

    /// Single host wiring path: called on host launch and when a parked/helper Mac becomes host in a running app.
    internal func activateHostWiring() {
        guard !isHostWired else { return }
        isHostWired = true
        UsageReporter.shared.configure { args in
            guard MacRole.at(Helper.support) == .host else { return }
            _ = await Helper.run(args)
        }
        updates?.helper = nil
        updates?.supervisor = supervisor
        supervisor.onOpenAtLogin = { [weak self] on in self?.applyLoginSetting(on) }
        supervisor.onUnlockFromPhone = { [weak self] on in self?.applyUnlockDaemonSetting(on) }
        supervisor.onOpenLoginItems = { SMAppService.openSystemSettingsLoginItems() }
        supervisor.onUpdateChecks = { [weak self] on in self?.updates?.apply(automatic: on) }
        supervisor.onUpdateDownloads = { [weak self] on in self?.updates?.downloadsAhead = on }
        supervisor.onFirstInfo = { [weak self] info in
            UiFailureReporter.shared.clear("host_start")
            self?.correctGuess(info)
        }
        supervisor.onFailureRetry = { _ in
            UiFailureReporter.shared.record("host_start", action: "retry") { _ = await Helper.run($0) }
        }
        let center = NSWorkspace.shared.notificationCenter
        workspaceObservers.forEach(center.removeObserver)
        workspaceObservers = [
            SetupHost.countSystemSettingsVisits(),
            center.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.supervisor.willSleep()
                    UsageReporter.shared.leaveCurrentSurface()
                    UsageReporter.shared.endSession()
                }
            },
            center.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in await self?.supervisor.didWake() }
            },
        ]
    }

    private func runHost(_ origin: LaunchOrigin) {
        activateHostWiring()
        if NSApp.isActive { UsageReporter.shared.beginSession(startKind: "cold") }
        // Apply launch settings after the first successful read, including a retry.
        if Bundle.main.bundleURL.path == Files.app.path {
            healing = Task { await Self.healUpdate() }
        }
        let isReturning = UserDefaults.standard.bool(forKey: Setup.returningFromSettings)
        if !isReturning { UserDefaults.standard.removeObject(forKey: Setup.keptScreenUse) }
        if origin == .person && links.isEmpty {
            if isReturning {
                showSetup()
            } else {
                showLife()
            }
        }
        Task {
            await healing?.value
            await supervisor.start()
        }
    }

    internal static func showsNativeWindowAtLaunch(
        origin: LaunchOrigin,
        role: MacRole,
        hasLinks: Bool,
        isReturningFromSettings: Bool,
        needsSetup: Bool
    ) -> Bool {
        guard origin == .person, !hasLinks else { return false }
        return role == .host && (isReturningFromSettings || needsSetup)
    }

    private func syncActivationPolicy(showsNativeWindow: Bool) {
        let policy: NSApplication.ActivationPolicy =
            (showsNativeWindow || !launcher.canUseClient) ? .regular : .accessory
        if NSApp.activationPolicy() != policy {
            NSApp.setActivationPolicy(policy)
        }
    }

    private func openOrFocusApp(links: [URL] = []) async -> Bool {
        await healing?.value
        guard !quitting.isQuitting else { return true }
        let needsRecovery =
            updates?.session.needsRecoveryWindow(role: role)
            ?? UpdateSession.needsRecoveryWindow(role: role)
        guard !needsRecovery else { return false }
        let opened = await launcher.openOrFocusApp(links: links, role: role, updates: updates?.session)
        if opened { syncActivationPolicy(showsNativeWindow: false) }
        return opened
    }

    private func openClientOrWindow(links: [URL] = []) {
        Task {
            guard !(await openOrFocusApp(links: links)) else { return }
            showNativeWindow()
            tellProblem()
        }
    }

    /// Why this window came up instead of the app. Never over a recovery or a paused Life, which open it on purpose.
    private func tellProblem() {
        let isRecovering =
            updates?.session.needsRecoveryWindow(role: role) ?? UpdateSession.needsRecoveryWindow(role: role)
        guard !hasToldProblem, !isRecovering, role != .parked,
            let window = OverviewWindow.window ?? SetupWindow.window
        else { return }
        hasToldProblem = true
        let alert = NSAlert()
        (alert.messageText, alert.informativeText) = launcher.problem
        alert.addButton(withTitle: "OK")
        // An update still ends Life while it shows.
        alert.window.preventsApplicationTerminationWhenModal = false
        Task { await alert.beginSheetModal(for: window) }
    }

    func showLife() {
        guard isRunning else { return }
        if SetupWindow.focus() || SetupWindow.showUnsavedKey(supervisor: supervisor) { return }
        isGuessing = role == .host && supervisor.info == nil
        if role == .host, needsSetup { showSetup() } else { openClientOrWindow() }
    }

    private var needsSetup: Bool {
        supervisor.info.map { Setup.needsSetup($0) } ?? !UserDefaults.standard.bool(forKey: Setup.reachedEnd)
    }

    private func showNativeWindow() {
        syncActivationPolicy(showsNativeWindow: true)
        switch role {
        case .helper:
            SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .helper)
        case .parked:
            SetupWindow.show(supervisor: supervisor, step: SetupStep.move.rawValue, moveMode: .resting)
        case .host:
            if needsSetup {
                showSetup()
            } else {
                OverviewWindow.show(supervisor: supervisor)
            }
        }
    }

    /// Unfinished setup: automatic resume carries no explicit page argument; parked move and unsaved key keep precedence.
    private func showSetup() {
        syncActivationPolicy(showsNativeWindow: true)
        SetupWindow.show(supervisor: supervisor, step: nil)
    }

    /// The helper's first answer: an installation set up before the map existed is known as such, and a window opened on a
    /// guess becomes the right one. Never opens one where there was none.
    private func correctGuess(_ info: Info) {
        let needsSetup = Setup.needsSetup(info)
        if !needsSetup { UserDefaults.standard.set(true, forKey: Setup.reachedEnd) }
        guard isGuessing else { return }
        isGuessing = false
        let isKeyBehind = SetupWindow.open != nil && Setup.unsavedKeyPage(info) != nil
        if needsSetup, OverviewWindow.window != nil || isKeyBehind || launcher.isRunning {
            OverviewWindow.close()
            launcher.quit(NSWorkspace.shared.runningApplications, location: \.bundleURL) { _ = $0.terminate() }
            showSetup()
        } else if !needsSetup, SetupWindow.open != nil {
            SetupWindow.close()
            openClientOrWindow()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if isRunning { showLife() }
        return false
    }

    @concurrent nonisolated private static func healUpdate() async { Transaction.heal() }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        quitting.reply(to: NSAppleEventManager.shared().currentAppleEvent)
    }

    /// ⌘Q and the app menu's Quit: asked first while a window is open.
    func askToQuit() {
        guard let window = SetupWindow.open ?? OverviewWindow.window else {
            quitting.quit()
            return
        }
        guard window.attachedSheet == nil else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        Task {
            switch await Quitting.ask(over: window) {
            case .close: window.close()
            case .quit: quitting.quit()
            case .cancel: break
            }
        }
    }

    internal static func shouldApplyHostSetting(_ on: Bool, role: MacRole, desired: Bool?) -> Bool {
        if on { return role == .host && desired == true }
        return role != .host || desired != true
    }

    private func applyLoginSetting(_ on: Bool) {
        let previous = loginChange
        loginChange = Task {
            await previous?.value
            guard Self.shouldApplyHostSetting(on, role: role, desired: supervisor.info?.openAtLogin) else { return }
            let needsApproval = await Self.syncLoginItem(
                enabled: on,
                status: { SMAppService.mainApp.status },
                register: { try SMAppService.mainApp.register() },
                unregister: { try await SMAppService.mainApp.unregister() })
            supervisor.loginItemNeedsApproval = needsApproval
        }
    }

    private func applyUnlockDaemonSetting(_ on: Bool) {
        let previous = unlockDaemonChange
        unlockDaemonChange = Task {
            await previous?.value
            guard Self.shouldApplyHostSetting(on, role: role, desired: supervisor.info?.unlockFromPhone) else {
                return
            }
            let previousDaemon = SMAppService.daemon(plistName: Self.supersededUnlockDaemonPlist)
            if previousDaemon.status != .notRegistered && previousDaemon.status != .notFound {
                do {
                    try await previousDaemon.unregister()
                } catch {
                    Logger(subsystem: "app.life.mac", category: "login")
                        .error("Could not unregister the superseded unlock daemon")
                }
            }
            let service = SMAppService.daemon(plistName: Self.unlockDaemonPlist)
            let needsRepair = unlockDaemonRepair.isDue(
                isEnabled: on && service.status == .enabled,
                isRunning: FileManager.default.fileExists(atPath: UnlockDaemonConstants.socketPath))
            let needsApproval = await Self.syncUnlockDaemon(
                enabled: on,
                isRepairDue: needsRepair,
                isStillWanted: {
                    Self.shouldApplyHostSetting(on, role: self.role, desired: self.supervisor.info?.unlockFromPhone)
                },
                status: { service.status },
                register: { try service.register() },
                unregister: { try await service.unregister() })
            guard let needsApproval else { return }
            supervisor.unlockDaemonNeedsApproval = needsApproval
        }
    }

    /// `syncLoginItem`, after unregistering a daemon whose repair is due. Nil when Unlock was turned off or the Mac parked
    /// during that wait: it stays unregistered.
    internal static func syncUnlockDaemon(
        enabled: Bool,
        isRepairDue: Bool,
        isStillWanted: () -> Bool,
        status: () -> SMAppService.Status,
        register: () throws -> Void,
        unregister: () async throws -> Void
    ) async -> Bool? {
        if isRepairDue {
            Logger(subsystem: "app.life.mac", category: "login").notice("Registering the stopped unlock daemon again")
            do {
                try await unregister()
            } catch {
                Logger(subsystem: "app.life.mac", category: "login")
                    .error("Could not unregister the stopped unlock daemon")
            }
            guard isStillWanted() else { return nil }
        }
        return await syncLoginItem(enabled: enabled, status: status, register: register, unregister: unregister)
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
        let current = status()
        if current != .notRegistered && current != .notFound {
            do {
                try await unregister()
            } catch {
                Logger(subsystem: "app.life.mac", category: "login").error("Could not unregister the login item")
            }
        }
        return false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        UsageReporter.shared.beginSession()
        if let surface = OverviewWindow.currentSurface, OverviewWindow.window?.isVisible == true {
            UsageReporter.shared.enterSurface(surface)
        } else if SetupWindow.open != nil {
            UsageReporter.shared.enterSurface("onboarding")
        }
    }

    func applicationDidResignActive(_ notification: Notification) {
        UsageReporter.shared.leaveCurrentSurface()
        UsageReporter.shared.endSession()
    }

    func applicationWillTerminate(_ notification: Notification) {
        UsageReporter.shared.leaveCurrentSurface()
        UsageReporter.shared.endSession()
        for observer in workspaceObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        workspaceObservers = []
        storageLoop?.cancel()
        helperLoop?.cancel()
        if isRunning {
            launcher.quit(NSWorkspace.shared.runningApplications, location: \.bundleURL) { _ = $0.terminate() }
        }
        supervisor.stop()
    }

    /// A Mac step opened from his phone, Ask Life or the terminal (`openMacSetupStep`, `host/setup/mac-steps.ts`):
    /// `life-setup://<page>` opens setup's window at that page, where he takes the key or sign-in.
    func application(_ application: NSApplication, open urls: [URL]) {
        if isRunning { open(urls) } else { links += urls }
    }

    private func open(_ urls: [URL]) {
        let appLinks = AppLauncher.appLinks(urls)
        if !appLinks.isEmpty { openClientOrWindow(links: appLinks) }
        for url in urls where url.scheme?.lowercased() == "life-setup" {
            guard role == .host else { showNativeWindow(); continue }
            let row = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first { $0.name == "row" }?.value
            syncActivationPolicy(showsNativeWindow: true)
            SetupWindow.show(supervisor: supervisor, step: url.host, permissionRow: row)
        }
    }
}

private struct LifeMenuBarLabel: View {
    let broken: Bool
    let frozen: Bool
    @ObservedObject var updates: MacUpdates

    var body: some View {
        MenuBarIcon(broken: broken, hasUpdate: updates.hasUpdate, frozen: frozen)
    }
}

/// Where the program starts. Run from a shell with a word Life doesn't know, or to ask its version, it must never become
/// a Life on his data: that is settled before the app, its lock or a helper exists.
@main
enum Launch {
    @MainActor static func main() {
        // Root LaunchDaemon (`SMAppService.daemon`): runs under `app.life.mac`'s own TCC identity, before AppKit starts.
        if CommandLine.arguments.dropFirst() == ["--unlock-daemon"] {
            UnlockDaemon.run()
        }
        switch LaunchArgument.use(of: Array(CommandLine.arguments.dropFirst())) {
        case .start:
            LifeApp.main()
        case .version:
            print(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown")
            exit(EXIT_SUCCESS)
        case .refuse(let word):
            fputs("Life doesn't know \(word), so it did not start.\n", stderr)
            exit(EX_USAGE)
        }
    }
}

struct LifeApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    private var supervisor: Supervisor { delegate.supervisor }

    var body: some Scene {
        MenuBarExtra {
            MenuBar(
                supervisor: supervisor, updates: delegate.updates, openLife: delegate.showLife,
                quit: delegate.quitting.quit)
        } label: {
            if let updates = delegate.updates {
                LifeMenuBarLabel(broken: supervisor.isBroken, frozen: supervisor.isFrozen, updates: updates)
            } else {
                MenuBarIcon(broken: supervisor.isBroken, frozen: supervisor.isFrozen)
            }
        }
        .menuBarExtraStyle(.window)
        .commands {
            // SwiftUI's own menus give About, Hide, Edit and Window; a new window and a help book do not exist.
            CommandGroup(replacing: .newItem) {
                // no second window
            }
            CommandGroup(before: .windowSize) {
                Button("Close Window") { NSApp.keyWindow?.performClose(nil) }.keyboardShortcut("w")
            }
            CommandGroup(replacing: .help) {
                // no help book
            }
            CommandGroup(replacing: .appTermination) {
                Button("Quit Life", action: delegate.askToQuit).keyboardShortcut("q")
            }
        }
    }
}
