import Foundation

/// Tracks post-setup UI failure states and repeated "Try again" taps in memory (capped at 20 per surface)
/// and forwards them best-effort through the helper (`life settings report-failure`, gated by `reporting.diagnostics`).
@preconcurrency @MainActor
public final class UiFailureReporter {
    public static let shared = UiFailureReporter()

    private var attempts: [String: Int] = [:]
    private var lastSurface: String?

    private var since: Int64?

    public init() {}

    public func follow(_ start: Int64?) {
        guard start != since else { return }
        since = start
        attempts.removeAll()
        lastSurface = nil
    }

    @preconcurrency
    public func record(
        _ surface: String,
        action: String,
        run: @escaping @MainActor ([String]) async -> Void
    ) {
        guard let since else { return }
        let prev = lastSurface != surface ? lastSurface : nil
        lastSurface = surface
        let current = attempts[surface] ?? 0
        let next = action == "retry" ? min(20, current + 1) : max(1, current)
        if action == "retry" { attempts[surface] = next }
        var args = ["settings", "report-failure", String(since), surface, action, String(next)]
        if let prev { args.append(prev) }
        Task { await run(args) }
    }

    public func clear(_ surface: String) {
        attempts.removeValue(forKey: surface)
    }
}
