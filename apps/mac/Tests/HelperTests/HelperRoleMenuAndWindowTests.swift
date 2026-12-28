import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import SwiftUI
import Testing
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct HelperRoleMenuAndWindowTests {
    private func renderMenu(_ supervisor: Supervisor) async -> (NSWindow, NSHostingView<MenuBar>) {
        RenderedSetupHarness.launchAppOnce
        let hosting = NSHostingView(rootView: MenuBar.made(supervisor))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth + 32, height: 640),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        await RenderedSetupHarness.pump(hosting)
        return (window, hosting)
    }

    @Test("menu-rows-by-role: helper shows only helper rows, parked keeps move row, host keeps full menu")
    func menuRowsByRole() async throws {
        // 1. Helper Mac: only Open Life, This Mac…, Save diagnostics, Quit Life; no spinner, no host rows, no processes.
        var helperAdmits = 0
        var helperLaunched: [[String]] = []
        let helperSupervisor = Supervisor(
            role: { .helper },
            admitStartup: {
                helperAdmits += 1
                return 0
            },
            startGatewayBeforeAdmission: true,
            readInfo: { .failure(.unreachable) },
            process: { args in
                helperLaunched.append(args)
                return Process()
            },
            refreshVoice: { 0 },
            runProcess: { _ in })
        defer { helperSupervisor.stop() }
        let (helperWindow, helperHost) = await renderMenu(helperSupervisor)
        defer { helperWindow.close() }

        let helperTexts = Set(RenderedSetupHarness.allVisibleText(in: helperHost))
        #expect(helperTexts.contains("Open Life"))
        #expect(helperTexts.contains("This Mac…"))
        #expect(helperTexts.contains("Save diagnostics"))
        #expect(helperTexts.contains("Quit Life"))
        for forbidden in [
            "Starting Life…", "Checking connections…", "Computer overview…", "AI accounts…", "Set up Life…",
            "Add a computer…", "Pair an app…", "Move to another computer…", "Move Life here…",
            "Life is ready to move…", "Screen and remote control…", "Keep Mac awake…", "Unlock from phone…",
            "Teach Life your voice…", "Voice", "Try again",
        ] {
            #expect(!helperTexts.contains(forbidden), "helper menu must not show \(forbidden)")
        }
        #expect(helperAdmits == 0)
        #expect(helperLaunched.isEmpty)

        // 2. Parked Mac (not a helper): keeps Life is ready to move…, no host rows, no spinner, no processes.
        var parkedAdmits = 0
        var parkedLaunched: [[String]] = []
        let parkedSupervisor = Supervisor(
            role: { .parked },
            admitStartup: {
                parkedAdmits += 1
                return 0
            },
            startGatewayBeforeAdmission: true,
            readInfo: { .failure(.unreachable) },
            process: { args in
                parkedLaunched.append(args)
                return Process()
            },
            refreshVoice: { 0 },
            runProcess: { _ in })
        defer { parkedSupervisor.stop() }
        let (parkedWindow, parkedHost) = await renderMenu(parkedSupervisor)
        defer { parkedWindow.close() }

        let parkedTexts = Set(RenderedSetupHarness.allVisibleText(in: parkedHost))
        #expect(parkedTexts.contains("Open Life"))
        #expect(parkedTexts.contains("Move Life…"))
        #expect(parkedTexts.contains("Save diagnostics"))
        #expect(parkedTexts.contains("Quit Life"))
        for forbidden in [
            "Starting Life…", "Checking connections…", "This Mac…", "Life is ready to move…",
            "Computer overview…", "AI accounts…", "Set up Life…", "Add a computer…", "Pair an app…",
            "Screen and remote control…", "Keep Mac awake…", "Unlock from phone…", "Teach Life your voice…",
        ] {
            #expect(!parkedTexts.contains(forbidden), "parked menu must not show \(forbidden)")
        }
        #expect(parkedAdmits == 0)
        #expect(parkedLaunched.isEmpty)

        // 3. Normal host: keeps full menu.
        let hostInfo = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let hostSupervisor = RenderedSetupHarness.makeSupervisor(info: hostInfo, integrations: [])
        defer { hostSupervisor.stop() }
        await hostSupervisor.refresh()
        let (hostWindow, hostView) = await renderMenu(hostSupervisor)
        defer { hostWindow.close() }

        let hostTexts = Set(RenderedSetupHarness.allVisibleText(in: hostView))
        for expected in [
            "Open Life", "Computer overview…", "AI accounts…", "Set up Life…", "Add a computer…",
            "Move to another computer…", "Pair an app…", "Screen and remote control…", "Keep Mac awake…",
            "Unlock from phone…", "Save diagnostics", "Quit Life",
        ] {
            #expect(hostTexts.contains(expected), "host menu must show \(expected)")
        }
    }

    @Test("helper-window-routes: SetupWindow and OverviewWindow on a helper land on the helper page and start nothing")
    func deepLinksAndWindowOpenersLandOnHelperPage() async throws {
        RenderedSetupHarness.launchAppOnce
        let previousSetupActivate = SetupWindow.activate
        let previousOverviewActivate = OverviewWindow.activate
        let previousMakeWindow = SetupWindow.makeWindow
        SetupWindow.activate = {}
        OverviewWindow.activate = {}
        SetupWindow.makeWindow = { _ in
            let window = NSWindow()
            window.isReleasedWhenClosed = false
            return window
        }
        SetupWindow.resetForTesting()
        OverviewWindow.close()
        defer {
            SetupWindow.resetForTesting()
            OverviewWindow.close()
            SetupWindow.makeWindow = previousMakeWindow
            SetupWindow.activate = previousSetupActivate
            OverviewWindow.activate = previousOverviewActivate
        }

        var admits = 0
        var infoReads = 0
        var launched: [[String]] = []
        let helperSupervisor = Supervisor(
            role: { .helper },
            admitStartup: {
                admits += 1
                return 0
            },
            startGatewayBeforeAdmission: true,
            readInfo: {
                infoReads += 1
                return .failure(.unreachable)
            },
            process: { args in
                launched.append(args)
                return Process()
            },
            refreshVoice: { 0 },
            runProcess: { _ in })
        defer { helperSupervisor.stop() }

        let defaults = try #require(UserDefaults(suiteName: "life.helper.window.\(UUID().uuidString)"))
        let host = RenderedSetupHarness.makeHost(defaults: defaults, run: { _, _ in (0, "{}", "") })

        // Deep link / notification opening a host setup step lands on helper page instead.
        SetupWindow.show(
            supervisor: helperSupervisor, step: SetupStep.agents.rawValue, permissionRow: nil, host: host)
        await Task.yield()
        try await Task.sleep(for: .milliseconds(50))
        #expect(SetupWindow.setup?.step == .move)
        #expect(SetupWindow.setup?.moveMode == .helper)
        #expect(SetupWindow.setup?.effectiveMoveMode == .helper)

        // Opening OverviewWindow on a helper redirects to the helper page instead of opening Overview.
        OverviewWindow.show(supervisor: helperSupervisor, openPanel: "satellite")
        await Task.yield()
        try await Task.sleep(for: .milliseconds(50))
        #expect(OverviewWindow.window == nil)
        #expect(SetupWindow.setup?.step == .move)
        #expect(SetupWindow.setup?.moveMode == .helper)

        #expect(admits == 0)
        #expect(infoReads == 0)
        #expect(launched.isEmpty)
    }

    @Test("host-setting-policy: turning login/unlock ON is host-only; turning OFF is always allowed on parked/helper")
    func hostSettingPolicy() {
        #expect(AppDelegate.shouldApplyHostSetting(true, role: .host, desired: true))
        #expect(!AppDelegate.shouldApplyHostSetting(true, role: .host, desired: false))
        #expect(!AppDelegate.shouldApplyHostSetting(true, role: .parked, desired: true))
        #expect(!AppDelegate.shouldApplyHostSetting(true, role: .helper, desired: true))

        #expect(AppDelegate.shouldApplyHostSetting(false, role: .parked, desired: true))
        #expect(AppDelegate.shouldApplyHostSetting(false, role: .parked, desired: nil))
        #expect(AppDelegate.shouldApplyHostSetting(false, role: .helper, desired: true))
        #expect(AppDelegate.shouldApplyHostSetting(false, role: .helper, desired: nil))
        #expect(AppDelegate.shouldApplyHostSetting(false, role: .host, desired: false))
        #expect(!AppDelegate.shouldApplyHostSetting(false, role: .host, desired: true))
    }

    @Test("launch-while-parked-wires-host: unparking in a running app wires login, unlock, updater, and sleep handlers")
    func launchWhileParkedWiresHostOnResume() async throws {
        let root = URL.temporaryDirectory.appending(path: "life-parked-wire-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let parkedFile = root.appending(path: "move-parked.json")
        try Data("{}".utf8).write(to: parkedFile)

        let hostInfo = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor = Supervisor(
            role: { MacRole.at(root) },
            admitStartup: { 0 },
            startGatewayBeforeAdmission: true,
            readInfo: { .success(hostInfo) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in },
            runProcess: { _ in })
        defer { supervisor.stop() }

        let delegate = AppDelegate()
        // Same hook `AppDelegate.run` installs before `role.start`: host wiring stays off while parked.
        supervisor.onBecomingHost = { [weak delegate] in delegate?.activateHostWiring() }

        await supervisor.start()
        #expect(!delegate.isHostWired)
        #expect(delegate.supervisor.onOpenAtLogin == nil)
        #expect(delegate.supervisor.onUnlockFromPhone == nil)

        // User unparks -> `supervisor.start()` fires `onBecomingHost` -> single `activateHostWiring()` runs once.
        try FileManager.default.removeItem(at: parkedFile)
        await supervisor.start()
        #expect(delegate.isHostWired)
        #expect(delegate.supervisor.onOpenAtLogin != nil)
        #expect(delegate.supervisor.onUnlockFromPhone != nil)
        #expect(delegate.supervisor.onUpdateChecks != nil)
    }
}
