import Foundation
import LifeTransport
import LifeWire

/// Pure presentation model for the Hey Life readiness card (`read_hey_life_readiness` + live phone/host state).
///
/// Ready collapses to one line (`"Hey Life is ready"`). Not ready surfaces only the single highest-priority
/// current blocker (no row list, no weekly counts, no past-failure timestamps), with an action only where the owner
/// can help. Hidden automatically on older hosts without `read_hey_life_readiness`.
///
/// Instant feedback is intentionally omitted because the host cannot distinguish "never set `voice.heyLife`" from
/// an explicit opt-out (its default is `false`). A deliberately paused pendant is also never flagged as disconnected.
public struct HeyLifeReadinessModel: Sendable, Equatable {
    /// Current blockers in chain order.
    public enum Blocker: String, Sendable, Equatable, CaseIterable, Identifiable {
        case pendantDisconnected
        case computerUnreachable
        case voiceOftenMissed
        case aiAccountExpired

        public var id: String { rawValue }

        public var message: String {
            switch self {
            case .pendantDisconnected:
                "Bring your pendant closer to your phone."
            case .computerUnreachable:
                "Life can’t reach your computer. Reconnecting…"
            case .voiceOftenMissed:
                "Help Life recognize your voice."
            case .aiAccountExpired:
                "Sign in again on your computer to get answers."
            }
        }

        public var actionTitle: String? {
            switch self {
            case .voiceOftenMissed: "Review recordings"
            case .pendantDisconnected, .computerUnreachable, .aiAccountExpired: nil
            }
        }
    }

    public static let readyHeadline = "Hey Life is ready"

    public let blocker: Blocker?
    public var isReady: Bool { blocker == nil }

    /// Builds the card model, returning `nil` when `readiness` is unavailable (older host without `read_hey_life_readiness`).
    ///
    /// Only a genuinely disconnected pendant (`isPendantDisconnected == true`) is flagged; a deliberately paused
    /// pendant stays ready. Historical recognition counts only trigger `.voiceOftenMissed` when wakes are currently
    /// often missed (`refusedForVoice > 0 && refusedForVoice >= verified`), and a past unanswered provider timestamp
    /// (`readiness.provider.lastFailureAt`) never triggers a blocker on its own.
    public init?(
        readiness: HeyLifeReadiness?,
        isPendantDisconnected: Bool,
        isAIAccountExpired: Bool = false
    ) {
        guard let readiness else { return nil }

        let verified = max(0, readiness.wakes.verified)
        let refused = max(0, readiness.wakes.refusedForVoice)
        let voiceOftenMissed = refused > 0 && refused >= verified

        if isPendantDisconnected {
            blocker = .pendantDisconnected
        } else if !readiness.voiceServerReachable {
            blocker = .computerUnreachable
        } else if voiceOftenMissed {
            blocker = .voiceOftenMissed
        } else if isAIAccountExpired {
            blocker = .aiAccountExpired
        } else {
            blocker = nil
        }
    }

    /// Reads `read_hey_life_readiness` from the paired host, returning `nil` on older hosts that lack the tool
    /// or when the read fails so callers hide the readiness card cleanly.
    public static func load(using api: any LifeAPI) async -> HeyLifeReadiness? {
        do {
            return try await api.readHeyLifeReadiness()
        } catch {
            return nil
        }
    }

    /// True only when the host's AI integration reports an expired or missing sign-in right now
    /// (never inferred from a historical provider failure timestamp).
    public static func isAIAccountExpired(integrations: IntegrationList?) -> Bool {
        guard let ai = integrations?.integration("ai") else { return false }
        if ai.needsSignIn == true { return true }
        guard ai.state == .waitingOnUser || ai.state == .broken else { return false }
        return ai.requirements.contains { ($0.kind == "sign_in" || $0.kind == "key") && $0.done == false }
    }
}
