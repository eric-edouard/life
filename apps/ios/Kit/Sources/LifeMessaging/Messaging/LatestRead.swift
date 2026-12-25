import LifeReadState
import LifeWire
import Foundation

/// Messaging's reads (list, page, search, the held poll) run side by side, and only the newest asked for a slot applies:
/// "a", "ab", "abc" typed with "ab" slowest shows "abc"'s hits, never "ab"'s after them (`ReadFlights` would let "abc"
/// join "ab"'s queued pass and never be read). An answer of an earlier pairing applies nothing. Every answer of this
/// pairing, superseded or not, says whether Life could be reached (`noteRead`, the reach seam `LifeStore` injects),
/// except one cancelled because a newer read of its slot superseded it: that says nothing of reach.
@MainActor
public final class LatestRead {
    let generation: PairingGeneration
    let now: @Sendable () -> Date
    /// How a read ended, as of when it was asked: `LifeStore.recordConnection`, the app's one `LifeConnection`.
    var noteRead: (Result<Void, MCPError>, Date) -> Void = { _, _ in }
    private var asked: [String: Int] = [:]
    /// Each slot's read in flight: a newer read of the slot cancels it.
    private var running: [String: () -> Void] = [:]
    private var count = 0
    /// Bumped on hidden-visibility resets so in-flight reads started beforehand never apply or recache.
    private var invalidationEpoch = 0

    init(generation: PairingGeneration, now: @escaping @Sendable () -> Date) {
        self.generation = generation
        self.now = now
    }

    /// Cancels every in-flight read and fences its response so stale data can never repopulate memory or disk.
    func invalidate() {
        invalidationEpoch &+= 1
        let cancels = Array(running.values)
        running.removeAll()
        asked.removeAll()
        for cancel in cancels { cancel() }
    }

    /// `fetch`'s answer and when it was asked, or nil when a newer read of `slot` was asked meanwhile (which cancels
    /// this one), or another pairing began.
    func answer<Value: Sendable>(
        _ slot: String, _ fetch: @escaping () async throws -> Value
    ) async -> (Result<Value, MCPError>, asked: Date)? {
        guard !Task.isCancelled else { return nil }
        let epoch = invalidationEpoch
        count += 1
        let mine = count
        asked[slot] = mine
        running[slot]?()
        let began = now()
        let flight = Task { [generation] in await generation.answer(fetch) }
        running[slot] = { flight.cancel() }
        let answer = await withTaskCancellationHandler {
            await flight.value
        } onCancel: {
            flight.cancel()
        }
        if epoch == invalidationEpoch, asked[slot] == mine { running[slot] = nil }
        guard epoch == invalidationEpoch else { return nil }
        guard let answer, asked[slot] == mine || !flight.isCancelled else { return nil }
        let result = answer.mapError(MCPError.of)
        noteRead(result.map { _ in () }, began)
        guard !Task.isCancelled, epoch == invalidationEpoch, asked[slot] == mine else { return nil }
        return (result, began)
    }
}
