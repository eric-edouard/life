import CryptoKit
import Foundation
import LifeWire

struct VaultRecovery: Sendable {
    struct Record: Sendable {
        let id: String
        let sealed: Data
    }

    private struct Payload: Codable {
        let id: MessageRef
        let chat: ChatRef
        let at: Int64
        let edit: Int64?
        let versions: Int?
        let kind: VaultMessage.Kind
        let value: String
        let verified: Int64
    }

    private let key: SymmetricKey
    init() { key = SymmetricKey(size: .bits256) }

    init(code: String) throws {
        guard code.utf8.count == 43,
            let bytes = Data(
                base64Encoded: code.replacingOccurrences(of: "-", with: "+")
                    .replacingOccurrences(of: "_", with: "/") + "="), bytes.count == 32
        else { throw VaultFailure.unavailable }
        key = SymmetricKey(data: bytes)
        guard self.code == code else { throw VaultFailure.unavailable }
    }

    var identity: String {
        HMAC<SHA256>.authenticationCode(for: Data("life-vault-id-v1".utf8), using: key)
            .map { String(format: "%02x", $0) }.joined()
    }

    var code: String {
        key.withUnsafeBytes { Data($0).base64EncodedString() }
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func context(_ id: String) throws -> Data {
        guard id.wholeMatch(of: /[0-9a-f]{32}/) != nil else { throw VaultFailure.stale }
        return Data("life-vault-v1/\(id)".utf8)
    }

    func seal(_ message: VaultMessage, verified: Date) throws -> Record {
        guard let value = message.value, !value.isEmpty,
            message.kind != .keyReference, message.kind != .phraseReference
        else { throw VaultFailure.stale }
        func millis(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }
        let payload = Payload(
            id: message.id, chat: message.chat, at: millis(message.at), edit: message.edit.map(millis),
            versions: message.versions, kind: message.kind, value: value, verified: millis(verified))
        let id = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        let data = try JSONEncoder().encode(payload)
        guard data.count <= 65536 - 28,
            let sealed = try AES.GCM.seal(data, using: key, authenticating: context(id)).combined
        else { throw VaultFailure.unavailable }
        return Record(id: id, sealed: sealed)
    }

    func restore(_ record: Record) throws -> (message: VaultMessage, verified: Date) {
        do {
            guard record.sealed.count <= 65536 else { throw VaultFailure.stale }
            let data = try AES.GCM.open(
                AES.GCM.SealedBox(combined: record.sealed), using: key, authenticating: context(record.id))
            let p = try JSONDecoder().decode(Payload.self, from: data)
            // Recognition can change and counts combining characters differently on Android.
            guard p.id.source == p.chat.source, !p.value.isEmpty,
                p.kind != .keyReference, p.kind != .phraseReference
            else { throw VaultFailure.stale }
            func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }
            return (
                VaultMessage(
                    id: p.id, chat: p.chat, at: date(p.at), edit: p.edit.map(date), versions: p.versions,
                    kind: p.kind, value: p.value), date(p.verified)
            )
        } catch { throw VaultFailure.unavailable }
    }
}
