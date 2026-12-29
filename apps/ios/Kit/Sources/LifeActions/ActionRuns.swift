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

    /// The one shared fact per root card: which answer is running or last ran, the root card's version it was given
    /// for, which card ref it executes (the root card or a `stopped.remainder`), how many bubbles were already
    /// confirmed before `activeRef` began, and when its call finished (`nil` while running).
    public struct CardAnswer: Sendable, Equatable {
        public let request: AnswerRequest
        public let rootVersion: String?
        public let activeRef: String
        public let priorConfirmed: Int
        public let finishedAt: Date?

        public init(
            request: AnswerRequest, rootVersion: String? = nil, activeRef: String? = nil, priorConfirmed: Int = 0,
            finishedAt: Date? = nil
        ) {
            self.request = request
            self.rootVersion = rootVersion ?? request.cardVersion
            self.activeRef = activeRef ?? request.ref
            self.priorConfirmed = priorConfirmed
            self.finishedAt = finishedAt
        }
    }

    /// Every action by what it acts on: its steps as they stream, then its proof or why not.
    public private(set) var book = ActionBook<Key>()
    /// Per-attempt ownership token for each running key so a silenced or finished attempt never mutates a newer retry.
    @ObservationIgnored private var owners: [Key: UUID] = [:]
    /// Currently in-flight answer per execution ref (cleared when its call closes).
    @ObservationIgnored private var inFlightAnswers: [String: (token: UUID, request: AnswerRequest)] = [:]
    /// The one shared fact per root card ref, kept after the call ends until `forgetAnswer` or `startOver` so
    /// reopened pages, notification/widget/Watch answers, and remainder sends all read the same state.
    public private(set) var cardAnswers: [String: CardAnswer] = [:]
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

    /// The answer currently in flight on `ref`, if one is running.
    public func runningAnswer(on ref: String) -> AnswerRequest? { inFlightAnswers[ref]?.request }

    /// The running or last answer fact on root card `ref`, scoped to `version` when both are known.
    /// Returns nil when the card has moved on to a different version.
    public func cardAnswer(on ref: String, version: String? = nil) -> CardAnswer? {
        guard let answer = cardAnswers[ref] else { return nil }
        if let version, let rootVersion = answer.rootVersion, rootVersion != version { return nil }
        return answer
    }

    /// When the running action under `key` last heard from Life; nil once ended.
    public func heardAt(_ key: Key) -> Date? { book.heardAt(key) }

    /// True once a running action has had no news from Life for `MacSilence.stillWorkingAfter` (5 s).
    public func isStillWorking(_ key: Key, at date: Date? = nil) -> Bool {
        book.isStillWorking(key, at: date ?? now())
    }

    /// Forgets a result once the screen has shown it; one still running stays.
    public func forget(_ key: Key) { book.forget(key) }

    /// Forgets the stored card answer fact for `ref` when no call is running on it.
    public func forgetAnswer(on ref: String) {
        let activeRef = cardAnswers[ref]?.activeRef ?? ref
        guard inFlightAnswers[activeRef] == nil, inFlightAnswers[ref] == nil else { return }
        cardAnswers[ref] = nil
    }

    /// Another Life is paired, as pairing `pairing`: nothing of the last one's stays.
    public func startOver(pairing: Int) {
        book.startOver(pairing: pairing)
        owners.removeAll()
        inFlightAnswers.removeAll()
        cardAnswers.removeAll()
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

    /// Drops finished answers for open, answerable cards when a fresh read begun AFTER the answer finished says the
    /// card is still open (e.g. Later returned, undo elsewhere, or Life rewrote the draft to a new version). Never
    /// drops a running answer, a read begun before the answer finished, or "may have gone" / "partly sent" for the
    /// same version.
    public func reconcileOpenCards(
        _ open: [(ref: String, cardVersion: String?)], readStarted: Date, key: (String) -> Key
    ) {
        for (ref, version) in open {
            guard let answer = cardAnswers[ref], let finishedAt = answer.finishedAt else { continue }
            let activeKey = key(answer.activeRef)
            guard inFlightAnswers[answer.activeRef] == nil, inFlightAnswers[ref] == nil,
                book[activeKey]?.isRunning != true, readStarted > finishedAt
            else { continue }
            let sameVersion = version == nil || answer.rootVersion == nil || answer.rootVersion == version
            if sameVersion, let state = book[activeKey], case .failed(let failure, _) = state {
                if failure.mayHaveHappened || failure.stopped != nil { continue }
            }
            book.forget(activeKey)
            if answer.activeRef != ref { book.forget(key(ref)) }
            cardAnswers[ref] = nil
        }
    }

    /// Tracks a remainder send on `rootRef` with `priorConfirmed` bubbles already confirmed so every surface reading
    /// `cardAnswer(on: rootRef, version:)` follows `request.ref` with the cumulative offset.
    public func trackRemainder(
        rootRef: String, rootVersion: String? = nil, request: AnswerRequest, priorConfirmed: Int
    ) {
        let keptVersion = rootVersion ?? cardAnswers[rootRef]?.rootVersion
        cardAnswers[rootRef] = CardAnswer(
            request: request, rootVersion: keptVersion, activeRef: request.ref, priorConfirmed: priorConfirmed)
    }

    /// Runs `request`, his answer on its card, as `perform` does. Held as the card's `runningAnswer` while in flight
    /// and kept as `cardAnswer(on: rootRef, version:)` after completion until `forgetAnswer`, `reconcileOpenCards`,
    /// or `startOver`.
    @discardableResult public func performAnswer(
        _ request: AnswerRequest, under key: Key, rootRef: String? = nil, rootVersion: String? = nil,
        priorConfirmed: Int = 0, tap: String,
        _ body: @escaping @Sendable (@escaping LifeActions.Emit) async -> Void
    ) async -> Run {
        guard owners[key] == nil, book[key]?.isRunning != true else {
            return Run(outcome: book[key] ?? .idle, isSilenced: false)
        }
        let token = UUID()
        let existingRoot = cardAnswers.first { $0.value.activeRef == request.ref }?.key
        let root = rootRef ?? existingRoot ?? request.ref
        let existing = cardAnswers[root]
        let version = rootVersion ?? (existingRoot != nil ? existing?.rootVersion : nil) ?? request.cardVersion
        let prior = priorConfirmed > 0 ? priorConfirmed : (existingRoot != nil ? (existing?.priorConfirmed ?? 0) : 0)
        inFlightAnswers[request.ref] = (token, request)
        cardAnswers[root] = CardAnswer(
            request: request, rootVersion: version, activeRef: request.ref, priorConfirmed: prior, finishedAt: nil)
        defer {
            if inFlightAnswers[request.ref]?.token == token {
                inFlightAnswers[request.ref] = nil
                if let current = cardAnswers[root], current.activeRef == request.ref, current.finishedAt == nil {
                    cardAnswers[root] = CardAnswer(
                        request: current.request, rootVersion: current.rootVersion, activeRef: current.activeRef,
                        priorConfirmed: current.priorConfirmed, finishedAt: now())
                }
            }
        }
        return await perform(key, tap: tap, body)
    }

    private func releaseOwner(_ key: Key, token: UUID) {
        if owners[key] == token { owners[key] = nil }
    }
}
