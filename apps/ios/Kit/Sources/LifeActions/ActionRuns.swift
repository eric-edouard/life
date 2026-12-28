import LifeWire
import Foundation
import Observation

/// His actions on Life as they run on the phone, within one pairing: each begun under its key (`book`), its events applied
/// in the order they came, an answer ended on the Mac's silence; and which answer runs on each card. `LifeActions` makes
/// the calls; this holds what the screens show of them.
@MainActor @Observable
public final class ActionRuns<Key: Hashable & Sendable> {
    /// Ends of an action: its key, its tap's key, how it ended, when it began and ended, and its limit.
    public typealias Trace = @MainActor (Key, String?, ActionState<ActionProof>, Date, Date, Date?) -> Void

    /// Outcome of one attempt in `ActionRuns`, kept per attempt so a late completion after Mac-silence never reads a
    /// newer retry's state from the shared book.
    public struct Run: Sendable, Equatable {
        /// This attempt's own state when it ended (`.idle` when its pairing changed before completion).
        public let outcome: ActionState<ActionProof>
        /// True when the Mac went silent and this attempt ended as `.failed(.noAnswer)` before its body returned.
        public let isSilenced: Bool

        /// Creates one attempt's outcome.
        public init(outcome: ActionState<ActionProof>, isSilenced: Bool) {
            self.outcome = outcome
            self.isSilenced = isSilenced
        }
    }

    /// Every action by what it acts on: its steps as they stream, then its proof or why not.
    public private(set) var book = ActionBook<Key>()
    /// Per-attempt ownership token for each running key so a silenced or finished attempt never mutates a newer retry.
    @ObservationIgnored private var owners: [Key: UUID] = [:]
    /// The exact `AnswerRequest` currently in flight per card ref, keyed by per-attempt `token` so a different
    /// concurrent tap (e.g., Send while Later is running) never inherits the other request's `.running` state and a
    /// late completion after a silence timeout never clears a newer attempt's entry.
    @ObservationIgnored private var answers: [String: (token: UUID, request: AnswerRequest)] = [:]
    private let now: @Sendable () -> Date
    private let trace: Trace
    /// One beat of the silence watch: a second; a test's is shorter.
    private let beat: @Sendable () async throws -> Void

    public init(
        now: @escaping @Sendable () -> Date = { Date() }, trace: @escaping Trace = { _, _, _, _, _, _ in },
        beat: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(1)) }
    ) {
        (self.now, self.trace, self.beat) = (now, trace, beat)
    }

    public subscript(key: Key) -> ActionState<ActionProof>? { book[key] }

    /// The pairing its actions are of (`PairingGeneration.current`).
    public var pairing: Int { book.pairing }

    /// The answer running on card `ref`, if one runs.
    public func runningAnswer(on ref: String) -> AnswerRequest? { answers[ref]?.request }

    /// When the running action under `key` last heard from Life; nil once ended.
    public func heardAt(_ key: Key) -> Date? { book.heardAt(key) }

    /// True once a running action has had no news from Life for `MacSilence.stillWorkingAfter` (5 s).
    public func isStillWorking(_ key: Key, at date: Date? = nil) -> Bool {
        book.isStillWorking(key, at: date ?? now())
    }

    /// Forgets a result once the screen has shown it; one still running stays.
    public func forget(_ key: Key) { book.forget(key) }

    /// Another Life is paired, as pairing `pairing`: nothing of the last one's stays.
    public func startOver(pairing: Int) {
        book.startOver(pairing: pairing)
        owners.removeAll()
        answers.removeAll()
    }

    /// Runs one action under `key`: its events are applied in the order they came, and a second tap while it runs is
    /// ignored. `succeeded` runs in the step that applies its success, so no frame shows it neither running nor done.
    /// An answer (`tap`) the Mac has said nothing about for `MacSilence.noAnswerAfter` ends not done, and its late events
    /// apply nothing (the same tap may run again meanwhile): returns this attempt's own `outcome` and `isSilenced`.
    @discardableResult public func perform(
        _ key: Key, tap: String? = nil, succeeded: @escaping () -> Void = {},
        _ body: @escaping @Sendable (@escaping LifeActions.Emit) async -> Void
    ) async -> Run {
        let (began, pairing) = (now(), book.pairing)
        guard owners[key] == nil, book.begin(key, at: began) else {
            return Run(outcome: book[key] ?? .idle, isSilenced: false)
        }
        let token = UUID()
        owners[key] = token
        defer { releaseOwner(key, token: token) }
        let (events, emit) = AsyncStream.makeStream(of: ActionState<ActionProof>.Event.self)
        var (limit, isSilenced, didTrace) = (Date?.none, false, false)
        var outcome: ActionState<ActionProof> = book[key] ?? .idle
        let consumer = Task {
            // Applied only within its pairing: while its call is open, even after a limit/silence end, late `confirmed`
            // or final results of this same attempt still apply.
            for await event in events {
                guard owners[key] == token, book.apply(event, to: key, begunIn: pairing, at: now()) else {
                    continue
                }
                outcome = book[key] ?? outcome
                if case .succeeded = event {
                    isSilenced = false
                    succeeded()
                }
                limit = outcome.limit ?? limit
            }
        }
        // Only an answer has a tap's key: it ends if no plan came in 20 s or the server's limit passed, while still
        // holding the card until its call closes so no second answer can start on it.
        let watch = Task {
            while tap != nil, (try? await beat()) != nil, pairing == book.pairing, owners[key] == token, !isSilenced {
                guard book.endIfSilent(key, at: now()), let ended = book[key] else { continue }
                isSilenced = true
                outcome = ended
                didTrace = true
                trace(key, tap, ended, began, now(), limit)
            }
        }
        await body { emit.yield($0) }
        emit.finish()
        await consumer.value
        watch.cancel()
        guard pairing == book.pairing else { return Run(outcome: .idle, isSilenced: isSilenced) }
        if !didTrace { trace(key, tap, outcome, began, now(), limit) }
        return Run(outcome: outcome, isSilenced: isSilenced)
    }

    /// Runs `request`, his answer on its card, as `perform` does, held as the card's running answer until its call ends
    /// (`runningAnswer`): returns this attempt's own `outcome` and whether it ended on silence/limit. A second answer
    /// while one is still open under `key` is ignored and leaves the running one's entry.
    @discardableResult public func performAnswer(
        _ request: AnswerRequest, under key: Key, tap: String,
        _ body: @escaping @Sendable (@escaping LifeActions.Emit) async -> Void
    ) async -> Run {
        guard owners[key] == nil, book[key]?.isRunning != true else {
            return Run(outcome: book[key] ?? .idle, isSilenced: false)
        }
        let token = UUID()
        answers[request.ref] = (token, request)
        defer {
            if answers[request.ref]?.token == token { answers[request.ref] = nil }
        }
        return await perform(key, tap: tap, body)
    }

    private func releaseOwner(_ key: Key, token: UUID) {
        if owners[key] == token { owners[key] = nil }
    }
}
