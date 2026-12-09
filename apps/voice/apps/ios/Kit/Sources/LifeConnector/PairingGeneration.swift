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

/// The origin and optional client id of a paired Life (`LifeAPI` / `MCPClient` read target): carries no pairing
/// generation, so it can never be mistaken for a tap-captured `PairedLife`.
public struct PairingTarget: Sendable, Equatable {
    public let origin: URL
    public let clientID: String?

    public init(origin: URL, clientID: String? = nil) {
        (self.origin, self.clientID) = (origin, clientID)
    }

    public init(_ endpoint: LifeEndpoint) {
        self.init(origin: endpoint.origin, clientID: endpoint.clientID)
    }

    /// True when this target admits a pairing at `(origin, clientID)`: exact origin match, and exact `clientID` match
    /// when this target specifies one.
    public func admits(origin: URL?, clientID: String?) -> Bool {
        self.origin == origin && (self.clientID == nil || self.clientID == clientID)
    }

    /// True when this target admits `endpoint`.
    public func admits(_ endpoint: LifeEndpoint) -> Bool {
        admits(origin: endpoint.origin, clientID: endpoint.clientID)
    }
}

/// The Life an answer was decided for, captured once at his tap (on a card, a notification's button or Send, or when he
/// held it for Undo): every attempt goes to its `target` with that Life's bearer (`MCPClient.call(for:)`), and only
/// while its pairing's generation is still the current one.
public struct PairedLife: Sendable, Equatable {
    public let target: PairingTarget
    public let generation: Int

    public var origin: URL { target.origin }
    public var clientID: String? { target.clientID }

    public init(target: PairingTarget, generation: Int) {
        (self.target, self.generation) = (target, generation)
    }

    public init(origin: URL, clientID: String? = nil, generation: Int) {
        self.init(target: PairingTarget(origin: origin, clientID: clientID), generation: generation)
    }
}

/// The `(life, client)` pairing stamp carried by a notification or deep link, checked in one place against the active
/// `PairingTarget` or `PairedLife`.
public struct PairingStamp: Sendable, Equatable {
    public let life: String?
    public let client: String?

    public init(life: String? = nil, client: String? = nil) {
        (self.life, self.client) = (life, client)
    }

    /// True when the stamp explicitly names `target`: exact origin, and exact non-empty `clientID` whenever `target`
    /// holds one (rejecting `unpaired` stamps).
    public func matches(_ target: PairingTarget?) -> Bool {
        guard let target, let life, !life.isEmpty, life == target.origin.absoluteString,
            client != DecisionNotification.unpairedStamp
        else { return false }
        if let clientID = target.clientID, !clientID.isEmpty {
            return client == clientID
        }
        return true
    }

    /// Convenience for callers holding `PairedLife?`.
    public func matches(_ paired: PairedLife?) -> Bool { matches(paired?.target) }

    /// True when a stamp is present (`life` or `client` is non-empty) and disagrees with `target`:
    /// - an absent stamp (both nil/empty) is not mismatched;
    /// - any present stamp that does not `matches(target)` is mismatched.
    public func isMismatched(_ target: PairingTarget?) -> Bool {
        if client == DecisionNotification.unpairedStamp { return true }
        let hasLife = life.map { !$0.isEmpty } ?? false
        let hasClient = client.map { !$0.isEmpty } ?? false
        guard hasLife || hasClient else { return false }
        return !matches(target)
    }

    /// Convenience for callers holding `PairedLife?`.
    public func isMismatched(_ paired: PairedLife?) -> Bool { isMismatched(paired?.target) }
}
