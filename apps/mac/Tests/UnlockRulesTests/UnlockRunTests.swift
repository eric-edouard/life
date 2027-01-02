import Foundation
import Testing
import os

@testable import UnlockRules

private let made = "made-up Épreuve"

/// A lock screen as a try finds it, with the ways it can go wrong.
@dynamicMemberLookup
private final class FakeLock: LockScreen, Sendable {
    struct Held: Sendable {
        var state = ConsoleScreen.locked
        var trusted = true
        var posting = true
        var shown = true
        var disabled = false
        var refusesWrites = false
        var refusesClears = false
        var typesShort = false
        /// The field is another one once the password is in it.
        var changes = false
        var opens = true
        var countsFailure = false
        /// How long the count of a filled field hangs, as a stalled Accessibility call would.
        var stall: Double = 0
        var content = ""
        var writes: [String] = []
        var returns = 0
        var failures = 0
        var fieldID = 1
        var activities = 0
        var shifts = 0
        /// Simulates macOS auto-unlocking (e.g. Apple Watch) as soon as activity wakes the display.
        var opensOnActivity = false
    }

    private let held = OSAllocatedUnfairLock(initialState: Held())

    subscript<Value: Sendable>(dynamicMember path: any WritableKeyPath<Held, Value> & Sendable) -> Value {
        get { held.withLock { $0[keyPath: path] } }
        set { held.withLock { $0[keyPath: path] = newValue } }
    }

    func screen() -> ConsoleScreen { self.state }
    func isTrusted() -> Bool { self.trusted }
    func canPost() -> Bool { self.posting }
    func field() -> Int? { held.withLock { $0.shown && !$0.disabled ? $0.fieldID : nil } }
    func isSame(_ first: Int, _ second: Int) -> Bool { first == second }
    func count(_ field: Int) -> Int {
        let stall = held.withLock { $0.content.isEmpty ? 0 : $0.stall }
        if stall > 0 {
            Thread.sleep(forTimeInterval: stall)
            self.stall = 0
        }
        return self.content.utf16.count
    }
    func write(_ text: String, to field: Int) -> Bool {
        held.withLock {
            $0.writes.append(text)
            if $0.refusesWrites || ($0.refusesClears && text.isEmpty && !$0.content.isEmpty) { return false }
            $0.content = $0.typesShort ? String(text.dropLast()) : text
            if $0.changes, !text.isEmpty { $0.fieldID += 1 }
            return true
        }
    }
    func pressReturn(_ field: Int) {
        held.withLock {
            $0.returns += 1
            if $0.opens { $0.state = .open } else if $0.countsFailure { $0.failures += 1 }
        }
    }
    func declareActivity() {
        held.withLock {
            $0.activities += 1
            if $0.opensOnActivity { $0.state = .open }
        }
    }
    func pressShift() { held.withLock { $0.shifts += 1 } }
    func holdDisplayAwake() { /* nothing to do in a fake */  }
    func failedTries() -> Int? { self.failures }
    func hasDisabledField() -> Bool { self.disabled }
    func secureFields() -> Int { 1 }
    func pause(_ seconds: Double) { /* a fake never waits */  }
}

private final class Said: Sendable {
    private let all = OSAllocatedUnfairLock(initialState: [(report: UnlockReport, at: Date)]())
    func add(_ report: UnlockReport) { all.withLock { $0.append((report, Date())) } }
    var reports: [UnlockReport] { all.withLock { $0.map(\.report) } }
    var at: Date? { all.withLock { $0.first?.at } }
}

/// Set by the test on the thread that runs the try.
private final class Flag: Sendable {
    private let held = OSAllocatedUnfairLock(initialState: false)
    var isSet: Bool {
        get { held.withLock { $0 } }
        set { held.withLock { $0 = newValue } }
    }
}

private func tryOn(
    _ lock: FakeLock, limit: Double = 30, ended: Flag = Flag(),
    beforeSubmit: @escaping @Sendable () -> Void = { /* nothing between the two */  }
) -> (run: UnlockRun<FakeLock>, said: Said) {
    let said = Said()
    let run = UnlockRun(
        lock: lock, limit: limit, isEnded: { ended.isSet }, beforeSubmit: beforeSubmit, finish: said.add)
    return (run, said)
}

private func unlocked(_ lock: FakeLock) throws -> UnlockReport {
    let (run, said) = tryOn(lock)
    #expect(run.start())
    run.unlock(made)
    #expect(said.reports.count == 1)
    return try #require(said.reports.first)
}

