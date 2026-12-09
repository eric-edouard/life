import Foundation

/// Where one read of Life stands, as every screen shows it. A store holds the last good value, when it was read, and
/// what the latest try is doing; `shown` is the one thing a screen switches on, so a read that failed after a good one
/// shows that one as stale, never a blank. One reducer, `apply`; reads of one kind run one at a time (`ReadFlights`), so
/// each that applies was asked after the one before.
public struct ReadState<Value: Sendable>: Sendable {
    public enum Phase: Sendable, Equatable {
        case idle, loading, loaded, unreachable, notPaired
        case failed(String)
    }

    /// Why a value is stale.
    public enum Why: Sendable, Equatable {
        case unreachable
        case failed(String)
    }

    public enum Shown: Sendable {
        case loading
        case loaded(Value)
        case empty
        case stale(Value, since: Date, why: Why)
        /// The Mac cannot be reached from here, and nothing was ever read.
        case unreachable
        case failed(String)
        case notPaired
    }

    public enum Event: Sendable {
        case started
        /// The value, with when its read was asked.
        case succeeded(Value, Date)
        case failed(MCPError)
    }

    public private(set) var value: Value?
    /// When the read of `value` was asked (a cached value: when it was kept).
    public private(set) var loadedAt: Date?
    public private(set) var phase = Phase.idle
    /// Where the last try ended, which a cancelled one goes back to.
    private var settled = Phase.idle

    public init() {}

    public mutating func apply(_ event: Event) {
        switch event {
        case .started:
            if phase != .loading { settled = phase }
            phase = .loading
        // Cancelled (the screen left, the app went to the background): nothing was learned, so the read stands as it was.
        case .failed(.cancelled): phase = settled
        case .succeeded(let new, let asked):
            value = new
            loadedAt = asked
            phase = .loaded
        case .failed(.unreachable), .failed(.offline): phase = .unreachable
        case .failed(.notPaired): phase = .notPaired
        case .failed(let error): phase = .failed(error.readReason)
        }
    }

    /// This read showing `shown` in place of its value (what it holds, with a card in hand added), its phase as it is: as
    /// of `at` when nothing was read, so a failed read shows the card in hand as stale, never a blank.
    public func showing(_ shown: Value, at: Date) -> ReadState {
        var read = self
        (read.value, read.loadedAt) = (shown, loadedAt ?? at)
        return read
    }

    /// Keeps `pages` to `limit`: the one read longest ago goes first (one never read before any), never `kept`.
    public static func trim<Key: Hashable>(_ pages: inout [Key: ReadState], to limit: Int, keeping kept: Key) {
        while pages.count > limit,
            let oldest = pages.filter({ $0.key != kept })
                .min(by: { ($0.value.loadedAt ?? .distantPast) < ($1.value.loadedAt ?? .distantPast) })?.key
        {
            pages[oldest] = nil
        }
    }

    /// A read with nothing to show and a last try that was cancelled, failed or unreachable must be tried again; a
    /// loaded one (even an empty one) and an unpaired one never.
    public var needsRetry: Bool {
        guard value == nil else { return false }
        switch phase {
        case .idle, .unreachable, .failed: return true
        case .loading, .loaded, .notPaired: return false
        }
    }

    /// A read tried with nothing to show because the phone is offline or the Mac is unreachable (auto-retries on
    /// reconnect, unlike terminal connector refusals).
    public var isUnreachable: Bool { value == nil && phase == .unreachable }

    /// A read tried, with nothing to show: it failed or the Mac was out of reach (never one not tried yet).
    public var hasFailed: Bool {
        guard value == nil else { return false }
        switch phase {
        case .unreachable, .failed: return true
        case .idle, .loading, .loaded, .notPaired: return false
        }
    }

    /// What to show; `isEmpty` says when a loaded value has nothing in it.
    public func shown(isEmpty: (Value) -> Bool = { _ in false }) -> Shown {
        guard let value else {
            switch phase {
            case .idle, .loading, .loaded: return .loading
            case .unreachable: return .unreachable
            case .failed(let reason): return .failed(reason)
            case .notPaired: return .notPaired
            }
        }
        let since = loadedAt ?? .distantPast
        switch phase {
        case .idle, .loading, .loaded: return isEmpty(value) ? .empty : .loaded(value)
        case .unreachable: return .stale(value, since: since, why: .unreachable)
        case .failed(let reason): return .stale(value, since: since, why: .failed(reason))
        case .notPaired: return .notPaired
        }
    }
}

extension ReadState.Shown {
    /// Which face a screen draws, so a new face fades in and anything else changes in place. Loaded and stale are one
    /// face, the content, its note over it: a read failing or coming back never makes the content again (22 Nov: the
    /// card and its answers went and came back under his tap, and the pager jumped, as a read turned stale or fresh).
    public var face: String {
        switch self {
        case .loading: "loading"
        case .loaded, .stale: "content"
        case .empty: "empty"
        case .unreachable: "unreachable"
        case .failed: "failed"
        case .notPaired: "notPaired"
        }
    }

