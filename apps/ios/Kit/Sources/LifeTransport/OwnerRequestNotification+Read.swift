import LifeWire
import Foundation

extension OwnerRequestNotification {
    /// Reject mismatched pairing stamps before reading. Distinguish authoritative absence, offline transport and failure.
    @preconcurrency
    public static func lookup(
        pushId: String, kept: String?, life: String?, client: String? = nil,
        pairedWith paired: PairingTarget?,
        readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> Lookup {
        if PairingStamp(life: life, client: client).isMismatched(paired) {
            return .notFound
        }
        if let requestForOwner = decodeRequestForOwner(
            kept, pushId: pushId, life: life, client: client, pairedWith: paired)
        {
            return .found(requestForOwner)
        }
        guard let paired else { return .notFound }
        do {
            let read = try await readPush(paired)
            switch find(pushId: pushId, in: read) {
            case .found(let requestForOwner, _): return .found(requestForOwner)
            case .notFound: return .notFound
            case .unreadableCard(let message): return .unreadableCard(message)
            case .unreadable(let message): return .failed(message)
            }
        } catch {
            switch MCPError.of(error) {
            case .unreachable, .offline, .unknownPhone: return .unreachable
            // A refusal is a failure with Life's words, never "not found": the tap still opens the card, and nothing is
            // answered.
            case .refused(let why), .invalidArguments(let why): return .failed(why)
            default: return .failed(MCPError.of(error).readReason)
            }
        }
    }

    /// The card a notification names, as the Life paired now has it (`lookup`): nil when absent, mismatched, or unread.
    /// The one door to a notification's card: opening it, and every answer from it, Send included.
    @preconcurrency
    public static func card(
        pushId: String, kept: String?, life: String?, client: String? = nil,
        pairedWith paired: PairingTarget?,
        readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> RequestForOwner? {
        if case .found(let requestForOwner) = await lookup(
            pushId: pushId, kept: kept, life: life, client: client, pairedWith: paired, readPush: readPush)
        {
            return requestForOwner
        }
        return nil
    }

    /// Read only from the pairing at arrival. Use that read's origin and badge. Pushes carry no count. The badge
    /// comes back even when the card is gone (answered elsewhere before its push landed): nil only when unread.
    @preconcurrency
    public static func read(
        pushId: String, pairedWith paired: PairingTarget?, readPush: @Sendable (PairingTarget) async throws -> String
    ) async -> (card: OwnerRequestNotification?, life: URL, badge: Int?)? {
        guard let paired, let reply = try? await readPush(paired) else { return nil }
        return (of(pushId: pushId, in: reply), paired.origin, PendingOwnerRequests.badge(in: reply))
    }

}
