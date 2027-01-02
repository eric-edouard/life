import CryptoKit
import Foundation
import LifeWire
import LocalAuthentication
import MacLink
import Security

/// Definite refusal from the computer or client size cap when encrypted Vault copies exceed the storage limit (HTTP 413).
public struct VaultSyncPayloadTooLarge: Error, Equatable, Sendable {
    public init() {}
}

enum VaultSyncError: Error, Equatable {
    case key, corrupt, local, stale, authentication, offline, unconfirmed, full
}

/// Plaintext lives only during the foreground review. Identity is independent of the masked card label.
enum VaultItem: Equatable, CustomStringConvertible {
    case login(ImportCandidate)
    case card(PaymentCard)
    case deleted(String)

    enum Identity: Hashable {
        case login(SavedLogins.Origin, String)
        case card(String, PaymentCard.Expiry)
        case deleted(String)
    }

    var description: String { "Vault item" }

    var identity: Identity {
        switch self {
        case .login(let login): .login(login.origin, login.account)
        case .card(let card): .card(card.number, card.expiry)
        case .deleted(let previous): .deleted(previous)
        }
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        guard lhs.identity == rhs.identity else { return false }
        switch (lhs, rhs) {
        case (.login(let a), .login(let b)):
            return a.account.utf8.elementsEqual(b.account.utf8) && a.password.utf8.elementsEqual(b.password.utf8)
        case (.card(let a), .card(let b)):
            return a.holder.utf8.elementsEqual(b.holder.utf8) && a.code == b.code
        case (.deleted, .deleted): return true
        default: return false
        }
    }

    struct Payload: Codable {
        enum Kind: String, Codable { case login, card, deleted }
        let kind: Kind
        var site: String?
        var account: String?
        var password: String?
        var number: String?
        var holder: String?
        var month: Int?
        var year: Int?
        var code: String?
        var previous: String?

        func validated() throws -> VaultItem {
            switch kind {
            case .login:
                guard let site, let origin = SavedLogins.Origin(URL(string: "https://\(site)")),
                    origin.text == site, (1...65535).contains(origin.port ?? 443),
                    let account, !account.isEmpty, account == account.trimmingCharacters(in: .whitespacesAndNewlines),
                    let password, !password.isEmpty, number == nil, holder == nil, month == nil, year == nil,
                    code == nil, previous == nil
                else { throw VaultSyncError.corrupt }
                return .login(.init(origin: origin, account: account, password: password))
            case .card:
                guard let number, let holder, let month, let year,
                    let expiry = PaymentCard.Expiry(year: year, month: month),
                    let card = PaymentCard(
                        number: number, holder: holder, expiry: expiry, code: code, now: Date(timeIntervalSince1970: 0)),
                    card.number == number, card.holder == holder, card.code == code,
                    site == nil, account == nil, password == nil, previous == nil
                else { throw VaultSyncError.corrupt }
                return .card(card)
            case .deleted:
                guard let previous, site == nil, account == nil, password == nil, number == nil, holder == nil,
                    month == nil, year == nil, code == nil
                else { throw VaultSyncError.corrupt }
                return .deleted(previous)
            }
        }
    }

    var payload: Payload {
        switch self {
        case .login(let login):
            Payload(kind: .login, site: login.origin.text, account: login.account, password: login.password)
        case .card(let card):
            Payload(
                kind: .card, number: card.number, holder: card.holder, month: card.expiry.month,
                year: card.expiry.year, code: card.code)
        case .deleted(let id): Payload(kind: .deleted, previous: id)
        }
    }
}

struct VaultItemsKey: Sendable {
    enum Version: Sendable, Equatable { case v1, v2 }

    let version: Version
    private let rawKey: SymmetricKey
    private let encryptionKey: SymmetricKey
    let vault: String

    init(version: Version = .v2) {
        self.init(version: version, rawKey: SymmetricKey(size: .bits256))
    }

    init(version: Version, data: Data) throws {
        guard data.count == 32 else { throw VaultSyncError.key }
        self.init(version: version, rawKey: SymmetricKey(data: data))
    }

