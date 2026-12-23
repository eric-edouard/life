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
    ]
    for (state, steps) in cases {
        #expect(state.steps == steps)
        #expect((state.word == nil) == (state == .ready))
        // Never gone and never silent: Face ID now, or a tap to its sheet with why under it.
        for isLocked in [true, false] {
            let isNow = isLocked && (state == .ready || state == .approveOnComputer(code: mine, stillUnlocks: true))
            #expect(state.tap(isLocked: isLocked) == (isNow ? .unlock : .openSheet))
            #expect((state.note(isLocked: isLocked) ?? "").isEmpty == isNow)
        }
    }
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

/// A phone and a computer that agree on what `UnlockSetUp` did. `fails`: the step that stops.
@MainActor private final class Bench {
    enum Stop { case turnOn, make, send, keep, open, reread }

    struct Failure: Error { /* made up */  }

    var isOn = false
    var phone: [String] = []
    var trusted: String?
    var pending: String?
    var fails: Stop?
    /// What the phone last read; nil: it couldn't.
    var state = UnlockState.unknown
    private(set) var opened = 0
    private(set) var made = 0

    init(isOn: Bool = false, phone: [String] = [], trusted: String? = nil) throws {
        (self.isOn, self.phone, self.trusted) = (isOn, phone, trusted)
        try look()
    }

    func look() throws {
        let codes = [("trustedCode", trusted), ("pendingCode", pending)].compactMap { name, code in
            code.map { #","\#(name)":"\#($0)""# }
        }
        state = .of(
            try read(isOn, (trusted == nil ? nothing : whole) + codes.joined()), myCodes: phone, hasFaceID: true)
    }

    func run(again: Bool = false) async -> String? {
        await UnlockSetUp<String>(
            state: { self.state },
            turnOn: {
                if self.fails == .turnOn { return "Offline." }
                self.isOn = true
                if self.fails == .reread { self.state = .unknown } else { try? self.look() }
                return nil
            },
            makeKey: {
                if self.fails == .make { throw Failure() }
                self.made += 1
                return "000\(self.made)-00"
            },
            sendKey: {
                if self.fails == .send { throw Failure() }
                self.pending = $0
            },
            keepKey: {
                if self.fails == .keep { throw Failure() }
                self.phone.append($0)
            },
            reread: { try? self.look() },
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
    (.send, .sendKey), (.keep, .sendKey), (.open, .openOnComputer),
]) private func aStepThatFailsIsNamedAndTheSameTapGoesOn(stop: Bench.Stop, step: UnlockState.Step?) async throws {
    let bench = try Bench()
    bench.fails = stop
    let why = try #require(await bench.run())
    if let step { #expect(why == "\(step.failed) Offline.") }
    #expect(bench.opened == 0)
    // A key is kept only once the computer has it.
    #expect(bench.phone.isEmpty == (stop != .open))

    bench.fails = nil
    try bench.look()
    #expect(await bench.run() == nil)
    #expect(bench.opened == 1)
    guard case .approveOnComputer = bench.state else {
        Issue.record("\(bench.state)")
        return
    }
}

@MainActor @Test(arguments: [Bench.Stop.make, .send, .keep, .open, nil])
private func setUpAgainNeverLosesAKeyThatWorks(stop: Bench.Stop?) async throws {
    let bench = try Bench(isOn: true, phone: [old], trusted: old)
    bench.fails = stop
    #expect(await (bench.run(again: true) == nil) == (stop == nil))
    try bench.look()
    #expect(bench.phone.first == old)
    #expect(bench.state.tap(isLocked: true) == .unlock)
}
