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
    public func answer(_ fetch: () async throws -> String) async -> Result<String, any Error>? {
        let began = current
        let answer: Result<String, any Error>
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

/// The Life an answer was decided for, captured once at his tap (on a card, a notification's button or Send, or when he
/// held it for Undo): every attempt of it goes to that origin with that Life's bearer (`MCPClient.call(at:)`), and only
/// while its pairing's generation is still the current one. Never read again later: a retry, a queued release or a late
/// send carries it as it was.
public struct PairedLife: Sendable, Equatable {
    public let origin: URL
    public let clientID: String?
    public let generation: Int

    public init(origin: URL, clientID: String? = nil, generation: Int) {
        (self.origin, self.clientID, self.generation) = (origin, clientID, generation)
    }
}
