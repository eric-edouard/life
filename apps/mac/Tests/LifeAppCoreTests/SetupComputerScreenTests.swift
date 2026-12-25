import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

/// A made-up Mac behind "Let your computer reach you": the settings hold what setup writes, and macOS allows what
/// `allow` says, whatever setup asked.
@MainActor private final class ScreenMac {
    let replay: Replay
    private var settings: [String: Bool]
    private var access = ["screen_recording": "needed", "microphone": "needed", "accessibility": "needed"]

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
    var listensToCalls: Bool? { settings["voice.listensToCalls"] }
    var remembersWords: Bool? { settings["screen.remembersWords"] }
    var asked: [String] { replay.ran.filter { $0.starts(with: ["computer-screen", "ask"]) }.compactMap(\.last) }

    private func publish() {
        let host = screenOnPhone.map { "\"screenOnPhone\":\($0)" } ?? ""
        let voice = listensToCalls.map { "\"listensToCalls\":\($0)" } ?? ""
        let screen = remembersWords.map { "\"remembersWords\":\($0)" } ?? ""
        replay.replies["settings"] = (
            0, "{\"sources\":[],\"host\":{\(host)},\"voice\":{\(voice)},\"screen\":{\(screen)}}", ""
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

    @Test("setup-screen-uses: each yes asks only what its use misses, and turns on that use alone, last")
    func oneUseAtATime() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.step == .computerScreen && setup.screenUse == .find)
        #expect(setup.screenAnswer == "Turn it on" && setup.canLeaveScreenOff)
        await setup.answerScreen()
        // macOS was asked, and nothing is on before it says yes: only Not now and its pane are left.
        #expect(mac.asked == ["screen_recording"] && mac.remembersWords == nil)
        #expect(setup.screenAnswer == nil && setup.refusedPart == .screen && setup.canLeaveScreenOff)
        mac.allow(.screen)
        await setup.refresh()
        #expect(setup.screenAnswer == "Continue" && !setup.canLeaveScreenOff)
        await setup.answerScreen()
        #expect(mac.remembersWords == true && mac.listensToCalls == nil && setup.screenUse == .calls)

        #expect(setup.screenAnswer == "Allow microphone")
        await setup.answerScreen()
        mac.allow(.microphone)
        await setup.refresh()
        await setup.answerScreen()
        #expect(mac.listensToCalls == true && mac.screenOnPhone == nil && setup.screenUse == .phone)

        #expect(setup.screenAnswer == "Allow control")
        await setup.answerScreen()
        mac.allow(.control)
        await setup.refresh()
        await setup.answerScreen()
        #expect(mac.screenOnPhone == true && setup.step == .you)
        #expect(mac.asked == ["screen_recording", "microphone", "accessibility"])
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
        #expect(mac.asked.isEmpty && setup.step == .you)
        #expect(mac.remembersWords == true && mac.listensToCalls == true && mac.screenOnPhone == true)
    }

    @Test(
        "setup-screen-refused: the microphone or control refused leaves its use on with less, and is never asked twice",
        arguments: [(ScreenUse.calls, ScreenPart.microphone), (.phone, .control)])
    func refusedLeavesLess(_ use: ScreenUse, _ refused: ScreenPart) async throws {
        let mac = try ScreenMac()
        for part in ScreenPart.allCases where part != refused { mac.allow(part) }
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        while setup.screenUse != use { await setup.answerScreen() }
        await setup.answerScreen()
        #expect(setup.refusedPart == refused && setup.screenAnswer == "Continue")
        await setup.answerScreen()
        #expect(mac.asked == [refused.rawValue])
        #expect((use == .calls ? mac.listensToCalls : mac.screenOnPhone) == true)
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
        #expect(mac.asked.isEmpty && setup.step == .you)
        #expect(mac.remembersWords == (off != .find))
        #expect(mac.listensToCalls == (off != .calls))
        #expect(mac.screenOnPhone == (off != .phone))
    }

    @Test("setup-screen-reopen: macOS' Quit & Reopen comes back to the use it was asked for, his yes kept")
    func quitAndReopen() async throws {
        let mac = try ScreenMac()
        let first = await opened(mac)
        await first.leaveScreenOff()
        await first.answerScreen()
        #expect(first.screenUse == .calls)
        mac.allow(.screen)
        let again = await opened(mac, step: nil)
        #expect(again.step == .computerScreen && again.screenUse == .calls && again.screenAnswer == "Allow microphone")
        // Closed instead: the next visit starts at the first use.
        first.pause()
        again.pause()
        let later = await opened(mac)
        defer { mac.replay.supervisor.stop(); later.pause() }
        #expect(later.screenUse == .find && later.screenAnswer == "Turn it on")
    }

    @Test("setup-screen-back: Back shows the use before, then the step before")
    func back() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        await setup.leaveScreenOff()
        #expect(setup.screenUse == .calls && setup.canGoBack)
        setup.back()
        #expect(setup.step == .computerScreen && setup.screenUse == .find)
        setup.back()
        #expect(setup.step == .computer)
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
        #expect(setup.screenUse == .calls && setup.saveWhy == nil)
    }

    @Test("setup-screen-alone: from his settings it shows only what is on and broken, else what is off, and ends there")
    func alone() async throws {
        let broken = try ScreenMac(
            started: true, settings: ["host.screenOnPhone": true, "screen.remembersWords": true])
        broken.allow(.screen)
        let fix = await opened(broken)
        defer { broken.replay.supervisor.stop(); fix.pause() }
        #expect(fix.screenUse == .phone && fix.progressSteps.isEmpty && !fix.canGoBack)
        #expect(fix.screenAnswer == "Allow control")
        // Not now changes nothing there.
        await fix.leaveScreenOff()
        #expect(broken.screenOnPhone == true && broken.listensToCalls == nil && fix.closingState != nil)

        let off = try ScreenMac(started: true, settings: ["host.screenOnPhone": true])
        for part in ScreenPart.allCases { off.allow(part) }
        let add = await opened(off)
        defer { off.replay.supervisor.stop(); add.pause() }
        #expect(add.screenUse == .find && add.screenAnswer == "Turn it on")
        await add.answerScreen()
        #expect(add.screenUse == .calls && off.remembersWords == true)

        let whole = try ScreenMac(
            started: true,
            settings: ["host.screenOnPhone": true, "screen.remembersWords": true, "voice.listensToCalls": true])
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
        let setup = Setup(supervisor: mac.replay.supervisor, host: mac.host)
        await mac.replay.supervisor.refresh()
        await setup.readSettings(refreshVoice: false)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        // Before screenAccess has been read, an already-set-up Mac treats computerScreen as known.
        #expect(setup.screenAccess.isEmpty && !setup.live.contains(.computerScreen))
    }

    @Test(
        "setup-screen-post-restore-missing-permissions: a restored Mac with enabled screen features missing OS permissions keeps computerScreen in live"
    )
    func postRestoreMissingPermissions() async throws {
        let mac = try ScreenMac(started: true, settings: ["screen.remembersWords": true])
        let setup = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.live.contains(.computerScreen))
        #expect(setup.screenUses == [.find])

        mac.allow(.screen)
        await setup.readScreenAccess()
        #expect(!setup.live.contains(.computerScreen))
    }
}
