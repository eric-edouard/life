import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

/// A made-up Mac behind "Let your computer reach you": the settings hold what setup writes, and macOS allows what
/// `allow` says, whatever setup asked.
@MainActor private final class ScreenMac {
    let replay: Replay
    private var settings: [String: Bool]
    private var access = ["screen_recording": "needed", "accessibility": "needed"]

    init(started: Bool = false, settings: [String: Bool] = [:]) throws {
        self.settings = settings
        replay = try Replay(started: started, paired: started)
        publish()
        replay.holdRun = { [weak self] args in
            guard let self, args.starts(with: ["settings", "set"]), args.count > 3 else { return }
            self.settings[args[2]] = args[3] == "true"
            self.publish()
        }
    }

    func allow(_ part: ScreenPart, _ isAllowed: Bool = true) {
        access[part.rawValue] = isAllowed ? "done" : "needed"
        publish()
    }

    var screenOnPhone: Bool? { settings["host.screenOnPhone"] }
    var remembersWords: Bool? { settings["screen.remembersWords"] }
    var asked: [String] { replay.ran.filter { $0.starts(with: ["computer-screen", "ask"]) }.compactMap(\.last) }

    private func publish() {
        let host = screenOnPhone.map { "\"screenOnPhone\":\($0)" } ?? ""
        let screen = remembersWords.map { "\"remembersWords\":\($0)" } ?? ""
        replay.replies["settings"] = (
            0, "{\"sources\":[],\"host\":{\(host)},\"screen\":{\(screen)}}", ""
        )
        let read = access.map { "\"\($0.key)\":\"\($0.value)\"" }.joined(separator: ",")
        replay.replies["computer-screen status"] = (0, "{\(read)}", "")
    }
}

@MainActor @Suite struct SetupComputerScreenTests {
    private func opened(_ mac: ScreenMac, step: SetupStep? = .computerScreen) async -> Setup {
        let setup = mac.replay.setup(step: step)
        await setup.refresh()
        await setup.enterScreen()
        return setup
    }

