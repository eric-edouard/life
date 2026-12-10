import Foundation
import Observation

/// Which pairing with Life the phone is in: each new pairing is the next generation, and work begun in an older one (a
/// read, a picture batch) applies nothing to the new Life, not even its failure. Observed, so a screen's reads start
/// again on a new pairing, the same Life's too.
@MainActor @Observable
public final class PairingGeneration {
    public private(set) var current = 0

    public init() {}

    /// Another Life is paired.
    public func next() { current += 1 }

    /// `fetch`'s answer or failure, or nil when another pairing began while it ran.
    public func answer<Value: Sendable>(_ fetch: () async throws -> Value) async -> Result<Value, any Error>? {
        let began = current
        let answer: Result<Value, any Error>
        do { answer = .success(try await fetch()) } catch { answer = .failure(error) }
        return began == current ? answer : nil
    }

    /// `text` decoded off the main actor by `parse`, or nil when another pairing than `began` is current once it is
    /// decoded, its failure included: a caller that gets a value or an error is still in the pairing it began in.
    public func decoded<V: Sendable>(
        _ text: String, since began: Int, parse: @escaping @Sendable (String) throws -> V
    ) async throws -> V? {
        let decoded: Result<V, any Error>
        do { decoded = .success(try await Self.decode(text, parse)) } catch { decoded = .failure(error) }
        return began == current ? try decoded.get() : nil
    }

    @concurrent private nonisolated static func decode<V: Sendable>(
        _ text: String, _ parse: @Sendable (String) throws -> V
    ) async throws -> V {
        try parse(text)
    }
}