@Test func whatCanBeKnownBeforeThePasswordEndsItThere() throws {
    let cases: [(FakeLock) -> UnlockReport.Why] = [
        {
            $0.trusted = false; return .noAccessibility
        },
        {
            $0.posting = false; return .noPostAccess
        },
        {
            $0.state = .open; return .notLocked
        },
        {
            $0.state = .otherUser; return .otherUser
        },
        {
            $0.disabled = true; return .fieldDisabled
        },
        {
            $0.shown = false; return .noField
        },
    ]
    for arrange in cases {
        let lock = FakeLock()
        let why = arrange(lock)
        let (run, said) = tryOn(lock)
        #expect(!run.start())
        #expect(said.reports.map(\.why) == [why])
        #expect(said.reports.map(\.outcome) == [.refused])
        #expect(lock.writes.isEmpty && lock.returns == 0)
    }
}

@Test func theRightPasswordIsSubmittedOnce() throws {
    let lock = FakeLock()
    let report = try unlocked(lock)
    #expect(report.outcome == .unlocked && report.stage == .submitted && report.cleared == true)
    #expect(report.revealed == .activity && report.secureFields == 1)
    #expect(lock.returns == 1 && lock.writes == ["", made])
}

@Test func aCountedFailureIsWrongAndAnUncountedOneUnknownBothLeftEmpty() throws {
    for isCounted in [true, false] {
        let lock = FakeLock()
        lock.opens = false
        lock.countsFailure = isCounted
        let report = try unlocked(lock)
        #expect(report.outcome == (isCounted ? .wrong : .unknown))
        #expect(lock.content.isEmpty && lock.returns == 1)
    }
}

@Test func nothingIsSubmittedUnlessTheFieldHoldsExactlyThePassword() throws {
    let cases: [(FakeLock) -> UnlockReport.Why] = [
        {
            $0.refusesWrites = true; return .fillRefused
        },
        {
            $0.typesShort = true; return .notTyped
        },
        {
            $0.changes = true; return .fieldChanged
        },
    ]
    for arrange in cases {
        let lock = FakeLock()
        let why = arrange(lock)
        let report = try unlocked(lock)
        #expect(report.outcome == .refused && report.why == why)
        #expect(lock.returns == 0)
        #expect(lock.content.isEmpty)
    }
}

@Test func aSignalBetweenFillAndSubmitClearsAndSubmitsNothing() throws {
    let lock = FakeLock()
    let ended = Flag()
    let (run, said) = tryOn(lock, ended: ended, beforeSubmit: { ended.isSet = true })
    #expect(run.start())
    run.unlock(made)
    #expect(said.reports.map(\.why) == [.ended])
    #expect(lock.returns == 0 && lock.content.isEmpty)
}

@Test func unlockedByHandMeanwhileIsNotLocked() throws {
    let lock = FakeLock()
    let (run, said) = tryOn(lock, beforeSubmit: { lock.state = .open })
    #expect(run.start())
    run.unlock(made)
    #expect(said.reports.map(\.why) == [.notLocked])
    #expect(lock.returns == 0)
}

@Test func unlockedDuringRevealStopsAtOnceWithoutPressingShift() throws {
    let lock = FakeLock()
    lock.shown = false
    lock.opensOnActivity = true
    let (run, said) = tryOn(lock)
    #expect(!run.start())
    #expect(said.reports.map(\.outcome) == [.refused])
    #expect(said.reports.map(\.why) == [.notLocked])
    #expect(lock.activities == 1)
    #expect(lock.shifts == 0)
    #expect(lock.writes.isEmpty && lock.returns == 0)
}

@Test func aClearMacOSRefusesSaysThePasswordMayStillBeThere() throws {
    for isCounted in [false, true] {
        let lock = FakeLock()
        lock.opens = false
        lock.countsFailure = isCounted
        lock.refusesClears = true
        let report = try unlocked(lock)
        #expect(report.outcome == .notCleared && report.cleared == false)
        // A failed try macOS counted is said too, so the phone forgets the password.
        #expect(report.why == (isCounted ? .wrong : nil))
    }
}

/// The limit as shipped, 30 seconds, against a call that hangs and a field that refuses every clear.
@Test(.timeLimit(.minutes(2))) func aStalledTryEndsAtItsLimitAndWritesNothingAfter() throws {
    let lock = FakeLock()
    lock.stall = 33
    lock.refusesClears = true
    let (run, said) = tryOn(lock)
    #expect(run.start())
    let began = Date()
    run.unlock(made)
    let took = try #require(said.at).timeIntervalSince(began)
    #expect(took >= 30 && took < 35)
    #expect(said.reports.map(\.outcome) == [.notCleared])
    #expect(said.reports.map(\.why) == [.timeLimit])
    #expect(lock.returns == 0)
    #expect(lock.writes.last?.isEmpty == true)
}
