import Foundation

/// Deadline-aware retry for `NotificationService` reads inside iOS's ~28 s extension window:
/// caps attempt 1 so a dropped Mac Link dial fails fast and leaves room for one redialed retry
/// plus PR #6553's 4 s chat-picture fetch before `serviceExtensionTimeWillExpire`.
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
        sleep: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        read: @Sendable (TimeInterval) async throws -> Value
    ) async throws -> Value {
        let start = now()
        let firstTimeout = min(firstAttempt, totalBudget)
        do {
            return try await read(firstTimeout)
        } catch {
            guard MCPError.of(error).isTransient else { throw error }
            let elapsedBeforeSleep = seconds(from: start, to: now())
            let delaySeconds = seconds(of: retryDelay)
            guard totalBudget - elapsedBeforeSleep - delaySeconds >= minimumRetrySeconds else { throw error }
            try await sleep(retryDelay)
            let remaining = totalBudget - seconds(from: start, to: now())
            guard remaining >= minimumRetrySeconds else { throw error }
            return try await read(min(firstAttempt, remaining))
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
