import LifeWire
import Foundation

extension DecisionNotification {
    /// The card a notification names, preserving whether a miss was an authoritative absence (`.notFound`), an offline/
    /// unreachable transport (`.unreachable`), or a connector failure (`.failed`). Rejects an explicitly mismatched
    /// `(life, client)` stamp before any network read so a re-pair to the same Mac never answers an old notification.
    public static func lookup(
        pushId: String, kept: String?, life: String?, client: String? = nil,
        pairedWith paired: PairingTarget?,
        readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> Lookup {
        if PairingStamp(life: life, client: client).isMismatched(paired) {
            return .notFound
        }
        if let decision = decision(kept, pushId: pushId, life: life, client: client, pairedWith: paired) {
            return .found(decision)
        }
        guard let paired else { return .notFound }
        do {
            let read = try await readPush(paired)
            switch find(pushId: pushId, in: read) {
            case .found(let decision, _): return .found(decision)
            case .notFound: return .notFound
            case .unreadableCard(let message): return .unreadableCard(message)
            case .unreadable(let message): return .failed(message)
            }
        } catch {
            switch MCPError.of(error) {
            case .unreachable, .offline: return .unreachable
            default: return .failed(MCPError.of(error).readReason)
            }
        }
    }

    /// The card a notification names, as the Life paired now has it (`lookup`): nil when absent, mismatched, or unread.
    /// The one door to a notification's card: opening it, and every answer from it, Send included.
    public static func card(
        pushId: String, kept: String?, life: String?, client: String? = nil,
        pairedWith paired: PairingTarget?,
        readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> Decision? {
        if case .found(let decision) = await lookup(
            pushId: pushId, kept: kept, life: life, client: client, pairedWith: paired, readPush: readPush)
        {
            return decision
        }
        return nil
    }

    /// The service extension's read of a push's card: from the Life paired when the push arrived (`paired`) and no other
    /// (`readPush` reads at the `PairingTarget` it is given), so the origin it keeps with the card (`lifeKey`) is the
    /// read's own. Its `badge` is the same read's: no push carries a count any more (`apps/push-relay/push.ts`), so the
    /// notification's is the one Life's inbox gives.
    public static func read(
        pushId: String, pairedWith paired: PairingTarget?, readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> (card: DecisionNotification, life: URL, badge: Int?)? {
        guard let paired, let inbox = try? await readPush(paired),
            let card = of(pushId: pushId, inbox: inbox)
        else { return nil }
        return (card, paired.origin, Inbox.badge(in: inbox))
    }

}
