import Foundation
import LifeWire
import Observation

/// One kind's reads, sharing the reducer and serialized flights; keyed pages keep the existing forty-page window.
@MainActor @Observable
public final class ReadStore<Value: Sendable> {
    public private(set) var pages: [String: ReadState<Value>] = [:]
    /// When a read Life answered "unchanged" was asked, since its value loaded. Beside `pages`, so it redraws only who reads it.
    private var confirmed: [String: Date] = [:]
    private let capacity: Int
    private let generation: PairingGeneration
    private let flights: ReadFlights
    /// Bumped on `startOver()` so in-flight reads from before a reset never repopulate memory or disk.
    private var resetEpoch = 0

    public init(generation: PairingGeneration, capacity: Int = 1) {
        self.generation = generation
        self.capacity = capacity
        flights = ReadFlights(generation: generation)
    }

    public subscript(_ key: String = "") -> ReadState<Value> { pages[key] ?? ReadState() }
    public var value: Value? { self[""].value }
    /// When the last read Life answered was asked, its value new or unchanged; `loadedAt` moves only with a new one.
    public func confirmedAt(_ key: String = "") -> Date? { confirmed[key] ?? self[key].loadedAt }

    public func apply(_ event: ReadState<Value>.Event, key: String = "") {
        pages[key, default: ReadState()].apply(event)
        if case .succeeded = event { confirmed[key] = nil }
        ReadState.trim(&pages, to: capacity, keeping: key)
    }

    public func replace(_ state: ReadState<Value>, key: String = "") { (pages[key], confirmed[key]) = (state, nil) }

    public func startOver() {
        resetEpoch &+= 1
        (pages, confirmed) = ([:], [:])
    }

    @discardableResult
    public func read(
        key: String = "", now: @escaping @Sendable () -> Date,
        parse: @escaping @Sendable (String) throws -> Value,
        fetch: @escaping @Sendable (String?) async throws -> String,
        keep: (@MainActor (String, Date) async -> Void)? = nil,
        note: @escaping @MainActor (ReadState<Value>.Event, Date) -> Void = { _, _ in }
    ) async -> ReadOutcome {
        await read(
            key: key, now: now,
            fetch: { version in
                try await VersionedReadResponse.decoded(try await fetch(version), parse: parse)
            }, keep: keep, note: note)
    }

    @discardableResult
    public func read(
        key: String = "", now: @escaping @Sendable () -> Date,
        fetch: @escaping @Sendable (String?) async throws -> VersionedReadResponse<Value>,
        keep: (@MainActor (String, Date) async -> Void)? = nil,
        note: @escaping @MainActor (ReadState<Value>.Event, Date) -> Void = { _, _ in }
    ) async -> ReadOutcome {
        let beganEpoch = resetEpoch
        let flightKey = "\(beganEpoch)\0\(key)"
        return await flights.runChecked(flightKey) { [self] in
            guard beganEpoch == resetEpoch else { return .stalePairing }
            let (asked, began, held) = (now(), generation.current, self[key].value)
            @MainActor func apply(_ event: ReadState<Value>.Event) {
                self.apply(event, key: key)
                note(event, asked)
            }
            if held == nil { apply(.started) } else { note(.started, asked) }
            do {
                let reply = try await fetch((held as? any VersionedRead)?.version)
                guard began == generation.current, beganEpoch == resetEpoch else { return .stalePairing }
                switch reply {
                case .unchanged(let version, _):
                    guard let held, (held as? any VersionedRead)?.version == version else { throw MCPError.unreadable }
                    if self[key].phase == .loaded {
                        confirmed[key] = asked
                    } else {
                        self.apply(.succeeded(held, asked), key: key)
                    }
                    note(.succeeded(held, asked), asked)
                case .value(let value, let raw):
                    apply(.succeeded(value, asked))
                    await keep?(raw, asked)
                }
                return .succeeded
            } catch {
                guard began == generation.current, beganEpoch == resetEpoch else { return .stalePairing }
                let failure = error is DecodingError ? MCPError.unreadable : MCPError.of(error)
                apply(.failed(failure))
                return .of(failure)
            }
        }
    }
}
