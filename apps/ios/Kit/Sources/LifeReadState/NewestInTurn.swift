/// His quick picks of one thing, sent one after the other with the newest last: sent side by side, an older one landing
/// late would be what Life keeps. A pick passed by a newer one while it waited is never sent.
@preconcurrency @MainActor
public final class NewestInTurn {
    private var newest: [String: Int] = [:]
    private var busy: Set<String> = []
    private var waiting: [String: [CheckedContinuation<Void, Never>]] = [:]

    public init() { /* nothing is on its way */  }

    /// Runs `send` once every earlier one for `key` ended; nil, and nothing sent, when a newer pick came meanwhile.
    public func run<Answer: Sendable>(_ key: String, _ send: () async -> Answer) async -> Answer? {
        let mine = (newest[key] ?? 0) + 1
        newest[key] = mine
        while busy.contains(key) {
            await withCheckedContinuation { waiting[key, default: []].append($0) }
        }
        guard newest[key] == mine else { return nil }
        busy.insert(key)
        let answer = await send()
        busy.remove(key)
        for next in waiting.removeValue(forKey: key) ?? [] { next.resume() }
        return answer
    }
}