    @Test("A tap during screen entry cannot start an ask that entry would erase")
    func tapDuringEntry() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        mac.replay.holdRun = { args in
            if args == ["settings"] { await setup.answerScreen() }
        }
        await setup.enterScreen()
        #expect(mac.asked.isEmpty && !setup.isSavingScreen)
        await setup.answerScreen()
        #expect(mac.asked == ["screen_recording"])
    }

    @Test("Closing setup while checking access never opens Settings afterward")
    func closeDuringRead() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        mac.replay.holdRun = { args in
            if args == ["computer-screen", "status"] { setup.cancelSettingsReturn() }
        }
        await setup.answerScreen()
        #expect(mac.asked.isEmpty && mac.remembersWords == nil)
        #expect(!mac.replay.defaults.bool(forKey: Setup.returningFromSettings))
    }

    @Test("setup-screen-uses: each yes requests only its missing permission and waits for proof")
    func oneUseAtATime() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.step == .computerScreen && setup.screenUse == .find)
        #expect(setup.screenAnswer == "Turn it on" && setup.canLeaveScreenOff)
        await setup.answerScreen()
        #expect(mac.asked == ["screen_recording"] && mac.remembersWords == nil)
        #expect(setup.screenUse == .find && setup.canLeaveScreenOff && setup.screenAnswer == "Try again")
        mac.allow(.screen)
        await setup.answerScreen()
        #expect(mac.remembersWords == true && mac.screenOnPhone == nil && setup.screenUse == .phone)
        #expect(!mac.replay.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(setup.screenAnswer == "Allow control")
        await setup.answerScreen()
        #expect(mac.asked == ["screen_recording", "accessibility"] && mac.screenOnPhone == nil)
        #expect(setup.screenUse == .phone && setup.canLeaveScreenOff)
        mac.allow(.control)
        await setup.answerScreen()
        #expect(mac.screenOnPhone == true && setup.step == .ai)
    }

    @Test("setup-screen-stale: an unreadable status cannot authorize a use even after an earlier grant")
    func staleGrant() async throws {
        let mac = try ScreenMac()
        mac.allow(.screen)
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        mac.replay.replies["computer-screen status"] = (1, "", "")
        await setup.answerScreen()
        #expect(mac.remembersWords == nil && setup.screenUse == .find && setup.saveWhy != nil)
        #expect(mac.asked.isEmpty && setup.canLeaveScreenOff)
    }

    @Test("setup-screen-return: Quit & Reopen resumes the requested use even after a grant changes the list")
    func resumeAfterGrant() async throws {
        let mac = try ScreenMac(started: true, settings: ["host.screenOnPhone": true])
        mac.allow(.control)
        let first = await opened(mac)
        await first.answerScreen()
        #expect(mac.asked == ["screen_recording"] && first.screenUse == .phone)
        mac.allow(.screen)
        let later = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); first.pause(); later.pause() }
        #expect(later.step == .computerScreen && later.screenUse == .phone && later.screenAnswer == "Done")
        await later.answerScreen()
        #expect(later.closingState != nil && mac.remembersWords == nil)
        #expect(mac.asked == ["screen_recording"])
    }

    @Test("setup-screen-allowed: a use macOS already allows takes one tap and asks nothing")
    func alreadyAllowed() async throws {
        let mac = try ScreenMac()
        for part in ScreenPart.allCases { mac.allow(part) }
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        for _ in ScreenUse.allCases {
            #expect(setup.screenAnswer == "Turn it on")
            await setup.answerScreen()
        }
        #expect(mac.asked.isEmpty && setup.step == .ai)
        #expect(mac.remembersWords == true && mac.screenOnPhone == true)
    }

    @Test(
        "setup-screen-missing-permission: missing permission exposes link target for PermissionsStep without prompting",
        arguments: [
            (ScreenUse.find, ScreenPart.screen, PermissionID.screenRecording), (.phone, .control, .accessibility),
        ])
    func missingPermissionExposesRow(_ use: ScreenUse, _ refused: ScreenPart, _ expectedRow: PermissionID) async throws
    {
        let mac = try ScreenMac()
        for part in ScreenPart.allCases where part != refused { mac.allow(part) }
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        while setup.screenUse != use { await setup.answerScreen() }
        #expect(setup.missingScreenPermission == expectedRow)
        #expect(mac.asked.isEmpty)
    }

    @Test(
        "setup-screen-not-now: Not now leaves only that use off, and asks macOS nothing", arguments: ScreenUse.allCases)
    func notNow(_ off: ScreenUse) async throws {
        let mac = try ScreenMac()
        for part in ScreenPart.allCases { mac.allow(part) }
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        while setup.step == .computerScreen {
            if setup.screenUse == off { await setup.leaveScreenOff() } else { await setup.answerScreen() }
        }
        #expect(mac.asked.isEmpty && setup.step == .ai)
        #expect(mac.remembersWords == (off != .find))
        #expect(mac.screenOnPhone == (off != .phone))
    }

    @Test("setup-screen-reopen: closed visit starts fresh at the first use")
    func quitAndReopen() async throws {
        let mac = try ScreenMac()
        let first = await opened(mac)
        await first.leaveScreenOff()
        #expect(first.screenUse == .phone)
        first.pause()
        let later = await opened(mac)
        defer { mac.replay.supervisor.stop(); later.pause() }
        #expect(later.screenUse == .find && later.screenAnswer == "Turn it on")
    }

    @Test("setup-screen-back: Back shows the use before and stops at the standalone entry")
    func back() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        await setup.leaveScreenOff()
        #expect(setup.screenUse == .phone && setup.canGoBack)
        setup.back()
        #expect(setup.step == .computerScreen && setup.screenUse == .find)
        #expect(!setup.canGoBack)
    }

    @Test("setup-screen-unsaved: a choice Life couldn't save stays on its use, says so, and takes another try")
    func unsaved() async throws {
        let mac = try ScreenMac()
        mac.allow(.screen)
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        let refused = ["settings", "set", "screen.remembersWords", "true", "--setup"].joined(separator: " ")
        mac.replay.replies[refused] = (1, "", "busy")
        await setup.answerScreen()
        #expect(setup.screenUse == .find && setup.screenAnswer == "Try again" && setup.canLeaveScreenOff)
        #expect(setup.saveWhy == "Life couldn’t save your choice. Nothing changed.")
        mac.replay.replies[refused] = nil
        await setup.answerScreen()
        #expect(setup.screenUse == .phone && setup.saveWhy == nil)
    }

    @Test("setup-screen-alone: from his settings it shows only what is on and broken, else what is off, and ends there")
    func alone() async throws {
        let broken = try ScreenMac(
            started: true, settings: ["host.screenOnPhone": true, "screen.remembersWords": true])
        broken.allow(.screen)
        let fix = await opened(broken)
        defer { broken.replay.supervisor.stop(); fix.pause() }
        #expect(fix.screenUse == .phone && fix.progressSteps.isEmpty && !fix.canGoBack)
        #expect(fix.missingScreenPermission == .accessibility)
        #expect(fix.screenAnswer == "Allow control" && fix.canLeaveScreenOff)
        await fix.answerScreen()
        #expect(broken.asked == ["accessibility"] && fix.closingState == nil)
        // Not now changes nothing there.
        await fix.leaveScreenOff()
        #expect(broken.screenOnPhone == true && fix.closingState != nil)

        let off = try ScreenMac(started: true, settings: ["host.screenOnPhone": true])
        for part in ScreenPart.allCases { off.allow(part) }
        let add = await opened(off)
        defer { off.replay.supervisor.stop(); add.pause() }
        #expect(add.screenUse == .find && add.screenAnswer == "Turn it on")
        await add.answerScreen()
        #expect(off.remembersWords == true && add.closingState != nil)

        let whole = try ScreenMac(
            started: true,
            settings: ["host.screenOnPhone": true, "screen.remembersWords": true])
        for part in ScreenPart.allCases { whole.allow(part) }
        let look = await opened(whole)
        defer { whole.replay.supervisor.stop(); look.pause() }
        #expect(look.screenAnswer == "Done" && !look.canLeaveScreenOff)
        await look.answerScreen()
        #expect(!whole.replay.ran.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("setup-screen-set-up-before: a Mac set up before the page is never sent to it")
    func setUpBefore() async throws {
        let mac = try ScreenMac(started: true, settings: ["screen.remembersWords": true])
        let setup = mac.replay.setup(step: nil)
        await mac.replay.supervisor.refresh()
        await setup.readSettings(refreshVoice: false)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.screenAccess.isEmpty && setup.step != .computerScreen)
        #expect(Setup.startPage(mac.replay.info, in: mac.replay.defaults) == nil)
    }

    @Test(
        "setup-screen-post-restore-missing-permissions: a restored Mac with enabled screen features missing OS permissions keeps computerScreen in live"
    )
    func postRestoreMissingPermissions() async throws {
        let mac = try ScreenMac(
            started: true, settings: ["host.screenOnPhone": true, "screen.remembersWords": true])
        mac.allow(.control)
        let setup = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.live.contains(.computerScreen))
        #expect(setup.screenUses == [.find, .phone])

        mac.allow(.screen)
        await setup.readScreenAccess()
        #expect(!setup.live.contains(.computerScreen))
    }

    @Test("setup-screen-first-run: after the AI both uses are asked for, and the last answer goes on to Sources")
    func firstRun() async throws {
        let mac = try ScreenMac()
        for part in ScreenPart.allCases { mac.allow(part) }
        mac.replay.info = try answer(started: true, paired: false, wanted: [], fullDiskAccess: true)
        mac.replay.defaults.set(SetupStep.computerScreen.rawValue, forKey: Setup.keptStep)
        mac.replay.defaults.set(true, forKey: Setup.aiDeferredInSetup)
        let setup = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.step == .computerScreen && setup.screenUses == [.find, .phone])
        await setup.leaveScreenOff()
        #expect(setup.step == .computerScreen && setup.screenUse == .phone)
        await setup.answerScreen()
        #expect(mac.remembersWords == false && mac.screenOnPhone == true)
        #expect(setup.step == .sources)
    }

    @Test("setup-screen-first-run-resumed: opened again midway, a use he said no to is not asked twice")
    func firstRunResumed() async throws {
        let mac = try ScreenMac(settings: ["screen.remembersWords": false])
        mac.replay.info = try answer(started: true, paired: false, wanted: [], fullDiskAccess: true)
        mac.replay.defaults.set(SetupStep.computerScreen.rawValue, forKey: Setup.keptStep)
        mac.replay.defaults.set(true, forKey: Setup.aiDeferredInSetup)
        let setup = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.step == .computerScreen && setup.screenUses == [.phone])
    }
}
