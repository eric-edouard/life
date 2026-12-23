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

    @Test("setup-screen-walk: one answer asks only what is missing, in order, then turns on what it promises")
    func walksThroughWhatIsMissing() async throws {
        let mac = try ScreenMac()
        mac.allow(.microphone)
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        #expect(setup.step == .computerScreen && setup.screenAnswer == "Turn it on" && setup.canLeaveScreenOff)
        await setup.answerScreen()
        #expect(mac.screenOnPhone == true && mac.asked == ["screen_recording"])
        mac.allow(.screen)
        await setup.refresh()
        // The microphone was his already: never asked.
        #expect(setup.isAllowed(.screen) && setup.screenAnswer == "Next: Control")
        await setup.answerScreen()
        #expect(mac.asked == ["screen_recording", "accessibility"] && setup.screenAnswer == "Continue")
        mac.allow(.control)
        await setup.refresh()
        #expect(mac.listensToCalls == nil && !setup.canLeaveScreenOff)
        await setup.answerScreen()
        #expect(mac.listensToCalls == true && mac.remembersWords == true && setup.step == .you)
    }

    @Test(
        "setup-screen-refused: a permission he refuses leaves only its own part off, and is never asked twice",
        arguments: ScreenPart.allCases)
    func refusedLeavesItsPartOff(_ refused: ScreenPart) async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        for part in ScreenPart.allCases {
            await setup.answerScreen()
            if part != refused { mac.allow(part) }
            await setup.refresh()
        }
        #expect(mac.asked == ScreenPart.allCases.map(\.rawValue) && setup.screenAnswer == "Continue")
        await setup.answerScreen()
        #expect(setup.step == .you && mac.screenOnPhone == true && mac.asked.count == 3)
        // Calls and the screen's words come through the screen's permission alone: only that one refused leaves them off.
        #expect((mac.listensToCalls == true) == (refused != .screen))
        #expect((mac.remembersWords == true) == (refused != .screen))
    }

    @Test("setup-screen-not-now: Not now leaves all of it off, moves on, and asks macOS nothing")
    func notNow() async throws {
        let mac = try ScreenMac()
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        await setup.leaveScreenOff()
        #expect(setup.step == .you && mac.screenOnPhone == false && mac.listensToCalls != true && mac.asked.isEmpty)
        #expect(mac.remembersWords != true)
    }

    @Test("setup-screen-reopen: macOS' Quit & Reopen comes back to the page, at the next missing part")
    func quitAndReopen() async throws {
        let mac = try ScreenMac()
        let first = await opened(mac)
        await first.answerScreen()
        mac.allow(.screen)
        let again = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); first.pause(); again.pause() }
        #expect(again.step == .computerScreen && again.isScreenChosen && again.screenAnswer == "Next: Microphone")
    }

    @Test(
        "setup-screen-done-leaves: a page already on when it opens leaves his calls and screen words as he had them",
        arguments: [true, false], [true, false])
    func doneLeavesThemAsTheyAre(_ isOn: Bool, _ isScreenAllowed: Bool) async throws {
        let mac = try ScreenMac(
            started: true,
            settings: ["host.screenOnPhone": true, "voice.listensToCalls": isOn, "screen.remembersWords": isOn])
        for part in ScreenPart.allCases where part != .screen || isScreenAllowed { mac.allow(part) }
        let setup = await opened(mac)
        defer { mac.replay.supervisor.stop(); setup.pause() }
        if !isScreenAllowed { await setup.answerScreen() }
        #expect(setup.screenAnswer == "Done")
        await setup.answerScreen()
        #expect(mac.listensToCalls == isOn && mac.remembersWords == isOn)
        #expect(!mac.replay.ran.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("setup-screen-on-from-off: Turn it on, through Quit & Reopen, still turns both on at Done")
    func turnedOnFromOff() async throws {
        let mac = try ScreenMac(
            started: true,
            settings: ["host.screenOnPhone": false, "voice.listensToCalls": false, "screen.remembersWords": false])
        mac.allow(.microphone)
        mac.allow(.control)
        let first = await opened(mac)
        await first.answerScreen()
        mac.allow(.screen)
        let again = await opened(mac, step: nil)
        defer { mac.replay.supervisor.stop(); first.pause(); again.pause() }
        #expect(again.screenAnswer == "Done" && mac.listensToCalls == false)
        await again.answerScreen()
        #expect(mac.listensToCalls == true && mac.remembersWords == true)
    }

    @Test("setup-screen-set-up-before: a Mac set up before the page is never sent to it, and finds it in its settings")
    func setUpBefore() async throws {
        let mac = try ScreenMac(started: true)
        let resumed = await opened(mac, step: nil)
        #expect(!resumed.live.contains(.computerScreen))
        resumed.pause()
        let setup = mac.replay.setup(pageID: "computer_screen")
        defer { mac.replay.supervisor.stop(); setup.pause() }
        await setup.refresh()
        await setup.enterScreen()
        #expect(setup.step == .computerScreen && setup.progressSteps.isEmpty && !setup.canGoBack)
        // Not now changes nothing there.
        await setup.leaveScreenOff()
        #expect(mac.screenOnPhone == nil && mac.listensToCalls == nil)
    }

    @Test("setup-screen-revoked: a permission taken back later is missing again, and the page offers it")
    func revokedLater() async throws {
        let mac = try ScreenMac(started: true)
        for part in ScreenPart.allCases { mac.allow(part) }
        let setup = mac.replay.setup(pageID: "computer_screen")
        defer { mac.replay.supervisor.stop(); setup.pause() }
        await setup.refresh()
        await setup.enterScreen()
        await setup.answerScreen()
        #expect(setup.screenAnswer == "Done" && mac.asked.isEmpty)
        mac.allow(.control, false)
        await setup.readScreenAccess()
        #expect(!setup.isAllowed(.control) && setup.screenAnswer == "Next: Control")
    }
}
