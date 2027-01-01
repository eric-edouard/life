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
        var askedAs: [PermissionState] = []
        var activations = 0
        var closed = false
        var reopened = false
        var cleared: [PermissionID] = []
        var canClear = true
        var settingsVisits = 0
        /// Runs once inside the next read, before it answers.
        var duringRead: (@MainActor () async -> Void)?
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
                activate: { box?.activations += 1 },
                closeWindow: { box?.closed = true },
                signIn: { _, _, _, _ in },
                qrImage: { _ in nil },
                defaults: ud,
                sleep: { _ in },
                readPermissions: { quick in
                    await box?.onRead?(quick)
                    let answer = box?.snapshot ?? PermissionsSnapshot()
                    let work = box?.duringRead
                    box?.duringRead = nil
                    await work?()
                    return answer
                },
                askPermission: { id, state in
                    guard let box else { return }
                    box.asked.append(id)
                    box.askedAs.append(state)
                    onAsk?(box, id, state)
                },
                clearPermission: { id in
                    box?.cleared.append(id)
                    return box?.canClear ?? false
                },
                systemSettingsVisits: { box?.settingsVisits ?? 0 },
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

    @Test(
        "Initial disk result comes before EventKit, skips settings and backup, and coalesces activation during a read")
    func independentDiskRead() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off),
            run: { _, _ in
                Issue.record("First-run permission checks must not depend on helper commands")
                return (1, "", "")
            })
        defer { h.supervisor.stop(); h.setup.pause(); h.onRead = nil }
        await h.supervisor.refresh()
        var reads: [Bool] = []
        var back: [Task<Void, Never>] = []
        h.onRead = { quick in
            reads.append(quick)
            if reads.count == 1 {
                back = (0..<2).map { _ in Task { await h.setup.refreshPermissions(becameActive: true) } }
                for _ in 0..<5 { await Task.yield() }
            }
        }
        await h.setup.enterPermissions()
        for task in back { await task.value }
        #expect(reads == [false, true, false, true])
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
        // A page opened by itself keeps its return apart from the first run's place.
        #expect(ud.string(forKey: Setup.returningPage) == "permissions")
        #expect(ud.string(forKey: Setup.returningOrigin) == PermissionReturnOrigin.explicit.rawValue)
        #expect(ud.string(forKey: Setup.keptStep) == nil)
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
        // The next row still off opens; the page stays until he leaves it or all is on.
        #expect(reopened.setup.step == .permissions && !reopened.setup.isPermissionsCompleted)
        #expect(reopened.activations == 1)
        #expect(reopened.setup.permissionState(.fullDiskAccess).isOn)
        #expect(reopened.setup.expandedPermission == .screenRecording)
        #expect(reopened.setup.creamPermissionRow == .screenRecording && !reopened.setup.isPermissionsFooterCream)
        #expect(ud.string(forKey: Setup.returningPermissionRow) == nil)

        // Screen Recording needs a reopen of its own, which comes back to the same page.
        await reopened.setup.actOnPermission(.screenRecording)
        #expect(ud.string(forKey: Setup.returningPermissionRow) == "screen_recording")
        reopened.setup.reopenLifeForPermissions()
        let third = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .on, overrides: [.accessibility: .off]), defaults: ud)
        defer { third.supervisor.stop(); third.setup.pause() }
        await third.supervisor.refresh()
        await third.setup.enterPermissions()
        #expect(third.setup.step == .permissions && third.setup.expandedPermission == .accessibility)

        // The last one on ends the page by itself.
        await third.setup.actOnPermission(.accessibility)
        third.snapshot.states[.accessibility] = .on
        await third.setup.refreshPermissions()
        #expect(third.setup.isPermissionsCompleted && third.setup.step != .permissions)
    }

    @Test(
        "First run's Allow in a row asks for Calendars, Reminders and Messages in turn; Photos and Contacts are never asked"
    )
    func quickSequenceContinuesAfterDenial() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off)) { harness, id, _ in
            // Deny calendars, allow everything else
            harness.snapshot.states[id] = (id == .calendars) ? .denied : .on
        }
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()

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
        h.setup.permissionsMode = .settings

        #expect(!h.setup.isPermissionNeededForFeatures(.photos))
        #expect(!h.setup.isPermissionNeededForFeatures(.screenRecording))
        #expect(!h.setup.isPermissionNeededForFeatures(.fullDiskAccess))
        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked.isEmpty)
    }

    @Test("First run lists every permission Life uses before anything needs it; Settings lists what is needed")
    func firstRunListsAll() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        #expect(
            h.setup.applicablePermissions == [
                .fullDiskAccess, .screenRecording, .accessibility, .loginItems, .calendars, .reminders, .messages,
            ])
        #expect(h.setup.expandedPermission == .fullDiskAccess)

        h.setup.completePermissions()
        #expect(h.setup.step == .ai)
        #expect(h.setup.needsIdentityConfirmation)
        h.setup.sources = ["google"]
        h.setup.openPermissions(mode: .settings)
        await h.setup.enterPermissions()
        #expect(!h.setup.applicableSystemPermissions.contains(.fullDiskAccess))
        #expect(h.setup.applicableQuickPermissions.isEmpty)
        // Opened at one row, that row shows even while nothing needs it.
        h.setup.openPermissions(row: .reminders, mode: .settings)
        #expect(h.setup.applicableQuickPermissions == [.reminders])
        #expect(h.setup.live.contains(.computerScreen))
        // Unlock waits for a phone.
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
        #expect(!h.setup.live.contains(.unlock))

        h.setup.completePermissions()
        #expect(h.setup.step == .move && h.setup.effectiveMoveMode == .restored)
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

    // MARK: - Fix it: an old yes macOS keeps for another build of Life

    /// Life opened anew, on the Permissions page, with the defaults an earlier launch left.
    private func openedAgain(
        _ defaults: UserDefaults, visits: Int = 0, live: PermissionState = .off
    ) async throws -> Harness {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off, overrides: [.screenRecording: live]), defaults: defaults)
        h.settingsVisits = visits
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        return h
    }

    private func emptyDefaults(_ name: String) throws -> UserDefaults {
        let ud = try #require(UserDefaults(suiteName: "SetupPermissionsTests.\(name)"))
        ud.removePersistentDomain(forName: "SetupPermissionsTests.\(name)")
        return ud
    }

    @Test("A reopen that didn't help offers Fix it, which clears that one permission and asks again")
    func fixAfterReopen() async throws {
        let ud = try emptyDefaults("fix")
        defer { ud.removePersistentDomain(forName: "SetupPermissionsTests.fix") }
        let first = try await openedAgain(ud)
        defer { first.supervisor.stop(); first.setup.pause() }
        await first.setup.actOnPermission(.screenRecording)
        await first.setup.actOnPermission(.fullDiskAccess)
        first.settingsVisits = 1
        await first.setup.refreshPermissions(becameActive: true)
        // Never before a reopen, even when the page comes back in the same launch: a yes just given still reads as off.
        #expect(first.setup.permissionState(.screenRecording) == .restart)
        await first.setup.enterPermissions()
        await first.setup.repairPermission(.screenRecording)
        #expect(first.cleared.isEmpty)
        first.setup.reopenLifeForPermissions()

        let second = try await openedAgain(ud)
        defer { second.supervisor.stop(); second.setup.pause() }
        #expect(second.setup.permissionState(.screenRecording) == .refused)
        // Two rows waited; the one with no question of its own is left as it is.
        #expect(second.setup.permissionState(.fullDiskAccess) == .off)
        await second.setup.repairPermission(.fullDiskAccess)
        await second.setup.repairPermission(.screenRecording)
        #expect(second.cleared == [.screenRecording])
        #expect(second.asked == [.screenRecording])
        #expect(second.setup.permissionState(.screenRecording) == .waiting)
    }

    @Test("A yes given before the first press, before the reopen or after a failed one is never cleared")
    func freshYesIsKept() async throws {
        let ud = try emptyDefaults("fresh")
        defer { ud.removePersistentDomain(forName: "SetupPermissionsTests.fresh") }
        let first = try await openedAgain(ud)
        defer { first.supervisor.stop(); first.setup.pause() }
        await first.setup.actOnPermission(.screenRecording)
        let works = try await openedAgain(ud, live: .on)
        defer { works.supervisor.stop(); works.setup.pause() }
        #expect(works.setup.permissionState(.screenRecording).isOn)
        await works.setup.repairPermission(.screenRecording)
        #expect(works.cleared.isEmpty)

        // Turned on after a reopen that failed: Fix it gives way to another reopen, even pressed before the page looked again.
        await first.setup.actOnPermission(.screenRecording)
        let failed = try await openedAgain(ud)
        defer { failed.supervisor.stop(); failed.setup.pause() }
        #expect(failed.setup.permissionState(.screenRecording) == .refused)
        failed.settingsVisits = 1
        await failed.setup.repairPermission(.screenRecording)
        #expect(failed.cleared.isEmpty)
        #expect(failed.setup.permissionState(.screenRecording) == .restart)

        // Turned on since this launch, before the page showed.
        failed.setup.reopenLifeForPermissions()
        let visited = try await openedAgain(ud, visits: 1)
        defer { visited.supervisor.stop(); visited.setup.pause() }
        #expect(visited.setup.permissionState(.screenRecording) == .off)
    }

    @Test("Accessibility and Calendars offer Fix it back from System Settings, never after a plain no")
    func fixWithoutReopen() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off),
            onAsk: { h, id, _ in if id == .calendars { h.snapshot.states[.calendars] = .denied } })
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["imessage", "calendar"]

        await h.setup.actOnPermission(.accessibility)
        // macOS's own window closed, before System Settings came up: nothing to fix yet.
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.accessibility) == .off)
        h.settingsVisits = 1
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.accessibility) == .refused)
        #expect(h.setup.isAnyPermissionPolling)
        // Turned on a moment later: it says so by itself.
        h.snapshot.states[.accessibility] = .on
        await h.setup.refreshPermissions()
        #expect(h.setup.permissionState(.accessibility).isOn)

        // He said no to macOS's own question.
        await h.setup.actOnPermission(.calendars)
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.calendars) == .denied)
        // He then went to System Settings, and it still refuses.
        await h.setup.actOnPermission(.calendars)
        h.settingsVisits = 2
        await h.setup.refreshPermissions()
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.calendars) == .refused)
        // Another visit hides it until the check fails again.
        h.settingsVisits = 3
        await h.setup.refreshPermissions()
        #expect(h.setup.permissionState(.calendars) != .refused)
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.calendars) == .refused)

        // A check that fails, or a managed Mac, is no refusal: nothing is cleared.
        for unknown in [PermissionState.fail, .restricted] {
            h.snapshot.states[.calendars] = unknown
            await h.setup.repairPermission(.calendars)
            #expect(h.cleared.isEmpty)
            #expect(h.setup.permissionState(.calendars) == unknown)
            h.setup.permissionStates[.calendars] = .refused
            h.snapshot.states[.calendars] = .denied
        }

        // Its "Open Settings" goes there, never to macOS's question.
        await h.setup.actOnPermission(.calendars)
        #expect(h.askedAs.last == .denied)
        h.settingsVisits = 4
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.calendars) == .refused)

        // It can't be cleared: System Settings is what is left.
        h.canClear = false
        h.asked = []
        await h.setup.repairPermission(.calendars)
        #expect(h.cleared == [.calendars])
        #expect(h.asked == [.calendars])
    }

    @Test("Coming back while a poll is reading still counts as coming back")
    func returnDuringRead() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        await h.setup.actOnPermission(.accessibility)
        h.settingsVisits = 1
        var back: Task<Void, Never>?
        h.duringRead = {
            back = Task { await h.setup.refreshPermissions(becameActive: true) }
            await Task.yield()
        }
        await h.setup.refreshPermissions()
        await back?.value
        #expect(h.setup.permissionState(.accessibility) == .refused)
    }

    @Test("Only Life's own entry is cleared, for one permission, and never without Life's id")
    func clearArguments() {
        let cleared = PermissionID.allCases.compactMap { $0.clearArguments(bundleID: "app.example") }
        #expect(
            cleared == [
                ["reset", "ScreenCapture", "app.example"],
                ["reset", "Accessibility", "app.example"],
                ["reset", "Calendar", "app.example"],
            ])
        #expect(PermissionID.screenRecording.clearArguments(bundleID: nil) == nil)
        #expect(PermissionID.screenRecording.clearArguments(bundleID: "") == nil)
    }

    @Test("Cleared, but macOS asks nothing: the row leads to System Settings instead of waiting for ever")
    func clearedButNotAsked() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        h.setup.permissionStates[.calendars] = .refused
        h.setup.settingsVisitsSeen[.calendars] = 0
        await h.setup.repairPermission(.calendars)
        #expect(h.cleared == [.calendars])
        #expect(h.setup.permissionState(.calendars) == .denied)
        #expect(!h.setup.isAnyPermissionPolling)
        await h.setup.actOnPermission(.calendars)
        #expect(h.askedAs == [.off, .denied])
    }

    @Test("In a row, one macOS never asked for keeps its way to System Settings while the next is asked")
    func neverAskedInARow() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off),
            onAsk: { h, id, _ in if id == .reminders { h.snapshot.states[.reminders] = .on } })
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        h.setup.todoListBackend = "reminders"
        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked == [.calendars, .reminders, .messages])
        await h.setup.refreshPermissions()
        #expect(h.setup.permissionState(.calendars) == .denied)
        #expect(h.setup.permissionState(.reminders).isOn)
        // Turned on in System Settings, then off again: macOS's own answer counts from there.
        h.snapshot.states[.calendars] = .on
        await h.setup.refreshPermissions()
        h.snapshot.states[.calendars] = .off
        await h.setup.refreshPermissions()
        #expect(h.setup.permissionState(.calendars) == .off)
    }

    @Test("A yes given as the Mac is unlocked, or while a poll reads, is seen")
    func yesDuringAnotherRead() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off, isMacLocked: true),
            onAsk: { h, id, _ in h.snapshot.states[id] = .on })
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        h.setup.todoListBackend = "reminders"
        await h.setup.actOnPermission(.calendars)
        #expect(h.setup.permissionState(.calendars) == .locked)
        h.snapshot.isMacLocked = false
        await h.setup.refreshPermissions()
        #expect(h.asked == [.calendars])
        #expect(h.setup.permissionState(.calendars).isOn)

        var asked: Task<Void, Never>?
        h.duringRead = {
            asked = Task { await h.setup.actOnPermission(.reminders) }
            for _ in 0..<5 { await Task.yield() }
        }
        await h.setup.refreshPermissions()
        await asked?.value
        #expect(h.setup.permissionState(.reminders).isOn)
    }

    @Test("Closing the page ends what waits for a read: nothing is read, polled, asked or cleared afterwards")
    func closedDuringRead() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off, isMacLocked: true))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        await h.setup.actOnPermission(.calendars)
        h.setup.permissionStates[.accessibility] = .waiting
        h.setup.permissionStates[.screenRecording] = .refused
        h.setup.settingsVisitsSeen[.screenRecording] = 0
        h.snapshot.isMacLocked = false
        var waiting: [Task<Void, Never>] = []
        h.duringRead = {
            waiting = [
                Task { await h.setup.refreshPermissions() },
                Task { await h.setup.repairPermission(.screenRecording) },
            ]
            for _ in 0..<5 { await Task.yield() }
            h.setup.pause()
            // Only a read begun after the page closed would run this.
            h.duringRead = { Issue.record("read after the page closed") }
        }
        await h.setup.refreshPermissions()
        for task in waiting { await task.value }
        #expect(h.asked.isEmpty)
        #expect(h.cleared.isEmpty)
        #expect(h.setup.permissionPollingTask == nil)
        // Opened again, it reads afresh.
        h.duringRead = nil
        h.snapshot.states[.accessibility] = .on
        await h.setup.enterPermissions()
        #expect(h.setup.permissionState(.accessibility).isOn)
    }

    @Test("Closing the page while macOS asks starts no poll and asks for nothing more")
    func closedWhileAsking() async throws {
        let h = try Harness(
            snapshot: Self.makeSnapshot(defaultState: .off), onAsk: { h, _, _ in h.setup.pause() })
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["calendar"]
        h.setup.todoListBackend = "reminders"
        await h.setup.allowQuickPermissionsInARow()
        #expect(h.asked == [.calendars])
        #expect(h.setup.permissionPollingTask == nil)
        await h.setup.actOnPermission(.accessibility)
        #expect(h.setup.permissionPollingTask == nil)
    }

    @Test("Going to another page, by the menu or Back, ends a Fix it still reading: nothing is cleared or asked there")
    func otherPageDuringRepair() async throws {
        let leaves: [@MainActor (Setup) -> Void] = [{ $0.jump(to: .ai) }, { $0.back() }]
        for leave in leaves {
            let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
            defer { h.supervisor.stop(); h.setup.pause() }
            await h.supervisor.refresh()
            await h.setup.enterPermissions()
            h.setup.permissionStates[.accessibility] = .refused
            h.setup.settingsVisitsSeen[.accessibility] = 0
            h.duringRead = { leave(h.setup) }
            await h.setup.repairPermission(.accessibility)
            #expect(h.setup.step != .permissions)
            #expect(h.cleared.isEmpty)
            #expect(h.asked.isEmpty)
            #expect(h.setup.permissionPollingTask == nil)
        }
    }

    @Test("Leaving and coming back while Fix it still reads does not bring that repair back")
    func returnDuringRepair() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.permissionStates[.accessibility] = .refused
        h.setup.settingsVisitsSeen[.accessibility] = 0
        var again: Task<Void, Never>?
        h.duringRead = {
            h.setup.back()
            #expect(h.setup.step != .permissions)
            h.setup.advance()
            if h.setup.step != .permissions { h.setup.jump(to: .permissions) }
            again = Task { await h.setup.enterPermissions() }
            for _ in 0..<5 { await Task.yield() }
        }
        await h.setup.repairPermission(.accessibility)
        await again?.value
        #expect(h.setup.step == .permissions)
        #expect(h.cleared.isEmpty)
        #expect(h.asked.isEmpty)
        // Asked for again, it goes through.
        await h.setup.repairPermission(.accessibility)
        #expect(h.cleared == [.accessibility])
    }

    @Test("Declining one permission, then visiting System Settings for another, or closing the page, offers no Fix it")
    func declinedIsNotRefused() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.sources = ["imessage"]
        await h.setup.actOnPermission(.accessibility)
        await h.setup.refreshPermissions(becameActive: true)
        await h.setup.actOnPermission(.fullDiskAccess)
        h.settingsVisits = 1
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.accessibility) == .off)

        // Screen Recording declined, the window closed: a later launch has nothing to repair.
        await h.setup.actOnPermission(.screenRecording)
        h.setup.cancelSettingsReturn()
        h.setup.pause()
        let later = try Harness(snapshot: Self.makeSnapshot(defaultState: .off), defaults: h.defaults)
        defer { later.supervisor.stop(); later.setup.pause() }
        await later.supervisor.refresh()
        await later.setup.enterPermissions()
        #expect(later.setup.permissionState(.screenRecording) == .off)
    }

    @Test("A refused permission he visited stays in the reopen when another one is opened after it")
    func refusedThenReopenedWithAnother() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.permissionStates[.screenRecording] = .refused
        h.setup.settingsVisitsSeen[.screenRecording] = 0
        h.settingsVisits = 1
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.screenRecording) == .restart)
        await h.setup.actOnPermission(.fullDiskAccess)
        h.setup.reopenLifeForPermissions()
        let sent = h.defaults.dictionary(forKey: Setup.sentPermissionRows) as? [String: String] ?? [:]
        #expect(
            Set(sent.keys) == [PermissionID.fullDiskAccess.rawValue, PermissionID.screenRecording.rawValue])
    }

    @Test("A permission declined before the window closed gets no Fix it from a reopen for another one, window kept")
    func declinedThenReopenedForAnother() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        await h.setup.actOnPermission(.screenRecording)
        await h.setup.refreshPermissions(becameActive: true)
        #expect(h.setup.permissionState(.screenRecording) == .restart)
        h.setup.cancelSettingsReturn()
        h.setup.pause()

        await h.setup.enterPermissions()
        await h.setup.actOnPermission(.fullDiskAccess)
        await h.setup.refreshPermissions(becameActive: true)
        h.setup.reopenLifeForPermissions()
        #expect(h.reopened)
        let sent = h.defaults.dictionary(forKey: Setup.sentPermissionRows) as? [String: String] ?? [:]
        #expect(Set(sent.keys) == [PermissionID.fullDiskAccess.rawValue])
    }

    @Test("Fix it and Reopen Life never cross: whichever began first goes on alone")
    func repairAndReopen() async throws {
        let h = try Harness(snapshot: Self.makeSnapshot(defaultState: .off))
        defer { h.supervisor.stop(); h.setup.pause() }
        await h.supervisor.refresh()
        await h.setup.enterPermissions()
        h.setup.permissionStates[.accessibility] = .refused
        h.setup.settingsVisitsSeen[.accessibility] = 0
        h.duringRead = { h.setup.reopenLifeForPermissions() }
        await h.setup.repairPermission(.accessibility)
        #expect(!h.reopened)
        #expect(h.cleared == [.accessibility])
        #expect(h.asked == [.accessibility])

        h.setup.permissionStates[.accessibility] = .refused
        h.setup.reopenLifeForPermissions()
        #expect(h.reopened)
        await h.setup.repairPermission(.accessibility)
        #expect(h.cleared == [.accessibility])
    }

    @Test("the second Mac's Allow clears a refused screen entry once per launch, never one that works or can't be read")
    func screenAllowOnSecondMac() {
        #expect(ScreenAllowStep(missing: ["screen_recording"], hasAsked: false) == .clearThenAsk)
        #expect(ScreenAllowStep(missing: ["screen_recording"], hasAsked: true) == .openSettings)
        for hasAsked in [false, true] {
            #expect(ScreenAllowStep(missing: nil, hasAsked: hasAsked) == .openSettings)
            #expect(ScreenAllowStep(missing: [], hasAsked: hasAsked) == .nothing)
            #expect(ScreenAllowStep(missing: ["full_disk_access"], hasAsked: hasAsked) == .nothing)
        }
    }
}
