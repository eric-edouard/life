import AppKit
import LifeAppCore
import LifeAppWire
import ServiceManagement
import SwiftUI
import Testing
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct LoginItemTests {
    @Test("login-item-autostart-registration-and-approval-recovery")
    internal func loginItemSyncRegistersAndSurfacesApprovalRecoveryInMenuBar() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        var currentStatus: SMAppService.Status = .notRegistered
        var registeredCount: Int = 0
        var unregisteredCount: Int = 0

        let needsAfterEnable: Bool = await AppDelegate.syncLoginItem(
            enabled: true,
            status: { currentStatus },
            register: {
                registeredCount += 1
                currentStatus = .enabled
            },
            unregister: { unregisteredCount += 1 })
        #expect(!needsAfterEnable)
        #expect(registeredCount == 1)
        #expect(unregisteredCount == 0)

        currentStatus = .requiresApproval
        let needsApproval: Bool = await AppDelegate.syncLoginItem(
            enabled: true,
            status: { currentStatus },
            register: { registeredCount += 1 },
            unregister: { unregisteredCount += 1 })
        #expect(needsApproval)

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        var openedLoginItems: Bool = false
        supervisor.loginItemNeedsApproval = true
        supervisor.onOpenLoginItems = { openedLoginItems = true }
        let hosting: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(supervisor))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 360),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let openButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Open Login Items", in: hosting))
        #expect(openButton.accessibilityPerformPress?() == true)
        #expect(openedLoginItems)

        let needsAfterDisable: Bool = await AppDelegate.syncLoginItem(
            enabled: false,
            status: { currentStatus },
            register: { registeredCount += 1 },
            unregister: {
                unregisteredCount += 1
                currentStatus = .notRegistered
            })
        #expect(!needsAfterDisable)
        #expect(unregisteredCount == 1)

        // Unsigned/development builds report `.notFound`; do not show misleading Login Items approval instructions.
        currentStatus = .notFound
        let needsOnDevBuild: Bool = await AppDelegate.syncLoginItem(
            enabled: true,
            status: { currentStatus },
            register: { throw NSError(domain: "SMAppService", code: 1) },
            unregister: { unregisteredCount += 1 })
        #expect(!needsOnDevBuild)
    }

    @Test("unlock-daemon-approval-recovery-in-menu-bar")
    internal func unlockDaemonApprovalSurfacesInMenuBar() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        var openedLoginItems: Bool = false
        supervisor.unlockDaemonNeedsApproval = true
        supervisor.onOpenLoginItems = { openedLoginItems = true }
        #expect(supervisor.isBroken)
        let hosting: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(supervisor))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 360),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let openButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Open Login Items", in: hosting))
        #expect(openButton.accessibilityPerformPress?() == true)
        #expect(openedLoginItems)
    }

    @Test("unlock-daemon-and-login-item-approval-both-surface-simultaneously")
    internal func bothLoginItemAndUnlockDaemonApprovalsRenderTogether() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        supervisor.loginItemNeedsApproval = true
        supervisor.unlockDaemonNeedsApproval = true
        let hosting: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(supervisor))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 420),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let texts = RenderedSetupHarness.allVisibleText(in: hosting)
        #expect(texts.contains { $0.contains("open at login") })
        #expect(texts.contains { $0.contains("phone can unlock this Mac") })
    }

    /// One pass over a made-up daemon: what was done to it, and whether the menu asks for approval.
    private func unlockDaemonPass(
        from first: SMAppService.Status = .enabled, isRepairDue: Bool, isStillWanted: Bool = true,
        registersAs registered: SMAppService.Status?
    ) async -> (calls: [String], status: SMAppService.Status, needsApproval: Bool?) {
        var status: SMAppService.Status = first
        var calls: [String] = []
        let needsApproval: Bool? = await AppDelegate.syncUnlockDaemon(
            enabled: true, isRepairDue: isRepairDue, isStillWanted: { isStillWanted },
            status: { status },
            register: {
                calls.append("register")
                guard let registered else { throw CocoaError(.featureUnsupported) }
                status = registered
            },
            unregister: {
                calls.append("unregister")
                status = .notRegistered
            })
        return (calls, status, needsApproval)
    }

    @Test("unlock-daemon-repair: registered again when due, never once Unlock is off, and a failed one is retried")
    internal func unlockDaemonRepair() async {
        let healthy = await unlockDaemonPass(isRepairDue: false, registersAs: .enabled)
        #expect(healthy.calls.isEmpty && healthy.needsApproval == false)

        let repaired = await unlockDaemonPass(isRepairDue: true, registersAs: .enabled)
        #expect(repaired.calls == ["unregister", "register"])
        #expect(repaired.status == .enabled && repaired.needsApproval == false)

        let asksAgain = await unlockDaemonPass(isRepairDue: true, registersAs: .requiresApproval)
        #expect(asksAgain.needsApproval == true)

        // Turned off, or the Mac parked, while it was being unregistered.
        let unwanted = await unlockDaemonPass(isRepairDue: true, isStillWanted: false, registersAs: .enabled)
        #expect(unwanted.calls == ["unregister"])
        #expect(unwanted.status == .notRegistered && unwanted.needsApproval == nil)

        let failed = await unlockDaemonPass(isRepairDue: true, registersAs: nil)
        #expect(failed.calls == ["unregister", "register"] && failed.status == .notRegistered)
        let next = await unlockDaemonPass(from: failed.status, isRepairDue: false, registersAs: .enabled)
        #expect(next.calls == ["register"] && next.status == .enabled)
    }
}
