import Foundation
import os

/// What the console shows: this user's session, locked or open, or somebody else's (the login window included).
public enum ConsoleScreen: Sendable { case locked, open, otherUser }

/// The lock screen as the try sees it; `life-unlock` answers through Accessibility, tests through a fake.
public protocol LockScreen: AnyObject, Sendable {
    associatedtype Field: Sendable
    func screen() -> ConsoleScreen
    func isTrusted() -> Bool
    func canPost() -> Bool
    /// The lock window's one secure field, focused and taking words.
    func field() -> Field?
    func isSame(_ first: Field, _ second: Field) -> Bool
    /// How many UTF-16 units it holds (each reads back as one mask), or -1 when it can't be read.
    func count(_ field: Field) -> Int
    func write(_ text: String, to field: Field) -> Bool
    /// Return, to the lock screen's own process alone.
    func pressReturn(_ field: Field)
    func declareActivity()
    func pressShift()
    func holdDisplayAwake()
    /// macOS' own count of failed tries.
    func failedTries() -> Int?
    func hasDisabledField() -> Bool
    func secureFields() -> Int
    func pause(_ seconds: Double)
}

/// One try at the lock screen: check, show the field, then, given the password, clear, write, count, submit once. Every
/// way out that is still locked clears the field, and nothing can be written after that last clear. It never retries.
public final class UnlockRun<Lock: LockScreen>: Sendable {
    private struct State: Sendable {
        var isOver = false
        var isReported = false
        var field: Lock.Field?
        var stage = UnlockReport.Stage.checked
        var revealed: UnlockReport.Reveal?
        var secureFields: Int?
        var hasWritten = false
    }

    private let lock: Lock
    private let limit: Double
    private let isEnded: @Sendable () -> Bool
    private let beforeSubmit: @Sendable () -> Void
    private let finish: @Sendable (UnlockReport) -> Void

    /// Held for each step that touches the field, and for good by whoever leaves.
    private let touching = NSLock()
    /// Guards what the time limit reads from another thread.
    private let state = OSAllocatedUnfairLock(initialState: State())

    /// `finish` is called exactly once, with how the try ended; `beforeSubmit` is for the lock-screen proof alone.
    @preconcurrency
    public init(
        lock: Lock, limit: Double = 30, isEnded: @escaping @Sendable () -> Bool,
        beforeSubmit: @escaping @Sendable () -> Void = { /* nothing between the two */  },
        finish: @escaping @Sendable (UnlockReport) -> Void
    ) {
        self.lock = lock
        self.limit = limit
        self.isEnded = isEnded
        self.beforeSubmit = beforeSubmit
        self.finish = finish
    }

    /// Everything that can be known before the password is asked for. False: it ended, and said why.
    public func start() -> Bool {
        guard lock.isTrusted() else { return refuse(.noAccessibility) }
        // Without it the Return would be dropped with no word of it.
        guard lock.canPost() else { return refuse(.noPostAccess) }
        guard lock.screen() == .locked, reveal() != nil else { return refuseWithoutField() }
        return true
    }

    public func unlock(_ password: String) {
        let timer = startLimit()
        defer { timer.cancel() }
        guard !isEnded() else {
            end(.ended)
            return
        }
        // The lock screen turns its display off, emptying the field, seconds after locking.
        lock.holdDisplayAwake()
        // Shown again, not only looked for: the field is dropped while Face ID is up.
        guard lock.screen() == .locked, let field = reveal() else {
            _ = refuseWithoutField()
            return
        }
        state.withLock { $0.field = field }
        let before = lock.failedTries()
        guard step({ clear(field) }) else {
            end(.fillRefused)
            return
        }
        let want = password.utf16.count
        let isWritten = step {
            if state.withLock({ $0.isOver }) || isEnded() { return false }
            state.withLock { $0.hasWritten = true }
            return lock.write(password, to: field)
        }
        guard isWritten else {
            end(stopWhy ?? .fillRefused)
            return
        }
        state.withLock { $0.stage = .filled }
        guard lock.count(field) == want else {
            end(.notTyped)
            return
        }
        beforeSubmit()
        if let why = stopWhy {
            end(why)
            return
        }
        guard lock.screen() == .locked, let now = lock.field(), lock.isSame(now, field) else {
            end(.fieldChanged)
            return
        }
        // Never on a field that doesn't hold exactly what was written: an empty Return opens the "Reset Password" note.
        let isSent = step {
            guard !state.withLock({ $0.isOver }), lock.count(field) == want else { return false }
            state.withLock { $0.stage = .submitted }
            lock.pressReturn(field)
            return true
        }
        guard isSent else {
            end(stopWhy ?? .notTyped)
            return
        }
        answer(field, failedBefore: before)
    }

