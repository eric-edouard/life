@testable import LifeSettingsMeta
import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

/// A read of `step` at the computer, its switch, and whether the screen is locked (nil: a Windows computer).
private func read(_ step: FinishStep, _ status: String?, isOn: Bool? = true, isLocked: Bool? = false) throws
    -> SettingsView
{
    let row = isOn.map {
        #"{"key":"\#(step.setting)","label":"A","section":"host","value":\#($0),"isChanged":true,"isUnavailable":false}"#
    }
    let steps = status.map {
        #"{"id":"\#(step.rawValue)","label":"A","section":"host","status":"\#($0)","canOpen":true}"#
    }
    let unlock =
        isLocked.map { #","hostUnlock":{"isLocked":\#($0)}"# } ?? ""
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(
            #"{"sections":[],"settings":[\#(row ?? "")],"macSteps":[\#(steps ?? "")]\#(unlock)}"#.utf8))
}

private func stage(
    _ step: FinishStep, _ view: SettingsView?, isOutOfReach: Bool = false
) -> FinishStage { FinishStage(step, view: view, isOutOfReach: isOutOfReach) }

@Test(arguments: FinishStep.allCases)
func aStepStandsWhereTheComputerSays(step: FinishStep) throws {
    #expect(stage(step, try read(step, "needed")).state == .ask)
    #expect(stage(step, try read(step, "waiting")).state == .open)
    #expect(stage(step, try read(step, "waiting", isLocked: true)).state == .locked)
    #expect(stage(step, try read(step, "waiting", isLocked: nil)).state == .open)
    #expect(stage(step, try read(step, "waiting"), isOutOfReach: true).state == .noAnswer)
    #expect(stage(step, try read(step, "done")).state == .done)
    // Finished before the phone lost it.
    #expect(stage(step, try read(step, "done"), isOutOfReach: true).state == .done)
    #expect(stage(step, try read(step, nil)).state == .unknown)
    #expect(stage(step, nil).state == .unknown)
}

@Test func optionalLidChoiceCanOpenAfterStandardPowerIsSet() throws {
    func power(_ mode: String, pluggedOnly: Bool, battery: Bool) throws -> FinishStage {
        let view = try SettingsView.parsed(
            #"""
            {"sections":[],"settings":[{"key":"host.neverSleep","label":"A","section":"host","value":true,"isChanged":true}],
            "macSteps":[{"id":"power","label":"A","section":"host","status":"done","canOpen":true}],
            "hostPower":{"state":"\#(mode)","isHeld":false,"isPluggedInOnly":\#(pluggedOnly),"hasBattery":\#(battery)}}
            """#)
        return stage(.neverSleep, view)
    }
    for mode in ["pluggedIn", "unplugged", "heat"] {
        let standard = try power(mode, pluggedOnly: true, battery: true)
        #expect(standard.state == .ask && !standard.lead.contains("password"))
        #expect(try power(mode, pluggedOnly: true, battery: false).state == .done)
    }
    #expect(try power("on", pluggedOnly: false, battery: true).state == .done)
}

@Test func aStepDoneBehindASwitchThatIsOffNeverSaysItIsOn() throws {
    #expect(stage(.backup, try read(.backup, "done", isOn: false)).state == .ask)
    // Allowed for his calls alone: nothing is left to do there, and nothing says his screen is on the phone.
    let calls = stage(.screen, try read(.screen, "done", isOn: false))
    #expect(calls.state == .leftOff && !calls.lead.contains("phone"))
    #expect(stage(.screen, try read(.screen, "needed", isOn: false)).state == .ask)
}

@Test(arguments: ["needed", "waiting", "done"]) func neverSleepLeftOffIsSettled(status: String) throws {
    for isOutOfReach in [false, true] {
        let off = stage(.neverSleep, try read(.neverSleep, status, isOn: false), isOutOfReach: isOutOfReach)
        #expect(off.state == .leftOff && !off.state.isWaiting && off.lines.isEmpty)
        #expect(off.title == "It can sleep as usual" && off.button(isOpening: false) == "Done")
    }
    // A switch Life couldn't read is no choice.
    #expect(stage(.neverSleep, try read(.neverSleep, "waiting", isOn: nil)).state == .open)
}

@Test(arguments: FinishStep.allCases) func theThreeStepsAreTheSameWhateverTheComputerDoes(step: FinishStep) throws {
    let marks: [(state: FinishStage.State, marks: [FinishLine.Mark])] = [
        (.open, [.done, .now, .next]), (.locked, [.done, .next, .next]), (.noAnswer, [.done, .next, .next]),
        (.ask, [.done, .now, .next]),
    ]
    let words = FinishStage(step, state: .open, hasAsked: true).lines.map(\.words)
    #expect(words.count == 3)
    for (state, expected) in marks {
        let stage = FinishStage(step, state: state, hasAsked: true)
        #expect(stage.lines.map(\.words) == words)
        #expect(stage.lines.map(\.mark) == expected)
        #expect(stage.button(isOpening: false) != nil && !stage.title.isEmpty && !stage.lead.isEmpty)
    }
    let before = FinishStage(step, state: .ask).lines
    #expect(before.map(\.mark) == [.now, .next, .next])
    // The computer takes a few seconds to say its window opened: asked, the step is there, not a second bright tap.
    let asked = FinishStage(step, state: .ask, hasAsked: true)
    #expect(asked.isTheirs && asked.button(isOpening: false) == "Open the window again")
    #expect(!FinishStage(step, state: .ask).isTheirs)
    #expect(before.dropFirst().map(\.words) == Array(words.dropFirst()))
}

@Test func aBackupThatStoppedLooksForItsOwnWindow() throws {
    let stopped = stage(.backup, try read(.backup, "broken"))
    #expect(stopped.isRepair && stopped.title == "Fix backup" && stopped.lines.count == 2)
    #expect(stopped.window != stage(.backup, try read(.backup, "needed", isOn: nil)).window)
    let again = FinishStage(.backup, view: try read(.backup, "broken"), isOutOfReach: false, didNotHold: true)
    #expect(again.lead == "The last fix didn’t hold. " + stopped.lead)
    // Its window open, what to do there comes first.
    let open = FinishStage(.backup, view: try read(.backup, "waiting"), isOutOfReach: false, didNotHold: true)
    #expect(open.state == .open && !open.lead.contains("hold"))
}

@Test func theWindowIsTheOneThatComputerShows() {
    for isRepair in [false, true] {
        let windows = FinishStage(.backup, state: .open, isRepair: isRepair, system: .windows)
        let mac = FinishStage(.backup, state: .open, isRepair: isRepair, system: .mac)
        #expect(windows.window?.tab == "Set up Life" && windows.lead.contains("browser"))
        #expect(mac.window?.tab == nil && !mac.lead.contains("browser"))
        #expect(mac.window == FinishStage(.backup, state: .open, isRepair: isRepair).window)
    }
    // Windows opens none for these: it asks for nothing to stay awake or to show its screen on the phone.
    for step in [FinishStep.neverSleep, .screen] {
        #expect(FinishStage(step, state: .open, system: .windows, use: .phone).window == nil)
        #expect(FinishStage(step, state: .open, system: .mac, use: .phone).window != nil)
    }
    // Remembering the screen waits there for its text reading, never for a permission.
    let reading = FinishStage(.screen, state: .open, hasAsked: true, system: .windows, use: .find)
    #expect(reading.window?.title == "Find anything you saw" && reading.window?.button == "Add your language")
    #expect(reading.window?.tab == "Set up Life" && reading.lead.contains("browser"))
    #expect(reading.lines.last?.words == "Confirm in Windows if asked")
    let allowing = FinishStage(.screen, state: .open, hasAsked: true, system: .mac, use: .find)
    #expect(allowing.window?.button == "Turn it on" && allowing.window?.tab == nil)
    #expect(allowing.lines.last?.words == "Allow Life when your computer asks")
}