    private init(version: Version, rawKey: SymmetricKey) {
        self.version = version
        self.rawKey = rawKey
        switch version {
        case .v1:
            self.encryptionKey = rawKey
            self.vault = HMAC<SHA256>.authenticationCode(for: Data("life-items-id-v1".utf8), using: rawKey)
                .map { String(format: "%02x", $0) }.joined()
        case .v2:
            let salt = Data("life-items-v2".utf8)
            let idKey = HKDF<SHA256>.deriveKey(
                inputKeyMaterial: rawKey, salt: salt, info: Data("id".utf8), outputByteCount: 32)
            self.encryptionKey = HKDF<SHA256>.deriveKey(
                inputKeyMaterial: rawKey, salt: salt, info: Data("encryption".utf8), outputByteCount: 32)
            self.vault = idKey.withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
        }
    }

    /// Canonicalizes pasted or typed recovery keys: trims surrounding whitespace, and normalizes whitespace/newline-
    /// separated `LV2.` + six 8-character groups into canonical dot-separated form. `v1` keys trim surrounding
    /// whitespace only. Nothing else is corrected.
    static func normalize(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("LV2.") else { return trimmed }
        let body = String(trimmed.dropFirst(4))
        let parts = body.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }
        if parts.count > 1 {
            let groups = parts.flatMap { $0.split(separator: ".", omittingEmptySubsequences: false).map(String.init) }
                .filter { !$0.isEmpty }
            if groups.count == 6, groups.allSatisfy({ $0.utf8.count == 8 }) {
                return "LV2." + groups.joined(separator: ".")
            }
        }
        let stripped = body.trimmingCharacters(in: .whitespacesAndNewlines)
        if stripped != body {
            let dotGroups = stripped.split(separator: ".", omittingEmptySubsequences: false)
            if dotGroups.count == 6, dotGroups.allSatisfy({ $0.utf8.count == 8 }) {
                return "LV2." + stripped
            }
        }
        return trimmed
    }

    init(_ raw: String) throws {
        let text = Self.normalize(raw)
        if text.hasPrefix("LV2.") {
            let body = text.dropFirst(4)
            let groups = body.split(separator: ".", omittingEmptySubsequences: false)
            guard groups.count == 6, groups.allSatisfy({ $0.utf8.count == 8 }) else {
                throw VaultSyncError.key
            }
            let joined = groups.joined()
            guard let decoded = Self.decodeBase64URL(joined, expectedBytes: 36) else {
                throw VaultSyncError.key
            }
            let keyBytes = decoded.prefix(32)
            let checksum = decoded.suffix(4)
            guard SHA256.hash(data: keyBytes).prefix(4).elementsEqual(checksum) else {
                throw VaultSyncError.key
            }
            self.init(version: .v2, rawKey: SymmetricKey(data: keyBytes))
            guard recovery == text else { throw VaultSyncError.key }
        } else {
            guard text.utf8.count == 43, let data = Self.decodeBase64URL(text, expectedBytes: 32) else {
                throw VaultSyncError.key
            }
            self.init(version: .v1, rawKey: SymmetricKey(data: data))
            guard recovery == text else { throw VaultSyncError.key }
        }
    }

    var recovery: String {
        let keyData = rawKey.withUnsafeBytes { Data($0) }
        switch version {
        case .v1:
            return Self.encodeBase64URL(keyData)
        case .v2:
            let checksum = Data(SHA256.hash(data: keyData).prefix(4))
            let encoded = Self.encodeBase64URL(keyData + checksum)
            var groups: [Substring] = []
            var start = encoded.startIndex
            while start < encoded.endIndex {
                let end = encoded.index(start, offsetBy: 8, limitedBy: encoded.endIndex) ?? encoded.endIndex
                groups.append(encoded[start..<end])
                start = end
            }
            return "LV2." + groups.joined(separator: ".")
        }
    }

    private func aad(_ id: String) -> Data {
        switch version {
        case .v1: Data("life-items-v1/\(id)".utf8)
        case .v2: Data("life-items-v2/\(id)".utf8)
        }
    }

    func seal(_ item: VaultItem, id: String? = nil, nonce: AES.GCM.Nonce? = nil) throws -> CodeSaves.Record {
        let recordID =
            id ?? SymmetricKey(size: .bits128).withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
        guard recordID.wholeMatch(of: /[0-9a-f]{32}/) != nil else { throw VaultSyncError.local }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let clear = try encoder.encode(item.payload)
        guard clear.count <= 65536 - 28, try item.payload.validated() == item,
            let sealed = try AES.GCM.seal(
                clear, using: encryptionKey, nonce: nonce, authenticating: aad(recordID)
            ).combined
        else { throw VaultSyncError.local }
        return .init(id: recordID, sealed: sealed)
    }

    /// Authenticates and validates every record including deletion markers, returning live records with their original ciphertext.
    func open(_ host: CodeSaves?) throws -> [(record: CodeSaves.Record, item: VaultItem)] {
        guard let host else { return [] }
        guard host.vault == vault else { throw VaultSyncError.key }
        let ids = host.records.map(\.id) + host.deleted
        guard Set(ids).count == ids.count, ids.allSatisfy({ $0.wholeMatch(of: /[0-9a-f]{32}/) != nil }) else {
            throw VaultSyncError.corrupt
        }
        let removed = Set(host.deleted)
        return try host.records.compactMap { record in
            guard (28...65536).contains(record.sealed.count) else { throw VaultSyncError.corrupt }
            let clear = try AES.GCM.open(
                AES.GCM.SealedBox(combined: record.sealed), using: encryptionKey, authenticating: aad(record.id))
            let item = try JSONDecoder().decode(VaultItem.Payload.self, from: clear).validated()
            if case .deleted(let previous) = item {
                guard removed.contains(previous) else { throw VaultSyncError.corrupt }
                return nil
            }
            return (record, item)
        }
    }

    private static func encodeBase64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func decodeBase64URL(_ text: String, expectedBytes: Int) -> Data? {
        guard
            text.utf8.allSatisfy({
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
            })
        else { return nil }
        let remainder = text.utf8.count % 4
        guard remainder != 1 else { return nil }
        let padding = remainder == 0 ? "" : String(repeating: "=", count: 4 - remainder)
        let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + padding
        guard let data = Data(base64Encoded: base64), data.count == expectedBytes,
            encodeBase64URL(data) == text
        else { return nil }
        return data
    }
}

