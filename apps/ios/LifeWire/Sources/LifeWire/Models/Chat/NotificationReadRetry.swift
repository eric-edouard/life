import Foundation

/// Deadline-aware retry for `NotificationService` reads inside iOS's ~28 s extension window:
/// enforces a hard elapsed-time ceiling on each attempt (covering nested transport retries and token refresh waits)
/// so a dropped Mac Link dial fails fast and leaves room for one redialed retry plus the 4 s chat-picture fetch.
public enum NotificationReadRetry {
    public static let totalBudgetSeconds: TimeInterval = 22
    public static let firstAttemptSeconds: TimeInterval = 11
    public static let retryDelayMilliseconds: Int = 350
    public static let minimumRetrySeconds: TimeInterval = 0.5

    public static func run<Value: Sendable>(
        totalBudget: TimeInterval = totalBudgetSeconds,
        firstAttempt: TimeInterval = firstAttemptSeconds,
        retryDelay: Duration = .milliseconds(retryDelayMilliseconds),
        now: @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        read: @escaping @Sendable (TimeInterval) async throws -> Value
    ) async throws -> Value {
        let start = now()
        let firstTimeout = min(firstAttempt, totalBudget)
        do {
            return try await bounded(seconds: firstTimeout, sleep: sleep) {
                try await read(firstTimeout)
            }
        } catch {
            guard MCPError.of(error).isTransient else { throw error }
            let elapsedBeforeSleep = seconds(from: start, to: now())
            let delaySeconds = seconds(of: retryDelay)
            guard totalBudget - elapsedBeforeSleep - delaySeconds >= minimumRetrySeconds else { throw error }
            try await sleep(retryDelay)
            let remaining = totalBudget - seconds(from: start, to: now())
            guard remaining >= minimumRetrySeconds else { throw error }
            let secondTimeout = min(firstAttempt, remaining)
            return try await bounded(seconds: secondTimeout, sleep: sleep) {
                try await read(secondTimeout)
            }
        }
    }

    /// Hard ceiling per attempt: cancels the inner work if nested transport retries or token refresh exceed `seconds`.
    private static func bounded<Value: Sendable>(
        seconds: TimeInterval,
        sleep: @escaping @Sendable (Duration) async throws -> Void,
        operation: @escaping @Sendable () async throws -> Value
    ) async throws -> Value {
        try await withThrowingTaskGroup(of: Value.self) { group in
            group.addTask { try await operation() }
            group.addTask {
                try await sleep(.seconds(seconds))
                throw MCPError.unreachable
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw MCPError.unreachable }
            return first
        }
    }

    private static func seconds(from start: ContinuousClock.Instant, to end: ContinuousClock.Instant) -> TimeInterval {
        seconds(of: start.duration(to: end))
    }

    private static func seconds(of duration: Duration) -> TimeInterval {
        let c = duration.components
        return TimeInterval(c.seconds) + TimeInterval(c.attoseconds) / 1e18
    }
}
