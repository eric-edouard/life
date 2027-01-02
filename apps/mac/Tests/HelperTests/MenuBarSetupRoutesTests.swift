import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// The menu's rows open the setup step that fixes them, on his tap alone.
@MainActor
@Suite(.serialized)
internal struct MenuBarSetupRoutesTests {
    private final class Seen {
        var integrations: [Integration] = []
        var opened: [String] = []
        var handedBack: [String] = []
        var permissions: [PermissionID: PermissionState] = [:]
        /// What a new process reads for Screen Recording.
        var freshScreen: PermissionState = .fail
    }

    /// Screen Recording as this process, a new one and the handed-off list have it, and the row a tap then opens.
    internal struct ScreenRead: Sendable {
        let here: PermissionState
        let fresh: PermissionState
        let listed: String
        let opens: String
    }

    private func access(_ id: String, _ check: String) -> ComputerHandoff {
        ComputerHandoff(
            id: id, title: id, action: .access(check: check, status: "missing"),
            requestedAt: "2027-01-02T08:00:00.000Z", acknowledgedAt: "2027-01-02T08:00:01.000Z")
    }

    private func menu(
        _ seen: Seen, handoffs: [ComputerHandoff] = []
    ) async throws -> (Supervisor, NSWindow, NSHostingView<MenuBar>) {
        _ = RenderedSetupHarness.launchAppOnce
        let info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor = Supervisor(
            readInfo: { .success(info) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success(seen.integrations) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: handoffs, version: "1"))
            },
            openHandoffAction: { _, id in
                seen.handedBack.append(id)
                return true
            },
            runProcess: { _ in
                // no real child process in tests
            })
        await supervisor.refresh()
        var bar = MenuBar.made(supervisor)
        bar.showSetup = { _, page, row in
            seen.opened.append([page, row?.rawValue].compactMap(\.self).joined(separator: "?"))
        }
        bar.readPermissions = { withHelper in
            PermissionsSnapshot(states: seen.permissions, freshScreenRecording: withHelper ? seen.freshScreen : .fail)
        }
        let hosting = NSHostingView(rootView: bar)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 900),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        window.orderBack(nil)
        for _ in 0..<25 {
            await RenderedSetupHarness.pump(hosting)
            if !RenderedSetupHarness.allVisibleText(in: hosting).contains("Checking connections…") { break }
        }
        return (supervisor, window, hosting)
    }

    private func press(_ title: String, in root: NSView) throws {
        let button = try #require(RenderedSetupHarness.findButton(named: title, in: root))
        #expect(button.accessibilityPerformPress?() == true)
    }

    private func settle(_ seen: Seen, _ hosting: NSView) async {
        for _ in 0..<25 where seen.opened.isEmpty && seen.handedBack.isEmpty {
            await RenderedSetupHarness.pump(hosting)
        }
    }

    @Test(
        "menu-access-just-granted: a tap goes to the step still missing now, and one fully granted goes back to Life",
        arguments: [
            ([PermissionID.fullDiskAccess: .on, .accessibility: .off], "accessibility"),
            ([.fullDiskAccess: .off, .accessibility: .off], "full_disk_access"),
            ([.fullDiskAccess: .fail, .accessibility: .off], "full_disk_access"),
            ([.fullDiskAccess: .on, .accessibility: .on], nil),
        ] as [([PermissionID: PermissionState], String?)])
    internal func justGranted(live: [PermissionID: PermissionState], opens: String?) async throws {
        let seen = Seen()
        seen.permissions = live
        let steps = ["full_disk_access", "accessibility"].map {
            ComputerHandoff.Step(check: $0, status: "missing", text: $0)
        }
        let step = ComputerHandoff(
            id: "step", title: "step", action: .access(check: "full_disk_access", status: "missing"), steps: steps,
            requestedAt: "2027-01-02T08:00:00.000Z", acknowledgedAt: "2027-01-02T08:00:01.000Z")
        let (supervisor, window, hosting) = try await menu(seen, handoffs: [step])
        defer { window.close(); supervisor.stop() }
        try press("Open permission", in: hosting)
        await settle(seen, hosting)
        #expect(seen.opened == (opens.map { ["permissions?\($0)"] } ?? []))
        #expect(seen.handedBack == (opens == nil ? ["step"] : []))
    }

    @Test(
        "menu-screen-just-granted: Screen Recording follows a new process's read, never this one's; unread, the list's",
        arguments: [
            ScreenRead(here: .off, fresh: .on, listed: "missing", opens: "accessibility"),
            ScreenRead(here: .on, fresh: .off, listed: "done", opens: "screen_recording"),
            ScreenRead(here: .off, fresh: .off, listed: "missing", opens: "screen_recording"),
            ScreenRead(here: .off, fresh: .fail, listed: "done", opens: "accessibility"),
            ScreenRead(here: .on, fresh: .fail, listed: "missing", opens: "screen_recording"),
        ])
    internal func screenJustGranted(read: ScreenRead) async throws {
        let seen = Seen()
        seen.permissions = [.screenRecording: read.here, .accessibility: .off]
        seen.freshScreen = read.fresh
        let step = ComputerHandoff(
            id: "step", title: "step", action: .access(check: "screen_recording", status: "missing"),
            steps: [
                ComputerHandoff.Step(check: "screen_recording", status: read.listed, text: "Screen Recording"),
                ComputerHandoff.Step(check: "accessibility", status: "missing", text: "Accessibility"),
            ],
            requestedAt: "2027-01-02T08:00:00.000Z", acknowledgedAt: "2027-01-02T08:00:01.000Z")
        let (supervisor, window, hosting) = try await menu(seen, handoffs: [step])
        defer { window.close(); supervisor.stop() }
        try press("Open permission", in: hosting)
        await settle(seen, hosting)
        #expect(seen.opened == ["permissions?\(read.opens)"])
        #expect(seen.handedBack.isEmpty)
    }

    @Test("menu-google-setup: a tap opens setup once, leaving it asks nothing, and fixed it goes")
    internal func googleRow() async throws {
        let signIn: [String: Any] = ["kind": "sign_in", "with": "google"]
        func google(_ state: String, done: Bool, why: String? = nil) throws -> Integration {
            try RenderedSetupHarness.makeIntegration(
                id: "google", name: "Google", state: state,
                overrides: [
                    "icon": "google", "requirements": [signIn.merging(["done": done]) { $1 }],
                    "why": why as Any? ?? NSNull(),
                ])
        }
        let seen = Seen()
        seen.integrations = [try google("waiting_on_user", done: false, why: "Sign in with Google.")]
        let (supervisor, window, hosting) = try await menu(seen)
        defer { window.close(); supervisor.stop() }
        #expect(seen.opened.isEmpty)
        try press("Open setup", in: hosting)
        #expect(seen.opened == ["sources"])

        // Back without signing in: the same row waits, and nothing opens by itself.
        await supervisor.refreshIntegrations()
        await RenderedSetupHarness.pump(hosting)
        #expect(RenderedSetupHarness.findButton(named: "Open setup", in: hosting) != nil)
        #expect(seen.opened == ["sources"])

        // Not checked, then signed in: no step of his.
        for state in ["connecting", "working"] {
            seen.integrations = [try google(state, done: true)]
            await supervisor.refreshIntegrations()
            await RenderedSetupHarness.pump(hosting)
            #expect(RenderedSetupHarness.findButton(named: "Open setup", in: hosting) == nil)
        }
        #expect(seen.opened == ["sources"])
    }

    @Test("menu-disk-access: the row's button opens the guided Permissions page at Full Disk Access")
    internal func diskAccessRow() async throws {
        let seen = Seen()
        seen.integrations = [
            try RenderedSetupHarness.makeIntegration(
                id: "source:notes", name: "Notes", state: "waiting_on_user",
                overrides: [
                    "requirements": [["kind": "permission", "check": "full_disk_access", "done": false]]
                ])
        ]
        let (supervisor, window, hosting) = try await menu(seen)
        defer { window.close(); supervisor.stop() }
        try press("Open Full Disk Access", in: hosting)
        #expect(seen.opened == ["permissions?full_disk_access"])
        #expect(RenderedSetupHarness.findButton(named: "Open setup", in: hosting) == nil)
    }

    @Test(
        "menu-access-handoff: a permission opens its guided row, free space stays with Life's own route",
        arguments: [
            ("full_disk_access", true), ("automation", true), ("screen_recording", true), ("disk_free", false),
        ])
    internal func accessHandoff(check: String, isGuided: Bool) async throws {
        let seen = Seen()
        let (supervisor, window, hosting) = try await menu(seen, handoffs: [access("step", check)])
        defer { window.close(); supervisor.stop() }
        #expect(seen.opened.isEmpty && seen.handedBack.isEmpty)
        try press("Open permission", in: hosting)
        await settle(seen, hosting)
        #expect(seen.opened == (isGuided ? ["permissions?\(check)"] : []))
        #expect(seen.handedBack == (isGuided ? [] : ["step"]))
    }
}
