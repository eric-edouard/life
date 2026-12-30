import Foundation
import LifeTransport
import LifeWire
import Synchronization
import Testing

struct NotificationReadRetryTests {
    @Test func slowFirstTransientFailureRetriesWithinRemainingBudgetForChatAndOwnerRequest() async throws {
        let clock = Mutex(ContinuousClock.now)
        let timeouts = Mutex<[TimeInterval]>([])
        let attempts = Mutex(0)

        let chatRead: String = try await NotificationReadRetry.run(
            now: { clock.withLock { $0 } },
            sleep: { duration in clock.withLock { $0 = $0.advanced(by: duration) } }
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
        let target = PairingTarget(origin: URL(string: "https://life.example.test")!, clientID: "phone-1")
        let cardRead = await OwnerRequestNotification.read(pushId: "push-1", pairedWith: target) {
            _ in
            try await NotificationReadRetry.run(
                now: { cardClock.withLock { $0 } },
                sleep: { duration in cardClock.withLock { $0 = $0.advanced(by: duration) } }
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

    @Test func exhaustedDeadlineSkipsSecondAttemptAndNonTransientNeverRetries() async {
        let clock = Mutex(ContinuousClock.now)
        let attempts = Mutex(0)

        await #expect(throws: MCPError.unreachable) {
            let _: String = try await NotificationReadRetry.run(
                now: { clock.withLock { $0 } },
                sleep: { duration in clock.withLock { $0 = $0.advanced(by: duration) } }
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
                sleep: { _ in }
            ) { _ in
                refusedAttempts.withLock { $0 += 1 }
                throw MCPError.refused("denied")
            }
        }
        #expect(refusedAttempts.withLock { $0 } == 1)
    }
}