/// Optional device-authenticated retention of a Vault sync recovery key, scoped to one pairing and vault ID.
@preconcurrency @MainActor public final class VaultSyncKeyStore {
    enum ReadResult: Sendable {
        case read(VaultItemsKey)
        case cancelled
        case gone
    }

    nonisolated static let service = "life.vault-sync-key"

    nonisolated private let items: any SavedLoginItems
    private let hasBiometry: () -> Bool
    private let faces: @Sendable () -> Data?

    @preconcurrency public init(
        items: any SavedLoginItems = SystemSavedLoginItems(),
        hasBiometry: @escaping () -> Bool = {
            LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        },
        faces: @escaping @Sendable () -> Data? = MacPassword.enrolledFaces
    ) {
        (self.items, self.hasBiometry, self.faces) = (items, hasBiometry, faces)
    }

    public var canRemember: Bool { hasBiometry() }

    static func account(for target: PairingTarget, vault: String) -> String {
        "\(pairingPrefix(for: target))\(vault)"
    }

    private static func pairingPrefix(for target: PairingTarget) -> String {
        "\(target.origin.absoluteString)|\(target.clientID ?? "")|"
    }

    func presence(for target: PairingTarget, vault: String) -> Bool? {
        guard let accounts = accounts() else { return nil }
        return accounts.contains(Self.account(for: target, vault: vault))
    }

    func save(_ key: VaultItemsKey, for target: PairingTarget) -> Bool {
        guard hasBiometry(),
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
        else { return false }
        let account = Self.account(for: target, vault: key.vault)
        let data = Data(key.recovery.utf8)
        let query = Self.itemQuery(account)
        let faceDigest = faces()
        var item = query.merging([
            kSecValueData as String: data,
            kSecAttrAccessControl as String: access,
            kSecAttrSynchronizable as String: false,
        ]) { $1 }
        if let faceDigest { item[kSecAttrGeneric as String] = faceDigest }
        _ = items.delete(query)
        return items.add(item) == errSecSuccess
    }

    func read(for target: PairingTarget, vault: String, reason: String) async -> ReadResult {
        let account = Self.account(for: target, vault: vault)
        return await Self.readOffMain(items, account: account, reason: reason, faces: faces)
    }

    @discardableResult
    func forget(for target: PairingTarget, vault: String) -> Bool {
        let status = items.delete(Self.itemQuery(Self.account(for: target, vault: vault)))
        return status == errSecSuccess || status == errSecItemNotFound
    }

