import Foundation
import Wire

/// A fresh one-use pairing code minted by the owner's phone (`mint_pairing_code`) to approve another app.
public struct MintedPairingCode: Decodable, Equatable, Sendable {
    private static let secondsPerMinute: Int = 60

    public let code: String
    public let expiresAt: Date

    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }

    /// Whole seconds left before `expiresAt` at `now`, never below zero.
    public func remainingSeconds(at now: Date) -> Int {
        max(0, Int(ceil(expiresAt.timeIntervalSince(now))))
    }

    /// Whether the code has already expired at `now`.
    public func isExpired(at now: Date) -> Bool {
        remainingSeconds(at: now) == 0
    }

    /// Compact `m:ss` countdown at `now`, or nil once expired.
    public func countdownText(at now: Date) -> String? {
        let remaining: Int = remainingSeconds(at: now)
        guard remaining > 0 else { return nil }
        return String(format: "%d:%02d", remaining / Self.secondsPerMinute, remaining % Self.secondsPerMinute)
    }
}
