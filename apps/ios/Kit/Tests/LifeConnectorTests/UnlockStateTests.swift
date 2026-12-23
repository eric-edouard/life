import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private let mine = "4821-77"

/// A read with the switch at `isOn` (nil: Life couldn't read it) and what the Mac holds (nil: a Windows computer).
private func read(_ isOn: Bool?, _ held: String?) throws -> SettingsView {
    let row =
        #"{"key":"host.unlockFromPhone","label":"Unlock from iPhone","section":"host","value":\#(isOn ?? false),"isChanged":true,"isUnavailable":\#(isOn == nil)}"#
    let unlock = held.map { #","hostUnlock":{\#($0)}"# } ?? ""
    return try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(row)]\#(unlock)}"#.utf8))
}

private let nothing = #""hasRule":false,"isInstalled":false,"isLocked":true"#
private let half = #""hasRule":true,"isInstalled":false,"isLocked":true"#
private let whole = #""hasRule":true,"isInstalled":true,"isLocked":true"#

@Test func unlockStandsWhereTheComputerAndThisPhoneSay() throws {
    let cases: [(isOn: Bool?, held: String?, myCode: String?, state: UnlockState)] = [
        (false, nothing, nil, .off),
        (false, whole + #","trustedCode":"4821-77""#, mine, .off),
        // His own Mac on 23 Dec: the switch on, no key ever sent.
        (true, nothing, nil, .sendKey),
        (true, nothing, mine, .sendKey),
        (true, nothing + #","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, whole + #","trustedCode":"1111-11","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, half + #","pendingCode":"4821-77""#, mine, .approveOnComputer(code: mine)),
        (true, whole + #","trustedCode":"1111-11""#, mine, .otherKey),
        (true, whole + #","trustedCode":"1111-11""#, nil, .otherKey),
        (true, whole + #","trustedCode":"4821-77","pendingCode":"4821-77""#, mine, .ready),
        (true, half, nil, .broken(code: nil)),
        (true, half + #","trustedCode":"4821-77","pendingCode":"4821-77""#, mine, .broken(code: mine)),
        (true, nil, nil, .atComputerOnly),
        (nil, nothing, nil, .unknown),
    ]
    for (isOn, held, myCode, state) in cases {
        #expect(UnlockState.of(try read(isOn, held), myCodes: myCode.map { [$0] } ?? [], hasFaceID: true) == state)
    }
    #expect(UnlockState.of(nil, myCodes: [mine], hasFaceID: true) == .unknown)
    #expect(UnlockState.of(try read(false, nothing), myCodes: [], hasFaceID: false) == .noFaceID)
}

/// From the prompt to installed, read at each moment of the root script: the number, then ready, and never a step back.
@Test func installingEndsByItselfWithTheNumberGone() throws {
    let asks = #","isAskingPassword":true,"pendingCode":"4821-77""#
    let trusted = #","trustedCode":"4821-77""#
    func stage(_ held: String) throws -> FinishStage {
        let view = try read(true, held.replacingOccurrences(of: #""isLocked":true"#, with: #""isLocked":false"#))
        let state = UnlockState.of(view, myCodes: [mine], hasFaceID: true)
        return FinishStage(.unlock, view: view, unlock: state, isOutOfReach: false)
    }
    for held in [nothing + asks, nothing + asks + trusted, half + asks + trusted] {
        let now = try stage(held)
        #expect(now.state == .check && now.numberToCompare == mine)
    }
    for held in [whole + asks + trusted, whole + trusted + #","isAskingPassword":false,"pendingCode":"4821-77""#] {
        let now = try stage(held)
        #expect(now.state == .done && now.numberToCompare == nil && now.title == "Unlock is ready")
    }
}

@Test func everyStateOfUnlockHasItsStepsItsTapAndItsWords() {
    let cases: [(state: UnlockState, steps: [UnlockState.Step])] = [
        (.ready, []),
        (.off, [.turnOn]),
        (.sendKey, [.sendKey, .openOnComputer]),
        (.otherKey, [.sendKey, .openOnComputer]),
        (.broken(code: nil), [.sendKey, .openOnComputer]),
        (.broken(code: mine), [.openOnComputer]),
        (.approveOnComputer(code: mine), [.openOnComputer]),
        (.approveOnComputer(code: mine, stillUnlocks: true), [.openOnComputer]),
        (.noFaceID, []),
        (.atComputerOnly, []),
        (.unknown, []),
        (.paused(isOn: true, isOnComputer: true), []),
        (.paused(isOn: false, isOnComputer: false), []),
    ]
    for (state, steps) in cases {
        #expect(state.steps == steps)
        #expect((state.word == nil) == (state == .ready))
        #expect(state.word?.contains(/[0-9]|[Cc]ode/) != true)
        // Never gone and never silent: Face ID now, or a tap to its sheet with why under it.
        for isLocked in [true, false] {
            let isNow = isLocked && (state == .ready || state == .approveOnComputer(code: mine, stillUnlocks: true))
            #expect(state.tap(isLocked: isLocked) == (isNow ? .unlock : .openSheet))
            #expect((state.note(isLocked: isLocked) ?? "").isEmpty == isNow)
        }
    }
}

@Test func pausedUnlocksNothingAndOffersNoSetup() throws {
    let works = UnlockState.of(
        try read(true, whole + #","trustedCode":"4821-77""#), myCodes: [mine], hasFaceID: true)
    #expect(works == .ready)
    let paused = works.paused(isOn: true, isOnComputer: true)
    #expect(paused.tap(isLocked: true) == .openSheet)
    #expect(paused.note(isLocked: true) == "Paused")
    #expect(paused.steps.isEmpty && !paused.offersSetUpAgain)
    // A Windows computer was never unlocked from here, and what isn't read isn't known to be paused.
    #expect(UnlockState.atComputerOnly.paused(isOn: false, isOnComputer: false) == .atComputerOnly)
    #expect(UnlockState.unknown.paused(isOn: false, isOnComputer: false) == .unknown)
}

@Test func aSwitchOnWithNoKeySentIsSetUpInPlaceNeverUnderMore() throws {
    let view = try read(true, nothing)
    #expect(UnlockState.of(view, myCodes: [], hasFaceID: true).tap(isLocked: true) == .openSheet)
    #expect(
        SettingsMap.place(of: SettingsMap.unlockFromPhone, in: view)
            == SettingsMap.Place(path: [.area(.computer)], setting: SettingsMap.unlockFromPhone))
}

@Test func anEarlierKeyUnlocksUntilTheComputerTrustsTheNewOne() throws {
    let state = { (held: String) in UnlockState.of(try read(true, held), myCodes: [old, mine], hasFaceID: true) }
    let waiting = whole + #","trustedCode":"1111-11","pendingCode":"4821-77""#
    #expect(try state(waiting) == .approveOnComputer(code: mine, stillUnlocks: true))
    #expect(try state(waiting).tap(isLocked: true) == .unlock)
    #expect(try state(whole + #","trustedCode":"4821-77","pendingCode":"4821-77""#) == .ready)
}

@MainActor @Test(arguments: [true, false]) func anOldUnlockedReadIsReadOnceMoreBeforeTheSheet(answers: Bool) async {
    for (state, first, tap, reads) in [
        (UnlockState.ready, false, answers ? UnlockState.Tap.unlock : .openSheet, 1),
        (.ready, true, .unlock, 0), (.sendKey, false, .openSheet, 0),
    ] {
        var isLocked = first
        var read = 0
        let done = await UnlockState.freshTap {
            (state, isLocked)
        } reread: {
            read += 1
            if answers { isLocked = true }
        }
        #expect(done == tap)
        #expect(read == reads)
    }
}

private let old = "1111-11"

/// A phone and a computer, each holding what it was given, `UnlockSetUp` between them. `fails`: what goes wrong.
@MainActor private final class Bench {
    /// `lost`: the computer took the key and its answer never came.
    enum Stop { case turnOn, make, send, lost, open, reread }

    struct Failure: Error { /* made up */  }

    var isOn = false
    var phone: [String] = []
    var trusted: String?
    var pending: String?
    var fails: Stop?
    /// What the phone last read.
    var state = UnlockState.unknown
    private(set) var opened = 0
    private(set) var made = 0

    init(isOn: Bool = false, phone: [String] = [], trusted: String? = nil) throws {
        (self.isOn, self.phone, self.trusted) = (isOn, phone, trusted)
        try look()
    }

    func look() throws {
        phone = UnlockKeys.current(phone, trusted: trusted)
        let codes = [("trustedCode", trusted), ("pendingCode", pending)].compactMap { name, code in
            code.map { #","\#(name)":"\#($0)""# }
        }
        state = .of(
            try read(isOn, (trusted == nil ? nothing : whole) + codes.joined()), myCodes: phone, hasFaceID: true)
    }

    /// His password at the computer.
    func approve() throws {
        trusted = pending
        try look()
    }

    var signer: String? { UnlockKeys.signer(phone, trusted: trusted) }

    func run(again: Bool = false) async -> String? {
        await UnlockSetUp<String>(
            state: { self.state },
            reread: {
                if self.fails == .reread { return false }
                do { try self.look() } catch { return false }
                return true
            },
            turnOn: {
                if self.fails == .turnOn { return "Offline." }
                self.isOn = true
                return nil
            },
            makeKey: {
                if self.fails == .make { throw Failure() }
                self.made += 1
                let key = "000\(self.made)-00"
                self.phone =
                    UnlockKeys.kept(self.phone, trusted: self.trusted, pending: self.pending) + [key]
                return key
            },
            sendKey: {
                if self.fails == .send { throw Failure() }
                self.pending = $0
                if self.fails == .lost { throw Failure() }
            },
            openOnComputer: {
                if self.fails == .open { return "Offline." }
                self.opened += 1
                return nil
            },
            reason: { _ in "Offline." }
        ).run(again: again)
    }
}

@MainActor @Test func oneTapTurnsItOnSendsTheKeyAndOpensTheComputersStep() async throws {
    let bench = try Bench()
    #expect(await bench.run() == nil)
    #expect(bench.isOn && bench.opened == 1)
    #expect(bench.state == .approveOnComputer(code: "0001-00"))
}

@MainActor @Test func turningItOnLeavesAWorkingKeyAlone() async throws {
    let bench = try Bench(phone: [old], trusted: old)
    #expect(await bench.run() == nil)
    #expect(bench.state == .ready)
    #expect(bench.made == 0 && bench.opened == 0 && bench.phone == [old])
}

@MainActor
@Test(arguments: [
    (Bench.Stop.turnOn, UnlockState.Step.turnOn as UnlockState.Step?), (.reread, nil), (.make, .sendKey),
    (.send, .sendKey), (.open, .openOnComputer),
]) private func aStepThatFailsIsNamedAndTheSameTapGoesOn(stop: Bench.Stop, step: UnlockState.Step?) async throws {
    let bench = try Bench()
    bench.fails = stop
    let why = try #require(await bench.run())
    if let step { #expect(why == "\(step.failed) Offline.") }
    #expect(bench.opened == 0)

    bench.fails = nil
    try bench.look()
    #expect(await bench.run() == nil)
    #expect(bench.opened == 1)
    try bench.approve()
    #expect(bench.state == .ready && bench.signer != nil)
}

@MainActor @Test(arguments: [Bench.Stop.make, .send, .open, .reread, nil])
private func setUpAgainNeverLosesAKeyThatWorks(stop: Bench.Stop?) async throws {
    let bench = try Bench(isOn: true, phone: [old], trusted: old)
    bench.fails = stop
    let why = await bench.run(again: true)
    #expect((why == nil) == (stop == nil))
    try bench.look()
    #expect(bench.signer == old)
    #expect(bench.state.tap(isLocked: true) == .unlock)
}

@MainActor @Test func aKeyTheComputerTookThoughItsAnswerWasLostStillUnlocks() async throws {
    let bench = try Bench(isOn: true, phone: [old], trusted: old)
    bench.fails = .lost
    #expect(await bench.run(again: true) == nil)
    #expect(bench.opened == 1)
    try bench.approve()
    #expect(bench.state == .ready && bench.signer == "0001-00")
    #expect(bench.phone == ["0001-00"])
}

@MainActor @Test func theTrustedKeySurvivesEveryRound() async throws {
    let bench = try Bench(isOn: true, phone: [old], trusted: old)
    #expect(await bench.run(again: true) == nil)
    try bench.approve()
    #expect(bench.phone == ["0001-00"] && bench.signer == "0001-00")
    // Sent, declined there, then sent again: the one that works stays through both.
    for sent in ["0002-00", "0003-00"] {
        #expect(await bench.run(again: true) == nil)
        #expect(bench.state == .approveOnComputer(code: sent, stillUnlocks: true))
        #expect(bench.signer == "0001-00")
    }
    // One that never arrives leaves the one the computer could still agree to.
    bench.fails = .send
    #expect(await bench.run(again: true) != nil)
    try bench.approve()
    #expect(bench.state == .ready && bench.signer == "0003-00")
}

@Test func aKeyTheComputerDoesNotTrustNeverSigns() {
    #expect(UnlockKeys.signer([old, mine], trusted: "9999-99") == nil)
    #expect(UnlockKeys.signer([old, mine], trusted: nil) == nil)
    #expect(UnlockKeys.current([old, mine], trusted: "9999-99") == [old, mine])
}

@MainActor @Test func aKeyThePromptWasOpenedForStillUnlocksAfterSetUpAgainTwice() async throws {
    let bench = try Bench(isOn: true, phone: [old], trusted: old)
    #expect(await bench.run(again: true) == nil)
    #expect(await bench.run(again: true) == nil)
    // The prompt opened for the first of the two is the one he answers.
    bench.trusted = "0001-00"
    try bench.look()
    #expect(bench.signer == "0001-00")
    #expect(bench.state == .approveOnComputer(code: "0002-00", stillUnlocks: true))
    #expect(bench.phone == ["0001-00", "0002-00"])
}

@Test func theKeysKeptBesideTheTrustedOneAreFew() {
    let codes = ["old", "trusted", "a", "b", "c", "d", "e"]
    #expect(UnlockKeys.kept(codes, trusted: "trusted", pending: "a") == ["trusted", "a", "b", "c", "d", "e"])
    #expect(UnlockKeys.kept(codes, trusted: "trusted", pending: "e") == ["trusted", "b", "c", "d", "e"])
    #expect(UnlockKeys.kept(codes, trusted: nil, pending: nil) == ["b", "c", "d", "e"])
    #expect(UnlockKeys.kept(codes, trusted: "another", pending: nil) == ["b", "c", "d", "e"])
}

@Test func theStoredKeysReadBackAnOldSingleOneAndSkipABadLine() {
    let (one, two) = (Data([1, 2, 3]), Data([4, 5]))
    #expect(UnlockKeys.keys(in: UnlockKeys.stored([one, two])) == [one, two])
    #expect(UnlockKeys.keys(in: one.base64EncodedString()) == [one])
    #expect(
        UnlockKeys.keys(in: "\(one.base64EncodedString())\nnot a key!\n\(two.base64EncodedString())") == [one, two])
    #expect(UnlockKeys.keys(in: "").isEmpty)
}

@Test func faceIDGoesStraightAheadOnlyOnAFreshRead() {
    let now = Date(timeIntervalSince1970: 1000)
    #expect(UnlockKeys.isFresh(readAt: now.addingTimeInterval(-5), now: now))
    #expect(!UnlockKeys.isFresh(readAt: now.addingTimeInterval(-60), now: now))
    #expect(!UnlockKeys.isFresh(readAt: now.addingTimeInterval(60), now: now))
    #expect(!UnlockKeys.isFresh(readAt: nil, now: now))
}

@Test func theKeyFillsAsSetupReallyAdvances() {
    let states: [UnlockState] = [.off, .sendKey, .approveOnComputer(code: mine), .ready]
    #expect(states.map { $0.progress(isLocked: true) } == [0, 0.3, 0.55, 1])
    // Full means Face ID opens it now, whatever the state.
    for state in states + [.otherKey, .broken(code: nil), .noFaceID, .atComputerOnly, .unknown] {
        for isLocked in [true, false] {
            #expect((state.progress(isLocked: isLocked) == 1) == (state.tap(isLocked: isLocked) == .unlock))
        }
    }
}

@Test func aStoppedSetupMarksTheStepThatStopped() {
    #expect(UnlockState.off.setupLines(failure: nil).map(\.mark) == [.now, .next, .next])
    #expect(UnlockState.sendKey.setupLines(failure: "Offline.").map(\.mark) == [.failed, .next, .next])
    #expect(UnlockState.broken(code: mine).setupLines(failure: "Offline.").map(\.mark) == [.done, .failed, .next])
    #expect(UnlockState.ready.setupLines(failure: nil).isEmpty)
}
