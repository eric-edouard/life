import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

/// Unit tests for the unified Mac Permissions screen ("Let's make you a power user" — Variant C) state machine.
@MainActor
@Suite(.serialized)
internal struct SetupPermissionsTests {
    @MainActor
    private final class Harness {
        var snapshot: PermissionsSnapshot
        var asked: [PermissionID] = []
        var onRead: (@MainActor (Bool) async -> Void)?
        var closed = false
        var reopened = false
        let defaults: UserDefaults
        let supervisor: Supervisor
        let setup: Setup

        init(
            started: Bool = false,
            step: SetupStep? = .permissions,
            pageID: String? = nil,
            snapshot: PermissionsSnapshot,
            defaults: UserDefaults? = nil,
            onAsk: (@MainActor (Harness, PermissionID, PermissionState) -> Void)? = nil,
            run: (@Sendable ([String], String?) async -> (Int32, String, String))? = nil
        ) throws {
            self.snapshot = snapshot
            let suite = "SetupPermissionsTests.\(UUID().uuidString)"
            let ud = try defaults ?? #require(UserDefaults(suiteName: suite))
            if defaults == nil { ud.removePersistentDomain(forName: suite) }
            self.defaults = ud

            let info = try answer(started: started, paired: false, wanted: [], fullDiskAccess: false)
            supervisor = Supervisor(
                readInfo: { .success(info) },
                process: { _ in
                    let p = Process()
                    p.executableURL = URL(filePath: "/usr/bin/true")
                    return p
                },
                refreshVoice: { 0 },
                readIntegrations: { _ in .success([]) })
            var box: Harness?
            let host = SetupHost(
                run: run ?? { _, _ in (0, "{}", "") },
                stream: { _, _ in 0 },
                computer: { .failure(.unreachable) },
                languageMode: { _, _ in .failure(.unreachable) },
                icloudAccounts: { "" },
                open: { _ in },
                activate: {},
                closeWindow: { box?.closed = true },
                signIn: { _, _, _, _ in },
                qrImage: { _ in nil },
                defaults: ud,
                sleep: { _ in },
                readPermissions: { quick in
                    await box?.onRead?(quick)
                    return box?.snapshot ?? PermissionsSnapshot()
                },
                askPermission: { id, state in
                    guard let box else { return }
                    box.asked.append(id)
                    onAsk?(box, id, state)
                },
                reopenApp: { box?.reopened = true })
            setup = Setup(supervisor: supervisor, step: step, host: host, pageID: pageID)
            box = self
        }
    }

    private static func makeSnapshot(
        defaultState: PermissionState = .off,
        overrides: [PermissionID: PermissionState] = [:],
        isMacLocked: Bool = false,
        mailNeverOpened: Bool = false
    ) -> PermissionsSnapshot {
        var states = Dictionary(uniqueKeysWithValues: PermissionID.allCases.map { ($0, defaultState) })
        for (id, state) in overrides { states[id] = state }
        return PermissionsSnapshot(states: states, isMacLocked: isMacLocked, mailNeverOpened: mailNeverOpened)
    }

    @Test("macOS 27+ uses 'Device Control and Data Access'; macOS 26 and earlier uses 'Accessibility'")
    func macOS27PaneName() {
        #expect(PermissionID.accessibility.title(macOSMajor: 27) == "Device Control and Data Access")
        #expect(PermissionID.accessibility.title(macOSMajor: 28) == "Device Control and Data Access")
        #expect(PermissionID.accessibility.title(macOSMajor: 26) == "Accessibility")
        #expect(PermissionID.accessibility.title(macOSMajor: 15) == "Accessibility")
    }

