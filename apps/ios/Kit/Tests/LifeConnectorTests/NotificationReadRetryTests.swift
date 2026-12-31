import Darwin
import Foundation
@testable import LifeTransport
import LifeWire
import Synchronization
import Testing

struct NotificationReadRetryTests {
    @Test func slowFirstTransientFailureRetriesWithinRemainingBudgetForChatAndOwnerRequest() async throws {
        let clock = Mutex(ContinuousClock.now)
        let timeouts = Mutex<[TimeInterval]>([])
        let attempts = Mutex(0)
        // Only advance the virtual clock for the short retry backoff; keep per-attempt deadline timers parked.
        let fakeSleep: @Sendable (Duration) async throws -> Void = { duration in
            if duration < .seconds(1) {
                clock.withLock { $0 = $0.advanced(by: duration) }
                return
            }
            try await Task.sleep(for: .seconds(60))
        }

        let chatRead: String = try await NotificationReadRetry.run(
            now: { clock.withLock { $0 } },
            sleep: fakeSleep
        ) { timeout in
            timeouts.withLock { $0.append(timeout) }
            let attempt = attempts.withLock { value -> Int in
                value += 1
                return value
            }
            if attempt == 1 {
                clock.withLock { $0 = $0.advanced(by: .seconds(11)) }
                throw MCPError.unreachable
            }
            return #"{"name":"Nora","source":"whatsapp"}"#
        }

        #expect(chatRead.contains("Nora"))
        let recorded = timeouts.withLock { $0 }
        #expect(recorded.count == 2)
        #expect(recorded[0] == 11)
        #expect(recorded[1] > 10 && recorded[1] <= 11)

        // Same retry behavior on the owner-request path (`OwnerRequestNotification.read`).
        let cardClock = Mutex(ContinuousClock.now)
        let cardAttempts = Mutex(0)
        let cardSleep: @Sendable (Duration) async throws -> Void = { duration in
            if duration < .seconds(1) {
                cardClock.withLock { $0 = $0.advanced(by: duration) }
                return
            }
            try await Task.sleep(for: .seconds(60))
        }
        let target = PairingTarget(origin: URL(string: "https://life.example.test")!, clientID: "phone-1")
        let cardRead = await OwnerRequestNotification.read(pushId: "push-1", pairedWith: target) { _ in
            try await NotificationReadRetry.run(
                now: { cardClock.withLock { $0 } },
                sleep: cardSleep
            ) { _ in
                let attempt = cardAttempts.withLock { value -> Int in
                    value += 1
                    return value
                }
                if attempt == 1 {
                    cardClock.withLock { $0 = $0.advanced(by: .seconds(11)) }
                    throw MCPError.unreachable
                }
                return #"{"requestsForOwner":[],"waiting":3}"#
            }
        }
        #expect(cardAttempts.withLock { $0 } == 2)
        #expect(cardRead?.badge == 3)
    }

    @Test func hungAttemptOrRefreshIsCutOffAtHardDeadlineAndRetriesCleanly() async throws {
        let attempts = Mutex(0)
        let sleeps = Mutex<[Duration]>([])
        let result: String = try await NotificationReadRetry.run(
            totalBudget: 6.0,
            firstAttempt: 0.2,
            retryDelay: .milliseconds(10),
            sleep: { duration in
                sleeps.withLock { $0.append(duration) }
                try await Task.sleep(for: duration)
            }
        ) { _ in
            let attempt = attempts.withLock { value -> Int in
                value += 1
                return value
            }
            if attempt == 1 {
                // Simulates a stuck token refresh or nested transport retry that ignores `timeout`.
                try await Task.sleep(for: .seconds(30))
            }
            return "recovered"
        }
        #expect(result == "recovered")
        #expect(attempts.withLock { $0 } == 2)
        // Verify exact deadline and retry backoff durations passed to `sleep` (catches oversized deadlines even when budget has CI headroom).
        let recordedSleeps = sleeps.withLock { $0 }
        #expect(recordedSleeps.count >= 2)
        #expect(recordedSleeps[0] == .seconds(0.2))
        #expect(recordedSleeps[1] == .milliseconds(10))
    }

