import Foundation

/// The matter hold lease: his hand edit of a draft holds its matter (`hold(matter, true)`, Life stops redrafting) and
/// leaving it hands the matter back (`hold(matter, false)`), one take and one hand-back per matter at a time, a new take
/// waiting for a hand-back in flight. `ThreadCards` owns the edit itself and says whether a take is still wanted. Not his
/// hold of a matter (`matter-holder`): only its calls while he edits.
@MainActor final class MatterHoldLease {
    typealias Take = (token: UUID, pairing: Int, task: Task<Bool, Never>)

    /// Who moves next on a matter, he (`true`) or Life: whether Life wrote it (`LifeStore.holdMatter`).
    var hold: (String, Bool) async -> Bool = { _, _ in false }
    /// The pairing now (`ThreadCards.pairing`): work begun under an earlier one holds nothing.
    var pairing: @MainActor () -> Int = { 0 }

    private var takes: [String: Take] = [:]
    private var releases: [String: (token: UUID, task: Task<Void, Never>)] = [:]
    private var handBacks: [String: (token: UUID, waiters: [CheckedContinuation<Void, Never>])] = [:]

    /// Whether a take of `matter` is in flight or holds it.
    func isTaking(_ matter: String) -> Bool { takes[matter] != nil }

    /// The take of `matter` begun under `pairing`, reused by a new edit: its pending hand-back is called off.
    func reuse(_ matter: String, pairing: Int) -> Take? {
        guard let take = takes[matter], take.pairing == pairing else { return nil }
        releases[matter]?.task.cancel()
        releases[matter] = nil
        return take
    }

    /// Takes `matter` for him under `pairing`, after any hand-back in flight, and only if `isStillWanted(token)` once
    /// that hand-back ended.
    func take(_ matter: String, pairing: Int, isStillWanted: @escaping @MainActor (UUID) -> Bool) -> Take {
        let hasInFlightHandBack = handBacks[matter] != nil
        let token = UUID()
        let task = Task { [weak self] in
            if hasInFlightHandBack {
                await self?.waitForHandBack(matter)
                guard isStillWanted(token) else {
                    if let self, self.takes[matter]?.token == token { self.takes[matter] = nil }
                    return false
                }
            }
            guard let self, pairing == self.pairing() else { return false }
            let held = await self.hold(matter, true)
            if !held, self.takes[matter]?.token == token { self.takes[matter] = nil }
            return held
        }
        takes[matter] = (token, pairing, task)
        return (token, pairing, task)
    }

    /// The edit that began `take` left: once the take ended, the matter goes back to Life, unless the take failed, the
    /// pairing changed, or `isTakenOver()` (a newer edit reused it).
    func release(_ take: Take, of matter: String, isTakenOver: @escaping @MainActor () -> Bool) {
        let releaseToken = UUID()
        let release = Task { [weak self] in
            guard let self else { return }
            let acquired = await take.task.value
            if self.releases[matter]?.token == releaseToken { self.releases[matter] = nil }
            if !isTakenOver(), self.takes[matter]?.token == take.token { self.takes[matter] = nil }
            guard acquired, !Task.isCancelled, take.pairing == self.pairing(), !isTakenOver() else { return }
            await self.handBack(matter)
        }
        releases[matter] = (releaseToken, release)
    }

    /// Hands `matter` back to Life now, unless a hand-back of it is already on its way; a take begun meanwhile waits.
    func handBack(_ matter: String) async {
        guard handBacks[matter] == nil else { return }
        let token = UUID()
        handBacks[matter] = (token, [])
        defer {
            if let entry = handBacks[matter], entry.token == token {
                handBacks[matter] = nil
                for waiter in entry.waiters { waiter.resume() }
            }
        }
        _ = await hold(matter, false)
    }

    /// The edit that began take `token` was sent: the matter stays his, nothing hands it back.
    func keep(_ matter: String, token: UUID) {
        if takes[matter]?.token == token { takes[matter] = nil }
    }

    /// Waits for any hand-back of `matter` in flight, so the Mac never applies it after a sent edit.
    func waitForHandBack(_ matter: String?) async {
        guard let matter, handBacks[matter] != nil else { return }
        await withCheckedContinuation { continuation in
            handBacks[matter]?.waiters.append(continuation)
        }
    }

    /// Another Life, or none: every take and hand-back is called off, and whoever waits on one goes on.
    func startOver() {
        takes.values.forEach { $0.task.cancel() }
        takes.removeAll()
        releases.values.forEach { $0.task.cancel() }
        releases.removeAll()
        let waiters = handBacks.values.flatMap(\.waiters)
        handBacks.removeAll()
        for waiter in waiters { waiter.resume() }
    }
}
