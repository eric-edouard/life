import CryptoKit
import Foundation
import LifeWire
import MacLink

enum VaultSyncError: Error {
    case key, corrupt, local, stale, authentication, offline, unconfirmed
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

struct VaultItemsKey {
    private let key: SymmetricKey

    init() { key = SymmetricKey(size: .bits256) }

    init(_ text: String) throws {
        let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard text.utf8.count == 43, let data = Data(base64Encoded: base64 + "="), data.count == 32 else {
            throw VaultSyncError.key
        }
        key = SymmetricKey(data: data)
        guard recovery == text else { throw VaultSyncError.key }
    }

    var recovery: String {
        key.withUnsafeBytes { Data($0).base64EncodedString() }
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    var vault: String {
        HMAC<SHA256>.authenticationCode(for: Data("life-items-id-v1".utf8), using: key)
            .map { String(format: "%02x", $0) }.joined()
    }

    private func aad(_ id: String) -> Data { Data("life-items-v1/\(id)".utf8) }

    func seal(_ item: VaultItem) throws -> CodeSaves.Record {
        let id = SymmetricKey(size: .bits128).withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
        let clear = try JSONEncoder().encode(item.payload)
        guard clear.count <= 65536 - 28, try item.payload.validated() == item,
            let sealed = try AES.GCM.seal(clear, using: key, authenticating: aad(id)).combined
        else { throw VaultSyncError.local }
        return .init(id: id, sealed: sealed)
    }

    func open(_ host: CodeSaves?) throws -> [(id: String, item: VaultItem)] {
        guard let host else { return [] }
        guard host.vault == vault else { throw VaultSyncError.key }
        let ids = host.records.map(\.id) + host.deleted
        guard Set(ids).count == ids.count, ids.allSatisfy({ $0.wholeMatch(of: /[0-9a-f]{32}/) != nil }) else {
            throw VaultSyncError.corrupt
        }
        var removed = Set(host.deleted)
        return try host.records.compactMap { record in
            guard (28...65536).contains(record.sealed.count) else { throw VaultSyncError.corrupt }
            let clear = try AES.GCM.open(
                AES.GCM.SealedBox(combined: record.sealed), using: key, authenticating: aad(record.id))
            let item = try JSONDecoder().decode(VaultItem.Payload.self, from: clear).validated()
            if case .deleted(let previous) = item {
                guard removed.remove(previous) != nil else { throw VaultSyncError.corrupt }
                return nil
            }
            return (record.id, item)
        }
    }
}
