import Foundation

/// Messaging's reads (list, page, search, the held poll) run side by side, and only the newest asked for a slot applies:
/// "a", "ab", "abc" typed with "ab" slowest shows "abc"'s hits, never "ab"'s after them (`ReadFlights` would let "abc"
/// join "ab"'s queued pass and never be read). An answer of an earlier pairing applies nothing. Every answer of this
/// pairing, superseded or not, says whether Life could be reached (`noteRead`, the reach seam `LifeStore` injects).
@MainActor
public final class LatestRead {
    let generation: PairingGeneration
    let now: @Sendable () -> Date
    /// How a read ended, as of when it was asked: `LifeStore.recordConnection`, the app's one `LifeConnection`.
    var noteRead: (Result<Void, MCPError>, Date) -> Void = { _, _ in }
    private var asked: [String: Int] = [:]
    private var count = 0

    init(generation: PairingGeneration, now: @escaping @Sendable () -> Date) {
        self.generation = generation
        self.now = now
    }

    /// `fetch`'s answer and when it was asked, or nil when a newer read of `slot` was asked meanwhile, or another
    /// pairing began.
    func answer(
        _ slot: String, _ fetch: () async throws -> String
    ) async -> (Result<String, MCPError>, asked: Date)? {
        guard !Task.isCancelled else { return nil }
        count += 1
        let mine = count
        asked[slot] = mine
        let began = now()
        guard let answer = await generation.answer(fetch) else { return nil }
        let result = answer.mapError(MCPError.of)
        noteRead(result.map { _ in () }, began)
        guard !Task.isCancelled, asked[slot] == mine else { return nil }
        return (result, began)
    }
}
