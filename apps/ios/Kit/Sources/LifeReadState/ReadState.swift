import LifeWire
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

    public enum Why: Sendable, Equatable {
        case unreachable
        case failed(String)
    }

    public enum Shown: Sendable {
        case loading
        case loaded(Value)
        case empty
        case stale(Value, since: Date, why: Why)
        case unreachable
        case failed(String)
        case notPaired
    }

    public enum Event: Sendable {
        case started
        case succeeded(Value, Date)
        case failed(MCPError)
    }

    public private(set) var value: Value?
    public private(set) var loadedAt: Date?
    public private(set) var phase = Phase.idle
    private var settled = Phase.idle

    public init() {}

    public mutating func apply(_ event: Event) {
        switch event {
        case .started:
            if phase != .loading { settled = phase }
            phase = .loading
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

    public func showing(_ shown: Value, at: Date) -> ReadState {
        var read = self
        (read.value, read.loadedAt) = (shown, loadedAt ?? at)
        return read
    }

    public static func trim<Key: Hashable>(_ pages: inout [Key: ReadState], to limit: Int, keeping kept: Key) {
        while pages.count > limit,
            let oldest = pages.filter({ $0.key != kept })
                .min(by: { ($0.value.loadedAt ?? .distantPast) < ($1.value.loadedAt ?? .distantPast) })?.key
        {
            pages[oldest] = nil
        }
    }

    public var needsRetry: Bool {
        guard value == nil else { return false }
        switch phase {
        case .idle, .unreachable, .failed: return true
        case .loading, .loaded, .notPaired: return false
        }
    }

    public var isUnreachable: Bool { value == nil && phase == .unreachable }

    public var hasFailed: Bool {
        guard value == nil else { return false }
        switch phase {
        case .unreachable, .failed: return true
        case .idle, .loading, .loaded, .notPaired: return false
        }
    }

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

    public var onScreen: Value? {
        switch self {
        case .loaded(let value), .stale(let value, _, _): value
        case .loading, .empty, .unreachable, .failed, .notPaired: nil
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
    private var last: [Flight: Task<ReadOutcome, Never>] = [:]
    private var queued: Set<Flight> = []

    public init(generation: PairingGeneration) { self.generation = generation }

    @discardableResult
    public func runChecked(_ key: String, _ read: @escaping @MainActor () async -> ReadOutcome) async -> ReadOutcome {
        let flight = Flight(key: key, pairing: generation.current)
        if queued.contains(flight), let pass = last[flight] { return await pass.value }
        let before = last[flight]
        queued.insert(flight)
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

/// The wait before retry number `attempt` (from 0) of a first read: 1, 2, 4, 8, 16 seconds, then every 30.
public func firstReadRetryDelay(attempt: Int) -> Duration {
    .seconds(attempt < 5 ? 1 << attempt : 30)
}