    @discardableResult
    public func forget(for target: PairingTarget) -> Bool {
        guard let rows = accounts() else { return false }
        let prefix = Self.pairingPrefix(for: target)
        var removed = true
        for account in rows where account.hasPrefix(prefix) {
            let status = items.delete(Self.itemQuery(account))
            if status != errSecSuccess && status != errSecItemNotFound { removed = false }
        }
        return removed
    }

    @discardableResult
    public func clearAll() -> Bool {
        let status = items.delete([
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
        ])
        return status == errSecSuccess || status == errSecItemNotFound
    }

    private func accounts() -> [String]? {
        let (status, result) = items.copyMatching(Self.listQuery)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return nil }
        return rows.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    @concurrent nonisolated private static func readOffMain(
        _ items: any SavedLoginItems, account: String, reason: String, faces: @Sendable () -> Data?
    ) async -> ReadResult {
        let context = LAContext()
        context.localizedReason = reason
        let query = itemQuery(account).merging([
            kSecReturnData as String: true,
            kSecUseAuthenticationContext as String: context,
        ]) { $1 }
        let (status, result) = items.copyMatching(query)
        if status == errSecAuthFailed, !isEnrolledAnew(items, account: account, faces: faces()) {
            return .cancelled
        }
        if status == errSecItemNotFound || status == errSecAuthFailed {
            _ = items.delete(itemQuery(account))
            return .gone
        }
        guard status == errSecSuccess, let data = result as? Data,
            let text = String(bytes: data, encoding: .utf8),
            let key = try? VaultItemsKey(text)
        else {
            if status == errSecSuccess { _ = items.delete(itemQuery(account)); return .gone }
            return .cancelled
        }
        return .read(key)
    }

    nonisolated private static func isEnrolledAnew(
        _ items: any SavedLoginItems, account: String, faces: Data?
    ) -> Bool {
        let rows = items.copyMatching(listQuery).1 as? [[String: Any]] ?? []
        let kept = rows.first { $0[kSecAttrAccount as String] as? String == account }
        guard let faces, let then = kept?[kSecAttrGeneric as String] as? Data else { return false }
        return then != faces
    }

    nonisolated static func itemQuery(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    nonisolated static var listQuery: [String: Any] {
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecUseAuthenticationContext as String: context,
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
        ]
    }
}

/// Opt-in iCloud Keychain sync for a Vault sync recovery key, keyed by vault ID so a new Apple device can find it.
/// Off by default; reads are `internal` so callers must go through `VaultSync`'s device-authentication gate.
public struct VaultCloudKeyStore: Sendable {
    enum ReadResult: Sendable {
        case read(VaultItemsKey)
        case gone
    }

    static let service = "life.vault-sync-key-cloud"

    private let items: any SavedLoginItems

    public init(items: any SavedLoginItems = SystemSavedLoginItems()) {
        self.items = items
    }

    func presence(for vault: String) -> Bool? {
        let (status, result) = items.copyMatching(Self.listQuery)
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { return nil }
        return rows.contains { ($0[kSecAttrAccount as String] as? String) == vault }
    }

    func save(_ key: VaultItemsKey) -> Bool {
        let query = Self.itemQuery(key.vault)
        let item = query.merging([
            kSecValueData as String: Data(key.recovery.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            kSecAttrLabel as String: "Life Vault recovery key",
        ]) { $1 }
        _ = items.delete(query)
        return items.add(item) == errSecSuccess
    }

    func read(for vault: String) -> ReadResult {
        let query = Self.itemQuery(vault).merging([
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]) { $1 }
        let (status, result) = items.copyMatching(query)
        guard status == errSecSuccess else { return .gone }
        guard let data = result as? Data, let text = String(bytes: data, encoding: .utf8) else {
            _ = items.delete(Self.itemQuery(vault))
            return .gone
        }
        do {
            let key = try VaultItemsKey(text)
            guard key.vault == vault else {
                _ = items.delete(Self.itemQuery(vault))
                return .gone
            }
            return .read(key)
        } catch {
            _ = items.delete(Self.itemQuery(vault))
            return .gone
        }
    }

    @discardableResult
    func forget(vault: String) -> Bool {
        let status = items.delete(Self.itemQuery(vault))
        return status == errSecSuccess || status == errSecItemNotFound
    }

    static func itemQuery(_ vault: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: vault,
            kSecAttrSynchronizable as String: true,
        ]
    }

    static var listQuery: [String: Any] {
        let context = LAContext()
        context.interactionNotAllowed = true
        return [
            kSecUseAuthenticationContext as String: context,
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
        ]
    }
}