    @Test func realMCPClientNestedConnectionDropSharesSingleElapsedDeadline() async throws {
        let host = newHost()
        let seenTimeouts = Mutex<[TimeInterval]>([])
        let calls = Mutex(0)
        let urlSession = Stub.session(host: host) { _ in
            let n = calls.withLock { value -> Int in
                value += 1
                return value
            }
            if n == 1 {
                Thread.sleep(forTimeInterval: 0.08)
                return Reply(failure: .networkConnectionLost)
            }
            return .json(resultMessage(#"{"requestsForOwner":[],"waiting":1}"#))
        }
        let creds = credentials(host: host)
        let life = LifeSession(
            store: MemoryStore(creds),
            oauth: LifeOAuth(session: urlSession, now: { epoch }), now: { epoch })
        var mcp = MCPClient(session: life, urlSession: urlSession)
        let originalReadBody = mcp.readBody
        mcp.readBody = { request, reportConnectionLost in
            seenTimeouts.withLock { $0.append(request.timeoutInterval) }
            return try await originalReadBody(request, reportConnectionLost)
        }
        let api = MCPLifeAPI(client: mcp)
        let target = PairingTarget(creds.endpoint)

        let reply = try await NotificationReadRetry.run(
            totalBudget: 6.0,
            firstAttempt: 3.0,
            retryDelay: .milliseconds(10)
        ) { timeout in
            try await api.readPendingOwnerRequests(pushId: "push-1", for: target, timeout: timeout)
        }
        #expect(reply.contains("\"waiting\":1"))
        let recorded = seenTimeouts.withLock { $0 }
        #expect(recorded.count == 2)
        // Second internal retry inside `MCPClient` received a strictly smaller remaining timeout than attempt 1.
        #expect(recorded[1] < recorded[0])
    }

    @Test func stalledIndependentTokenRefreshLockHonorsDeadlineWithoutBlocking() async throws {
        let host = newHost()
        let lockURL = FileManager.default.temporaryDirectory
            .appending(path: "life-refresh-lock-\(UUID().uuidString).lock")
        let fd = open(lockURL.path, O_CREAT | O_RDWR, 0o600)
        #expect(fd >= 0)
        #expect(flock(fd, LOCK_EX | LOCK_NB) == 0)
        defer {
            close(fd)
            do { try FileManager.default.removeItem(at: lockURL) } catch {}
        }

        // Expired token forces `LifeSession.refreshed(from:)` to contend on the held `lockURL` (normally a 30 s wait).
        let urlSession = Stub.session(host: host) { _ in .json(resultMessage(#"{"requestsForOwner":[],"waiting":0}"#)) }
        let expired = credentials(host: host, expiresIn: -60)
        let life = LifeSession(
            store: MemoryStore(expired),
            lockURL: lockURL,
            oauth: LifeOAuth(session: urlSession, now: { epoch }),
            now: { epoch })
        let mcp = MCPClient(session: life, urlSession: urlSession)
        let api = MCPLifeAPI(client: mcp)
        let target = PairingTarget(expired.endpoint)

        let deadlineFired = Mutex<ContinuousClock.Instant?>(nil)
        let sleeps = Mutex<[Duration]>([])
        await #expect(throws: MCPError.unreachable) {
            let _: String = try await NotificationReadRetry.run(
                totalBudget: 0.25,
                firstAttempt: 0.1,
                retryDelay: .milliseconds(10),
                sleep: { duration in
                    sleeps.withLock { $0.append(duration) }
                    try await Task.sleep(for: duration)
                    deadlineFired.withLock { if $0 == nil { $0 = ContinuousClock.now } }
                }
            ) { timeout in
                try await api.readPendingOwnerRequests(pushId: "push-1", for: target, timeout: timeout)
            }
        }
        #expect(sleeps.withLock { $0 } == [.seconds(0.1)])
        let fired = try #require(deadlineFired.withLock { $0 })
        let elapsedAfterDeadline = fired.duration(to: ContinuousClock.now)
        // Must abort right after the 0.1 s deadline fires (remaining < 0.5 s skips retry), nowhere near the 30 s lock wait.
        #expect(elapsedAfterDeadline < .seconds(1))
    }

    @Test func exhaustedDeadlineSkipsSecondAttemptAndNonTransientNeverRetries() async {
        let clock = Mutex(ContinuousClock.now)
        let attempts = Mutex(0)
        let fakeSleep: @Sendable (Duration) async throws -> Void = { duration in
            if duration < .seconds(1) {
                clock.withLock { $0 = $0.advanced(by: duration) }
                return
            }
            try await Task.sleep(for: .seconds(60))
        }

        await #expect(throws: MCPError.unreachable) {
            let _: String = try await NotificationReadRetry.run(
                now: { clock.withLock { $0 } },
                sleep: fakeSleep
            ) { _ in
                attempts.withLock { $0 += 1 }
                clock.withLock { $0 = $0.advanced(by: .seconds(22)) }
                throw MCPError.unreachable
            }
        }
        #expect(attempts.withLock { $0 } == 1)

        let refusedAttempts = Mutex(0)
        await #expect(throws: MCPError.refused("denied")) {
            let _: String = try await NotificationReadRetry.run(
                sleep: fakeSleep
            ) { _ in
                refusedAttempts.withLock { $0 += 1 }
                throw MCPError.refused("denied")
            }
        }
        #expect(refusedAttempts.withLock { $0 } == 1)
    }
}
