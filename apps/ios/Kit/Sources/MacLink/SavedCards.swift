import Foundation
import LocalAuthentication
import Security

/// One card saved on this phone: what he may see of it. Never its number, name or code.
public struct SavedCard: Identifiable, Hashable, Sendable {
    public let face: PaymentCard.Face
    /// The Keychain's own handle on the item, so a read or delete reaches this one item alone.
    public let ref: Data
    public var id: PaymentCard.Face { face }
}

/// Payment cards in his phone's Keychain (his "cards in the vault too" of 31 Dec 2026), kept as `SavedLogins` keeps
/// logins: this device only, behind Face ID or the passcode on every read. Listing reads attributes only.
@preconcurrency @MainActor public final class SavedCards {
    /// What Face ID guards.
    private struct Secret: Codable {
        let number: String
        let holder: String
        let code: String?
    }

    nonisolated private let items: any SavedLoginItems
    private let hasPasscode: () -> Bool
    nonisolated private static let service = "life.payment-card"

    public init(
        items: any SavedLoginItems = SystemSavedLoginItems(),
        hasPasscode: @escaping () -> Bool = {
            LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        }
    ) {
        (self.items, self.hasPasscode) = (items, hasPasscode)
    }

    /// Every saved card, from attributes alone: no Face ID.
    public func list() -> [SavedCard] {
        let (status, result) = items.copyMatching(Self.listQuery)
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let account = row[kSecAttrAccount as String] as? String, let face = Self.face(account),
                let ref = row[kSecValuePersistentRef as String] as? Data
            else { return nil }
            return SavedCard(face: face, ref: ref)
        }
        .sorted { ($0.face.brand, $0.face.lastFour) < ($1.face.brand, $1.face.lastFour) }
    }

    /// Saves `cards`; one already here stays as it is. Adding asks for no Face ID, as with logins.
    public func add(_ cards: [PaymentCard]) -> ImportBatchResult {
        guard hasPasscode() else { return ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: cards.count) }
        var held = Set(list().map(\.face))
        var (saved, skipped, failed) = (0, 0, 0)
        for card in cards {
            guard held.insert(card.face).inserted else {
                skipped += 1
                continue
            }
            if let item = Self.newItem(card), items.add(item) == errSecSuccess { saved += 1 } else { failed += 1 }
        }
        return ImportBatchResult(saved: saved, updated: 0, skipped: skipped, failed: failed)
    }

    /// One card whole, after Face ID or the passcode; nil if he cancels or it has expired since.
    public func card(_ saved: SavedCard, reason: String, now: Date) async -> PaymentCard? {
        guard let data = await Self.read(items, ref: saved.ref, reason: reason) else { return nil }
        do {
            let secret = try JSONDecoder().decode(Secret.self, from: data)
            return PaymentCard(
                number: secret.number, holder: secret.holder, expiry: saved.face.expiry, code: secret.code, now: now)
        } catch { return nil }
    }

    /// Off the main thread: the read waits on Face ID.
    @concurrent nonisolated private static func read(_ items: any SavedLoginItems, ref: Data, reason: String) async
        -> Data?
    {
        let context = LAContext()
        context.localizedReason = reason
        let (status, result) = items.copyMatching([
            kSecClass as String: kSecClassGenericPassword,
            kSecValuePersistentRef as String: ref,
            kSecUseAuthenticationContext as String: context,
            kSecReturnData as String: true,
        ])
        return status == errSecSuccess ? result as? Data : nil
    }

    @discardableResult
    public func delete(_ card: SavedCard) -> Bool {
        items.delete([kSecClass as String: kSecClassGenericPassword, kSecValuePersistentRef as String: card.ref])
            == errSecSuccess
    }

    // MARK: Items

    nonisolated static var listQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
            kSecReturnPersistentRef as String: true,
        ]
    }

    /// Nil when the access control can't be made: never an item without it.
    nonisolated private static func newItem(_ card: PaymentCard) -> [String: Any]? {
        guard let access = SavedLogins.accessControl() else { return nil }
        let secret: Data
        do {
            secret = try JSONEncoder().encode(Secret(number: card.number, holder: card.holder, code: card.code))
        } catch { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account(card.face),
            kSecValueData as String: secret,
            kSecAttrAccessControl as String: access,
        ]
    }

    /// The face in the item's account, `Visa|4242|2031-04`: the Keychain itself then refuses a second one.
    nonisolated private static func account(_ face: PaymentCard.Face) -> String {
        "\(face.brand)|\(face.lastFour)|\(face.expiry.text)"
    }

    nonisolated private static func face(_ account: String) -> PaymentCard.Face? {
        let parts = account.split(separator: "|").map(String.init)
        guard parts.count == 3, let expiry = PaymentCard.Expiry(text: parts[2]) else { return nil }
        return PaymentCard.Face(brand: parts[0], lastFour: parts[1], expiry: expiry)
    }
}
