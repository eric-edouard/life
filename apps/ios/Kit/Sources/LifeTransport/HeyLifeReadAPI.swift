import LifeWire

/// Deterministic "Hey Life" readiness and request-boundary reads.
public protocol HeyLifeReadAPI: Sendable {
    /// Hey Life readiness counts and 30-day missed wake turns (`read_hey_life_readiness`), local and deterministic.
    func readHeyLifeReadiness() async throws -> HeyLifeReadiness
    /// The number of the last of a "Hey Life" ask's live lines that is still said to Life, nil when Life can't say
    /// (`read_hey_life_request_end`).
    func readHeyLifeRequestEnd(lines: [String]) async throws -> HeyLifeRequestEndReply
}