    @Test("No false all-clear: restricted, fail, and checking all prevent 'You're a power user'; opted_out allows it")
    func noFalseAllClear() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .on))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()

        // Initially checking -> never ready
        #expect(h.setup.isCheckingPermissions)
        #expect(!h.setup.isPowerUserReady)
        #expect(h.setup.permissionsTitle == "Let’s make you a power user")

        // All on -> earned power user title
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        #expect(h.setup.isPowerUserReady)
        #expect(h.setup.permissionsTitle == "You’re a power user")
        #expect(h.setup.permissionsLead == "All listed permissions are on. Life sets up the rest.")

        // Opt-out is a user choice, not a gap -> still ready
        h.setup.setPermissionOptedOut(.calendars, true)
        #expect(h.setup.permissionState(.calendars) == .optedOut)
        #expect(h.setup.isPowerUserReady)
        #expect(h.setup.permissionsLead == "All listed permissions you chose are on. Life sets up the rest.")
        h.setup.setPermissionOptedOut(.calendars, false)

        // restricted, fail, denied, off, locked, restart MUST prevent all-clear
        for blocking: PermissionState in [.restricted, .fail, .denied, .off, .locked, .restart] {
            h.snapshot = Self.makeSnapshot(defaultState: .on, overrides: [.calendars: blocking])
            await h.setup.refreshPermissions()
            #expect(!h.setup.isPowerUserReady, "state \(blocking) must prevent power user all-clear")
            #expect(h.setup.permissionsTitle == "Let’s make you a power user")
        }
    }

    @Test("Initial disk result skips settings, backup and EventKit and coalesces activation during a read")
    func independentDiskRead() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off),
            run: { _, _ in
                Issue.record("First-run permission checks must not depend on helper commands")
                return (1, "", "")
            })
        defer { h.supervisor.stop(); h.setup.pause(); h.onRead = nil }
        await h.supervisor.refresh()
        var reads = 0
        h.onRead = { quick in
            #expect(!quick)
            reads += 1
            if reads == 1 {
                await h.setup.refreshPermissions(becameActive: true)
                await h.setup.refreshPermissions(becameActive: true)
            }
        }
        await h.setup.enterPermissions()
        #expect(reads == 2)
        #expect(h.setup.permissionState(.fullDiskAccess) == .off)
        #expect(h.setup.permissionsFooterAnswer != nil)
    }

    @Test("Never auto-advances on an existing grant; only explicit Continue or Skip persists completion and advances")
    func neverAutoAdvancesOnGrant() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .on))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()

        #expect(h.setup.step == .permissions)
        #expect(!h.defaults.bool(forKey: Setup.permissionsCompleted))

        await h.setup.refresh()
        #expect(h.setup.step == .permissions)

        h.setup.completePermissions()
        #expect(h.defaults.bool(forKey: Setup.permissionsCompleted))
        #expect(h.setup.step != .permissions)
    }

    @Test("Quit & Reopen persists returning row and transitions through reverified to on")
    func quitAndReopenPersistence() async throws {
        let suite = "SetupPermissionsTests.reopen.\(UUID().uuidString)"
        let ud = try #require(UserDefaults(suiteName: suite))
        defer { ud.removePersistentDomain(forName: suite) }

        let first = try Harness(snapshot: Self.makeSnapshot(defaultState: .off), defaults: ud)
        defer { first.supervisor.stop(); first.setup.pause() }
        await first.supervisor.refresh()
        await first.setup.enterPermissions()

        await first.setup.actOnPermission(.fullDiskAccess)
        #expect(first.asked == [.fullDiskAccess])
        #expect(first.setup.permissionState(.fullDiskAccess) == .waiting)
        #expect(ud.string(forKey: Setup.keptStep) == "permissions")
        #expect(ud.bool(forKey: Setup.returningFromSettings))
        #expect(ud.string(forKey: Setup.returningPermissionRow) == "full_disk_access")
        #expect(first.setup.isAnyPermissionPolling)

        // User comes back without Quit & Reopen -> restart banner offered
        await first.setup.refreshPermissions(becameActive: true)
        #expect(first.setup.permissionState(.fullDiskAccess) == .restart)
        #expect(first.setup.hasRestartPendingPermission)
        #expect(!first.setup.isAnyPermissionPolling)

        // Simulate Quit & Reopen with FDA now granted
        let reopened = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off, overrides: [.fullDiskAccess: .on]),
            defaults: ud)
        defer { reopened.supervisor.stop(); reopened.setup.pause() }
        await reopened.supervisor.refresh()
        await reopened.setup.enterPermissions()
        #expect(reopened.setup.step != .permissions)
        #expect(reopened.setup.isPermissionsCompleted)
        #expect(reopened.setup.permissionState(.fullDiskAccess).isOn)
        #expect(ud.string(forKey: Setup.returningPermissionRow) == nil)
    }

    @Test(
        "Allow in a row asks only enabled quick permissions sequentially; dead Photos/Contacts and disabled features are never asked"
    )
    func quickSequenceContinuesAfterDenial() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off)) { harness, id, _ in
            // Deny calendars, allow everything else
            harness.snapshot.states[id] = (id == .calendars) ? .denied : .on
        }
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar", "imessage"]
        h.setup.todoListBackend = "reminders"

        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked == [.calendars, .reminders, .messages])
        #expect(!h.asked.contains(.photos))
        #expect(!h.asked.contains(.contacts))
        #expect(h.setup.permissionState(.calendars) == .denied)
        #expect(h.setup.permissionState(.reminders) == .on)
        #expect(h.setup.permissionState(.messages) == .on)

        // Denied row is never asked again in a subsequent sequence
        h.asked.removeAll()
        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked.isEmpty)
    }

    @Test("Offloaded Photos and Screen never prompt for Photos or Screen Recording in Allow in a row")
    func offloadedPhotosAndScreenSkipPrompts() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["photos"]
        h.setup.photosSource = "satellite"
        h.setup.screenSource = "satellite"
        h.setup.remembersWords = true

        #expect(!h.setup.isPermissionNeededForFeatures(.photos))
        #expect(!h.setup.isPermissionNeededForFeatures(.screenRecording))
        #expect(!h.setup.isPermissionNeededForFeatures(.fullDiskAccess))
        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked.isEmpty)
    }

    @Test("Fresh installs defer Screen and Unlock and confirm identity after Permissions")
    func freshInstallDefersScreenAndUnlock() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        #expect(!h.setup.isPermissionNeededForFeatures(.screenRecording))
        #expect(!h.setup.isPermissionNeededForFeatures(.accessibility))

        h.setup.completePermissions()
        #expect(h.setup.step == .ai)
        #expect(h.setup.needsIdentityConfirmation)
        #expect(h.setup.expandedPermission == nil)
        h.setup.sources = ["google"]
        h.setup.openPermissions(mode: .settings)
        await h.setup.enterPermissions()
        #expect(!h.setup.applicableSystemPermissions.contains(.fullDiskAccess))
        #expect(!h.setup.live.contains(.computerScreen))
        #expect(!h.setup.live.contains(.unlock))
    }

    @Test("Settings mode titles 'Permissions', names exact gaps, and Done closes the window")
    func settingsModeHonestGapsAndDone() async throws {
        let h = try Harness(
            started: true,
            snapshot: Self.makeSnapshot(defaultState: .on, overrides: [.calendars: .fail, .accessibility: .off]))
        defer { h.supervisor.stop(); h.setup.pause() }
        h.setup.macOSMajorVersion = 27
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        h.setup.screenOnPhone = true

        #expect(h.setup.permissionsMode == .settings)
        #expect(h.setup.permissionsTitle == "Permissions")
        #expect(h.setup.permissionsLead.contains("Device Control and Data Access isn’t on."))
        #expect(h.setup.permissionsLead.contains("Calendars couldn’t be checked."))
        #expect(h.setup.permissionsFooterAnswer == "Done")

        h.setup.completePermissions()
        #expect(h.closed)
    }

    @Test("Dismissing setup invalidates a pending reopen and clears the retry message")
    func dismissReturn() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        await h.setup.actOnPermission(.fullDiskAccess)
        await h.setup.refreshPermissions(becameActive: true)
        h.setup.reopenLifeForPermissions()
        let attempt = h.setup.permissionAttempt
        h.setup.reopenLifeForPermissions()
        #expect(attempt == h.setup.permissionAttempt)
        h.setup.openPage("permissions", permissionRow: "login_items")
        #expect(!h.setup.isReopeningLife)
        #expect(h.setup.permissionAttempt != attempt)
        #expect(h.setup.expandedPermission == .loginItems)
        h.setup.reopenLifeForPermissions()
        h.setup.reportReopenFailure()
        #expect(h.setup.reopenFailure != nil)
        h.setup.cancelSettingsReturn()
        #expect(h.setup.permissionAttempt != attempt)
        #expect(h.setup.reopenFailure == nil)
        #expect(h.setup.expandedPermission == nil)
        #expect(!h.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(h.defaults.string(forKey: Setup.returningPermissionRow) == nil)
    }

    @Test("Google alone does not suggest disk access, but a directed repair can open the row")
    func googleOnlySettings() async throws {
        let h = try Harness(started: true, snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        h.setup.sources = ["google"]
        await h.setup.enterPermissions()
        #expect(!h.setup.applicableSystemPermissions.contains(.fullDiskAccess))
        h.setup.openPermissions(row: .fullDiskAccess)
        #expect(h.setup.applicableSystemPermissions.contains(.fullDiskAccess))
    }

    @Test("Locked Mac holds row in locked state and auto-opens once unlocked")
    func lockedMacWaitsThenOpens() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off, isMacLocked: true))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()

        await h.setup.actOnPermission(.accessibility)
        #expect(h.setup.permissionState(.accessibility) == .locked)
        #expect(h.asked.isEmpty)

        h.snapshot.isMacLocked = false
        await h.setup.refreshPermissions()
        #expect(h.asked == [.accessibility])
        #expect(h.setup.permissionState(.accessibility) == .waiting)
    }

    @Test("Move mode persists across Quit & Reopen even when started == true, keeping Continue and advancing")
    func moveModePersistsAcrossQuitAndReopen() async throws {
        let suite = "SetupPermissionsTests.moveReopen.\(UUID().uuidString)"
        let ud = try #require(UserDefaults(suiteName: suite))
        defer { ud.removePersistentDomain(forName: suite) }

        ud.set(true, forKey: Setup.movePermissionsPending)
        ud.set("permissions", forKey: Setup.keptStep)
        ud.set(true, forKey: Setup.returningFromSettings)
        ud.set("full_disk_access", forKey: Setup.returningPermissionRow)

        let reopened = try Harness(
            started: true,
            step: nil,
            pageID: "permissions",
            snapshot: Self.makeSnapshot(defaultState: .off, overrides: [.fullDiskAccess: .on]),
            defaults: ud)
        defer { reopened.supervisor.stop(); reopened.setup.pause() }

        await reopened.setup.refresh()
        await reopened.setup.enterPermissions()

        #expect(reopened.setup.step == .permissions)
        #expect(!reopened.setup.isPermissionsCompleted)
        #expect(reopened.setup.permissionsMode == .move)
        #expect(reopened.setup.permissionsFooterAnswer == "Continue")

        reopened.setup.completePermissions()
        #expect(!reopened.closed)
        #expect(!ud.bool(forKey: Setup.movePermissionsPending))
        #expect(ud.bool(forKey: Setup.permissionsCompleted))
        #expect(reopened.setup.step != .permissions)
        #expect(reopened.setup.step != .computerScreen)
        #expect(reopened.setup.step != .unlock)
    }

    @Test(
        "Post-move completePermissions accepts skipped Screen Recording and Accessibility without looping into standalone steps"
    )
    func postMoveCompletePermissionsSkipsScreenAndUnlock() async throws {
        let h = try Harness(
            started: true,
            snapshot: Self.makeSnapshot(defaultState: .off, overrides: [.fullDiskAccess: .on]),
            run: { args, _ in
                if args == ["settings"] {
                    return (0, #"{"screen":{"remembersWords":true},"host":{"unlockFromPhone":true}}"#, "")
                }
                if args == ["computer-screen", "status"] {
                    return (0, #"{"screen_recording":"off","accessibility":"off"}"#, "")
                }
                return (0, "{}", "")
            })
        defer { h.supervisor.stop(); h.setup.pause() }

        await h.setup.refresh()
        await h.setup.readScreenAccess()
        h.setup.permissionsMode = .move
        await h.setup.enterPermissions()
        #expect(h.setup.isPermissionNeededForFeatures(.screenRecording))
        #expect(h.setup.isPermissionNeededForFeatures(.accessibility))
        #expect(h.setup.live.contains(.computerScreen))
        #expect(h.setup.live.contains(.unlock))

        h.setup.completePermissions()
        #expect(h.setup.step == .ai)
    }

    @Test("Returning from System Settings without a green read uses honest question copy and keeps Open again working")
    func returningWithoutGreenReadKeepsHonestCopyAndRecovery() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()

        await h.setup.actOnPermission(.fullDiskAccess)
        #expect(h.setup.permissionState(.fullDiskAccess) == .waiting)
        #expect(h.setup.expandedPermission == .fullDiskAccess)

        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.fullDiskAccess) == .restart)
        #expect(h.setup.expandedPermission == .fullDiskAccess)
        #expect(Setup.reopenBannerTitle == "Already switched it on?")
        #expect(Setup.reopenBannerDetail.contains("Reopen Life to check"))
        #expect(Setup.restartRowDetail.contains("Already switched it on?"))
        #expect(!Setup.restartRowDetail.contains("It’s switched on"))
        #expect(!Setup.restartRowDetail.contains("It's switched on"))

        // Tapping "Open again" from `.restart` reopens Settings and resumes polling.
        h.asked.removeAll()
        await h.setup.actOnPermission(.fullDiskAccess)
        #expect(h.asked == [.fullDiskAccess])
        #expect(h.setup.permissionState(.fullDiskAccess) == .waiting)
        #expect(h.setup.isAnyPermissionPolling)
    }

    @Test("Deep-linking permissions?row=<id> while already on .permissions focuses and expands the target row")
    func deepLinkRowWhileAlreadyOnPermissions() async throws {
        let h = try Harness(
            started: true, snapshot: Self.makeSnapshot(defaultState: .on, overrides: [.calendars: .off]))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()

        h.setup.expandedPermission = nil
        h.setup.isQuickPermissionsExpanded = false

        h.setup.openPage("permissions", permissionRow: "calendars")
        #expect(h.setup.step == .permissions)
        #expect(h.setup.expandedPermission == .calendars)
        #expect(h.setup.isQuickPermissionsExpanded)
    }
}