    /// The value on screen, loaded or stale; nil when the screen shows none (loading, empty, failed, not paired). What a
    /// screen says about its read (a title's count) reads this, never `ReadState.value`, which outlives a lost pairing.
    public var onScreen: Value? {
        switch self {
        case .loaded(let value), .stale(let value, _, _): value
        case .loading, .empty, .unreachable, .failed, .notPaired: nil
        }
    }
}

/// Outcome of one serialized read pass in `ReadFlights.runChecked`.
public enum ReadOutcome: Sendable, Equatable {
    case succeeded
    case unreachable
    case failed(String)
    case stalePairing

    /// Maps an `MCPError` to its retryable connectivity vs terminal failure outcome: both `.unreachable` (Mac down)
    /// and `.offline` (iPhone has no internet) are connectivity failures that retry automatically on reconnect.
    public static func of(_ error: MCPError) -> ReadOutcome {
        switch error {
        case .unreachable, .offline: .unreachable
        default: .failed(error.readReason)
        }
    }
}

/// One read of each kind at a time, plus one more pass: a read asked while one of its kind runs never runs beside it
/// (the later of two would not always land last, and an older read would win). It joins the pass queued after the
/// running one, or queues it, and returns once that pass ended: several asks during one read make one more pass.
/// A pass belongs to the pairing it was asked in: queued when he pairs again (the same Life too), it never begins, so a
/// queued ask of the old pairing (its person's ref, say) is never sent; the new pairing's asks make passes of their own.
@MainActor
public final class ReadFlights {
    private struct Flight: Hashable {
        let key: String
        let pairing: Int
    }
    private let generation: PairingGeneration
    /// Each kind's last pass in a pairing, running or queued, returning that pass's outcome.
    private var last: [Flight: Task<ReadOutcome, Never>] = [:]
    /// The kinds whose last pass has not started yet.
    private var queued: Set<Flight> = []

    public init(generation: PairingGeneration) { self.generation = generation }

    @discardableResult
    public func runChecked(_ key: String, _ read: @escaping @MainActor () async -> ReadOutcome) async -> ReadOutcome {
        let flight = Flight(key: key, pairing: generation.current)
        if queued.contains(flight), let pass = last[flight] { return await pass.value }
        let before = last[flight]
        queued.insert(flight)
        // Its own task: a screen that leaves cancels its wait, never the read that others wait on too.
        let pass = Task { [generation] in
            _ = await before?.value
            queued.remove(flight)
            guard generation.current == flight.pairing else { return ReadOutcome.stalePairing }
            return await read()
        }
        last[flight] = pass
        let outcome = await pass.value
        if last[flight] == pass { last[flight] = nil }
        return outcome
    }

    public func run(_ key: String, _ read: @escaping @MainActor () async -> Void) async {
        _ = await runChecked(key) {
            await read()
            return .succeeded
        }
    }
}

/// Serializes and coalesces `ReadState<Value>.Event` reads per `(key, pairing)` on top of `ReadFlights` and delivers
/// each pass's events to every caller that started or joined that pass, so no view is left spinning.
@MainActor
public final class ReadFanout<Value: Sendable> {
    private struct Flight: Hashable {
        let key: String
        let pairing: Int
    }
    private let flights: ReadFlights
    private let generation: PairingGeneration
    private var queuedWaiters: [Flight: [(ReadState<Value>.Event) -> Void]] = [:]

    public init(flights: ReadFlights, generation: PairingGeneration) {
        self.flights = flights
        self.generation = generation
    }

    /// Number of callers waiting on a queued pass for `key` in the current pairing.
    public func queuedCount(_ key: String) -> Int {
        queuedWaiters[Flight(key: key, pairing: generation.current)]?.count ?? 0
    }

    public func run(
        _ key: String,
        deliver: @escaping (ReadState<Value>.Event) -> Void,
        read: @escaping @MainActor () async -> ReadState<Value>.Event?
    ) async {
        let current = generation.current
        queuedWaiters = queuedWaiters.filter { $0.key.pairing == current }
        let flight = Flight(key: key, pairing: current)
        queuedWaiters[flight, default: []].append(deliver)
        await flights.run(key) { [self] in
            let waiters = queuedWaiters.removeValue(forKey: flight) ?? []
            guard !waiters.isEmpty, generation.current == current else { return }
            for waiter in waiters { waiter(.started) }
            guard let event = await read(), generation.current == current else { return }
            for waiter in waiters { waiter(event) }
        }
        // If `flights.run` skipped the pass (pairing changed before it started), drop stale waiters immediately
        // instead of retaining captured closures until another fetch runs.
        if generation.current != current {
            queuedWaiters.removeValue(forKey: flight)
        }
    }
}

/// The wait before retry number `attempt` (from 0) of a first read: 1, 2, 4, 8, 16 seconds, then every 30.
public func firstReadRetryDelay(attempt: Int) -> Duration {
    .seconds(attempt < 5 ? 1 << attempt : 30)
}
