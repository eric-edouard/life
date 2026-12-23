import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

/// A read of `step` at the computer, its switch, and whether the screen is locked (nil: a Windows computer).
private func read(_ step: FinishStep, _ status: String?, isOn: Bool? = true, isLocked: Bool? = false, asks: Bool? = nil)
    throws -> SettingsView
{
    let row = isOn.map {
        #"{"key":"\#(step.setting)","label":"A","section":"host","value":\#($0),"isChanged":true,"isUnavailable":false}"#
    }
    let steps = status.map {
        #"{"id":"\#(step.rawValue)","label":"A","section":"host","status":"\#($0)","canOpen":true}"#
    }
    let asking = asks.map { #","isAskingPassword":\#($0)"# } ?? ""
    let unlock =
        isLocked.map { #","hostUnlock":{"hasRule":false,"isInstalled":false,"isLocked":\#($0)\#(asking)}"# } ?? ""
    return try JSONDecoder.json().decode(
        SettingsView.self,
        from: Data(
            #"{"sections":[],"settings":[\#(row ?? "")],"macSteps":[\#(steps ?? "")]\#(unlock)}"#.utf8))
}

private func stage(
    _ step: FinishStep, _ view: SettingsView?, unlock: UnlockState = .off, isOutOfReach: Bool = false
) -> FinishStage { FinishStage(step, view: view, unlock: unlock, isOutOfReach: isOutOfReach) }

private let key = UnlockState.approveOnComputer(code: "4821-77")

@Test(arguments: [FinishStep.neverSleep, .backup, .screen])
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

@Test func aStepDoneBehindASwitchThatIsOffNeverSaysItIsOn() throws {
    #expect(stage(.screen, try read(.screen, "done", isOn: false)).state == .ask)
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

@Test func theNumberShowsOnlyWhileTheComputerAsksForItsPassword() throws {
    func at(_ asks: Bool?, isLocked: Bool = false, unlock: UnlockState = key, isOutOfReach: Bool = false) throws
        -> FinishStage
    {
        stage(
            .unlock, try read(.unlock, "waiting", isLocked: isLocked, asks: asks), unlock: unlock,
            isOutOfReach: isOutOfReach)
    }
    let check = try at(true)
    #expect(check.state == .check && check.numberToCompare == "4821-77" && check.state.isWaiting)
    #expect(check.title == "Same number on both?" && check.lines.map(\.mark) == [.done, .done, .now])
    // Not asking, or an older computer that can't say: the window is there and no number shows.
    for asks in [false, nil] {
        let open = try at(asks)
        #expect(open.state == .open && open.numberToCompare == nil)
    }
    #expect(try at(true, isLocked: true).state == .locked)
    #expect(try at(true, isOutOfReach: true).state == .noAnswer)
    // The prompt is over another iPhone's key: this one has no number to compare.
    #expect(try at(true, unlock: .otherKey).state == .open)
    #expect(stage(.backup, try read(.backup, "waiting", asks: true), unlock: key).state == .open)
}

@Test func unlockIsDoneOnlyOnceFaceIDOpensIt() throws {
    let done = try read(.unlock, "done")
    #expect(stage(.unlock, done, unlock: .otherKey).state != .done)
    #expect(stage(.unlock, done, unlock: .ready).state == .done)
    // The key went and its window didn't open: the phone's part is done, and it never says to look for a window.
    let sent = stage(.unlock, try read(.unlock, "needed"), unlock: key)
    #expect(sent.state == .ask && sent.lines.map(\.mark) == [.done, .now, .next])
    #expect(sent.button(isOpening: false) == "Open it on my computer")
}

@Test(arguments: FinishStep.allCases) func theThreeStepsAreTheSameWhateverTheComputerDoes(step: FinishStep) throws {
    let marks: [(state: FinishStage.State, marks: [FinishLine.Mark])] = [
        (.open, [.done, .now, .next]), (.locked, [.done, .next, .next]), (.noAnswer, [.done, .next, .next]),
        (.ask, [.done, .now, .next]), (.check, [.done, .done, .now]),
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
    #expect(before.dropFirst().map(\.words) == Array(words.dropFirst()))
}

/// He looked for where to type it (23 Dec 2026): it is a number to compare, and only while the prompt shows it too.
@Test(arguments: FinishStep.allCases) func nothingReadsAsACodeToType(step: FinishStep) {
    for state in FinishStage.State.allCases {
        for hasAsked in [true, false] {
            let stage = FinishStage(step, state: state, hasAsked: hasAsked, code: "4821-77")
            let lines = stage.lines.flatMap { [$0.words, $0.note ?? ""] }
            let shown = ([stage.title, stage.lead, stage.button(isOpening: false) ?? ""] + lines).joined(separator: " ")
            #expect(!shown.lowercased().contains("code") && !shown.contains(/[0-9]/))
            #expect((stage.numberToCompare != nil) == (state == .check))
        }
    }
}

@Test(arguments: [FinishStep.neverSleep, .backup, .screen])
func unlocksNumberNeverShowsUnderAnotherStep(step: FinishStep) throws {
    let other = stage(step, try read(step, "waiting", asks: true), unlock: key)
    #expect(other.state == .open && other.code == nil && other.numberToCompare == nil)
    #expect(!other.lines.contains { "\($0.words) \($0.note ?? "")".contains("4821-77") })
}

@Test func unlocksTitleSaysWhereItWaits() throws {
    for isLocked in [true, false] {
        let waiting = stage(.unlock, try read(.unlock, "waiting", isLocked: isLocked), unlock: key)
        #expect(waiting.title == (isLocked ? "Unlock your computer there" : "Finish at your computer"))
    }
}

@Test func aBackupThatStoppedLooksForItsOwnWindow() throws {
    let stopped = stage(.backup, try read(.backup, "broken"))
    #expect(stopped.isRepair && stopped.title == "Fix backup" && stopped.lines.count == 2)
    #expect(stopped.window != stage(.backup, try read(.backup, "needed", isOn: nil)).window)
}

@Test func theWindowIsTheOneThatComputerShows() {
    for isRepair in [false, true] {
        let windows = FinishStage(.backup, state: .open, isRepair: isRepair, system: .windows)
        let mac = FinishStage(.backup, state: .open, isRepair: isRepair, system: .mac)
        #expect(windows.window?.tab == "Set up Life" && windows.lead.contains("browser"))
        #expect(mac.window?.tab == nil && !mac.lead.contains("browser"))
        #expect(mac.window == FinishStage(.backup, state: .open, isRepair: isRepair).window)
    }
    // Windows opens none for these.
    for step in [FinishStep.unlock, .neverSleep, .screen] {
        #expect(FinishStage(step, state: .open, system: .windows).window == nil)
        #expect(FinishStage(step, state: .open, system: .mac).window != nil)
    }
}
