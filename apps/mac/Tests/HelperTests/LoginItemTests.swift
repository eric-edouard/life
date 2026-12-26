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
        #expect(texts.contains { $0.contains("iPhone can unlock this Mac") })
    }
}
