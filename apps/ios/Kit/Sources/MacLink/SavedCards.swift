import Foundation
import LocalAuthentication
import Security

/// One card saved on this phone: what he may see of it. Never its number, name or code.
public struct SavedCard: Identifiable, Hashable, Sendable {
    public let face: PaymentCard.Face
    /// The Keychain's own handle on the item, so a read or delete reaches this one item alone.
    public let ref: Data
    public var id: Data { ref }
    public let position: Int

    public init(face: PaymentCard.Face, ref: Data, position: Int) {
        (self.face, self.ref, self.position) = (face, ref, position)
    }

    /// Active cards first (in saved order), then expired cards.
    public static func ordered(_ cards: [SavedCard], now: Date) -> [SavedCard] {
        let active = cards.filter { !$0.face.expiry.isPast(now) }
        let expired = cards.filter { $0.face.expiry.isPast(now) }
        return active + expired
    }

    /// Presentation-time labels: "Visa ending 4242", adding ", card 1" / ", card 2" whenever two or more cards share
    /// `(brand, lastFour)` regardless of expiry.
    public static func displayNames(for cards: [SavedCard]) -> [Data: String] {
        var counts: [String: Int] = [:]
        for card in cards {
            counts["\(card.face.brand)|\(card.face.lastFour)", default: 0] += 1
        }
        var seen: [String: Int] = [:]
        var names: [Data: String] = [:]
        for card in cards {
            let key = "\(card.face.brand)|\(card.face.lastFour)"
            let base = "\(card.face.brand) ending \(card.face.lastFour)"
            if (counts[key] ?? 0) > 1 {
                let ordinal = (seen[key] ?? 0) + 1
                seen[key] = ordinal
                names[card.ref] = "\(base), card \(ordinal)"
            } else {
                names[card.ref] = base
            }
        }
        return names
    }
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
        hasPasscode: @escaping () -> Bool = { SavedLogins.deviceHasPasscode() }
    ) {
        (self.items, self.hasPasscode) = (items, hasPasscode)
    }

    /// Every saved card, from attributes alone: no Face ID.
    public func list() -> [SavedCard] { available() ?? [] }

    /// Off-main metadata query for `VaultSummary` and pages: attributes alone, never prompts Face ID.
    @concurrent nonisolated public func readAvailableMetadata(requireComplete: Bool = false) async -> [SavedCard]? {
        Self.parseAvailable(items, requireComplete: requireComplete)
    }

    public func available(requireComplete: Bool = false) -> [SavedCard]? {
        Self.parseAvailable(items, requireComplete: requireComplete)
    }

    nonisolated private static func parseAvailable(
        _ items: any SavedLoginItems, requireComplete: Bool
    ) -> [SavedCard]? {
        let (status, result) = items.copyMatching(Self.listQuery)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return nil }
        let parsed: [SavedCard] = rows.compactMap { row in
            guard let account = row[kSecAttrAccount as String] as? String, let face = Self.face(account),
                let ref = row[kSecValuePersistentRef as String] as? Data
            else { return nil }
            return SavedCard(
                face: face, ref: ref, position: Int(account.split(separator: "|").last.map(String.init) ?? "") ?? 1)
        }
        .sorted { ($0.face == $1.face) ? $0.position < $1.position : Self.account($0.face) < Self.account($1.face) }
        guard !requireComplete || (parsed.count == rows.count && Set(parsed.map(\.ref)).count == parsed.count)
        else { return nil }
        return parsed
    }

    /// Only an authenticated comparison can tell if matching labels are the same card.
    /// `settled` hears the place in `cards` of each one now held here, written or already there.
    public func add(_ cards: [PaymentCard], settled: (Int) -> Void = { _ in }) async -> ImportBatchResult {
        func failure(_ refusal: VaultRefusal? = nil) -> ImportBatchResult {
            ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: cards.count, refusal: refusal)
        }
        guard !cards.isEmpty else { return failure() }
        guard hasPasscode() else { return failure(.noPasscode) }
        guard let held = available() else { return failure() }
        var seen: [PaymentCard.Face: Set<String>] = [:]
        var positions: [PaymentCard.Face: Int] = [:]
        for saved in held where cards.contains(where: { $0.face == saved.face }) {
            var refusal: VaultRefusal?
            guard
                let existing = await card(
                    saved, reason: "Check for a matching card", now: Date(), refused: { refusal = $0 })
            else { return failure(refusal) }
            seen[saved.face, default: []].insert(existing.number)
            positions[saved.face] = max(positions[saved.face] ?? 0, saved.position)
        }
        guard available() == held else { return failure() }
        var (saved, skipped, failed) = (0, 0, 0)
        for (place, card) in cards.enumerated() {
            guard seen[card.face, default: []].insert(card.number).inserted else {
                skipped += 1
                settled(place)
                continue
            }
            positions[card.face, default: 0] += 1
            if let item = Self.newItem(card, position: positions[card.face] ?? 1), items.add(item) == errSecSuccess {
                saved += 1
                settled(place)
            } else {
                failed += 1
            }
        }
        return ImportBatchResult(saved: saved, updated: 0, skipped: skipped, failed: failed)
    }

    /// One card whole, after Face ID or the passcode; nil if he cancels, it can't be read or it has expired since.
    /// `refused` hears why, when known.
    public func card(
        _ saved: SavedCard, reason: String, now: Date, context: LAContext? = nil,
        refused: (VaultRefusal) -> Void = { _ in }
    ) async -> PaymentCard? {
        let status: OSStatus
        let bytes: Data?
        if let context {
            (status, bytes) = Self.read(items, ref: saved.ref, reason: reason, context: context)
        } else {
            (status, bytes) = await Self.promptAndRead(items, ref: saved.ref, reason: reason)
        }
        if status == errSecUserCanceled { refused(.cancelled) }
        guard let data = bytes else { return nil }
        do {
            let secret = try JSONDecoder().decode(Secret.self, from: data)
            return PaymentCard(
                number: secret.number, holder: secret.holder, expiry: saved.face.expiry, code: secret.code, now: now)
        } catch { return nil }
    }

    /// Off the main thread: the read waits on Face ID.
    @concurrent nonisolated private static func promptAndRead(
        _ items: any SavedLoginItems, ref: Data, reason: String
    ) async -> (OSStatus, Data?) {
        read(items, ref: ref, reason: reason, context: nil)
    }

    nonisolated private static func read(
        _ items: any SavedLoginItems, ref: Data, reason: String, context: LAContext?
    ) -> (OSStatus, Data?) {
        let auth = context ?? LAContext()
        if context == nil { auth.localizedReason = reason }
        let (status, result) = items.copyMatching([
            kSecClass as String: kSecClassGenericPassword,
            kSecValuePersistentRef as String: ref,
            kSecUseAuthenticationContext as String: auth,
            kSecReturnData as String: true,
        ])
        return (status, status == errSecSuccess ? result as? Data : nil)
    }

    /// A matching face alone never identifies a card. Check the protected number and the reviewed details too.
    public func saveFromSync(
        _ card: PaymentCard, replacing old: (ref: Data, card: PaymentCard)?, context: LAContext
    ) -> Bool {
        guard hasPasscode(), !card.expiry.isPast(Date()), let held = available(requireComplete: true) else {
            return false
        }
        var position = 1
        var replacement: [String: Any]?
        for saved in held where saved.face == card.face {
            position = max(position, saved.position + 1)
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword, kSecValuePersistentRef as String: saved.ref,
                kSecUseAuthenticationContext as String: context,
            ]
            let (status, result) = items.copyMatching(query.merging([kSecReturnData as String: true]) { $1 })
            guard status == errSecSuccess, let data = result as? Data else { return false }
            let secret: Secret
            do { secret = try JSONDecoder().decode(Secret.self, from: data) } catch { return false }
            guard secret.number == card.number else { continue }
            guard let old, saved.ref == old.ref, old.card.number == secret.number,
                old.card.face == saved.face, old.card.holder.utf8.elementsEqual(secret.holder.utf8),
                old.card.code == secret.code
            else { return false }
            replacement = query
        }
        guard let item = Self.newItem(card, position: position) else { return false }
        if let replacement, let secret = item[kSecValueData as String] {
            return items.update(replacement, with: [kSecValueData as String: secret]) == errSecSuccess
        }
        return old == nil && items.add(item) == errSecSuccess
    }

    @discardableResult
    public func delete(_ card: SavedCard) -> Bool {
        items.delete([kSecClass as String: kSecClassGenericPassword, kSecValuePersistentRef as String: card.ref])
            == errSecSuccess
    }

    // MARK: Items

    nonisolated static var listQuery: [String: Any] {
        // Status and fill-bar reads run without user interaction. Only an explicit card read can prompt.
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecUseAuthenticationContext as String: context,
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
            kSecReturnPersistentRef as String: true,
        ]
    }

    /// Nil when the access control can't be made: never an item without it.
    nonisolated private static func newItem(_ card: PaymentCard, position: Int) -> [String: Any]? {
        guard let access = SavedLogins.accessControl() else { return nil }
        let secret: Data
        do {
            secret = try JSONEncoder().encode(Secret(number: card.number, holder: card.holder, code: card.code))
        } catch { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account(card.face) + (position == 1 ? "" : "|\(position)"),
            kSecValueData as String: secret,
            kSecAttrAccessControl as String: access,
        ]
    }

    /// The face in the item's account, `Visa|4242|2031-04`: with an ordinal for matching labels.
    nonisolated private static func account(_ face: PaymentCard.Face) -> String {
        "\(face.brand)|\(face.lastFour)|\(face.expiry.text)"
    }

    nonisolated private static func face(_ account: String) -> PaymentCard.Face? {
        let parts = account.split(separator: "|").map(String.init)
        guard parts.count == 3 || parts.count == 4, let expiry = PaymentCard.Expiry(text: parts[2]) else { return nil }
        return PaymentCard.Face(brand: parts[0], lastFour: parts[1], expiry: expiry)
    }
}
