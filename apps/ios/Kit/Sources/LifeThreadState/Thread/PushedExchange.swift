/// A thread push landing while the app is in front, before its banner shows (`LifeStore.showPushedExchange`): the
/// notification extension's kept exchange at once when it holds this push (the read still runs beside it); without one
/// (its read failed), Life's read, waited for up to `wait` so the banner never shows an answer the open thread doesn't.
/// The wait never cancels the read.
public enum PushedExchange {
    public static let wait: Duration = .seconds(3)

    /// `adoptKept` merges what the extension kept and returns the pushIds it held; `read` is the thread's whole read.
    @preconcurrency @MainActor
    public static func show(
        pushId: String?, wait: Duration = Self.wait,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        adoptKept: () -> Set<String>,
        read: @escaping @MainActor () async -> Void
    ) async {
        let reading = Task { await read() }
        if let pushId, adoptKept().contains(pushId) { return }
        // Whichever ends first, the read or the cap. A task group would wait for the read even past the cap.
        let first = FirstOf()
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            first.done = done
            first.timer = Task { @MainActor in
                do { try await sleep(wait) } catch { /* cancelled when the read finished first */  }
                first.end()
            }
            Task { @MainActor in
                await reading.value
                first.end()
            }
        }
    }

    @MainActor
    private final class FirstOf {
        var done: CheckedContinuation<Void, Never>?
        var timer: Task<Void, Never>?

        func end() {
            timer?.cancel()
            timer = nil
            done?.resume()
            done = nil
        }
    }
}