    /// Submitted: a signal ends nothing now, only the answer or the limit does.
    private func answer(_ field: Lock.Field, failedBefore: Int?) {
        var isWrong = false
        for _ in 0..<50 where lock.screen() != .open && !isWrong {
            lock.declareActivity()
            lock.pause(0.2)
            // A count that rose says macOS counted a failed try.
            if let failedBefore, let now = lock.failedTries() { isWrong = now > failedBefore }
        }
        _ = touching.lock(before: Date() + 2)
        defer { touching.unlock() }
        // Only his own open session is a success: another user, or a list that can't be read, is not.
        let isOpen = lock.screen() == .open
        let isCleared = isOpen || clear(field)
        // Both at once when both hold: the phone forgets the password and keeps the red card.
        report(
            isOpen ? .unlocked : !isCleared ? .notCleared : isWrong ? .wrong : .unknown,
            why: !isCleared && isWrong ? .wrong : nil, cleared: isCleared)
    }

    private var stopWhy: UnlockReport.Why? {
        state.withLock { $0.isOver } ? .timeLimit : isEnded() ? .ended : nil
    }

    /// A strict timer with no leeway: an ordinary delayed block fired two seconds late in the proof.
    private func startLimit() -> any DispatchSourceTimer {
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .global(qos: .userInitiated))
        timer.schedule(deadline: .now() + limit, leeway: .nanoseconds(0))
        timer.setEventHandler { [self] in
            // Set before the lock is asked for: a write not yet made is never made.
            state.withLock { $0.isOver = true }
            end(.timeLimit)
        }
        timer.resume()
        return timer
    }

    /// Nobody leaves while it is locked without clearing what was written. A clear macOS refused has its own word.
    private func end(_ why: UnlockReport.Why) {
        let isHeld = touching.lock(before: Date() + 2)
        defer { if isHeld { touching.unlock() } }
        let (field, hasWritten) = state.withLock { ($0.field, $0.hasWritten) }
        let isCleared = field.map(clear)
        if lock.screen() == .open {
            report(.refused, why: .notLocked, cleared: isCleared)
        } else if hasWritten && isCleared != true {
            report(.notCleared, why: why, cleared: false)
        } else {
            report(.refused, why: why, cleared: hasWritten ? isCleared : nil)
        }
    }

    /// Cleared only when the field is then read as empty. For about 2 s after a wrong try the field is disabled: it
    /// accepts the write and keeps the words, so it is written again until it reads empty.
    private func clear(_ field: Lock.Field) -> Bool {
        for _ in 0..<20 {
            if lock.write("", to: field), lock.count(field) == 0 { return true }
            lock.pause(0.2)
            if lock.screen() != .locked { break }
        }
        return false
    }

    private func step<Result>(_ body: () -> Result) -> Result {
        touching.lock()
        defer { touching.unlock() }
        return body()
    }

    /// The field, shown by activity alone or, if that isn't enough, by Shift alone. It must have been there half a
    /// second: macOS empties it once more just after showing it.
    private func reveal() -> Lock.Field? {
        for attempt in 0..<20 {
            guard lock.screen() == .locked else { return nil }
            lock.declareActivity()
            if let first = lock.field() {
                lock.pause(0.5)
                guard lock.screen() == .locked else { return nil }
                if let now = lock.field(), lock.isSame(first, now) {
                    let count = lock.secureFields()
                    state.withLock {
                        $0.revealed = attempt < 6 ? .activity : .shift
                        $0.secureFields = count
                        $0.stage = .shown
                    }
                    return now
                }
            }
            if attempt == 5 || attempt == 12 {
                guard lock.screen() == .locked else { return nil }
                lock.pressShift()
            }
            lock.pause(0.25)
        }
        return nil
    }

    private func refuse(_ why: UnlockReport.Why) -> Bool {
        report(.refused, why: why, cleared: nil)
        return false
    }

    private func refuseWithoutField() -> Bool {
        switch lock.screen() {
        case .otherUser: refuse(.otherUser)
        case .open: refuse(.notLocked)
        case .locked: refuse(lock.hasDisabledField() ? .fieldDisabled : .noField)
        }
    }

    private func report(_ outcome: UnlockReport.Outcome, why: UnlockReport.Why? = nil, cleared: Bool?) {
        let report: UnlockReport? = state.withLock {
            if $0.isReported { return nil }
            $0.isReported = true
            return UnlockReport(
                outcome: outcome, why: why, stage: $0.stage, revealed: $0.revealed, secureFields: $0.secureFields,
                cleared: cleared)
        }
        if let report { finish(report) }
    }
}
