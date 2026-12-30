import Foundation
import LifeWire

struct VaultMessage: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        case password, wifi, token, door, gate
        case phraseReference = "phrase_reference"
        case keyReference = "key_reference"
        case phraseCopy = "phrase_copy"
        case keyCopy = "key_copy"
        var isCopy: Bool { self == .phraseCopy || self == .keyCopy }
    }
    let id: MessageRef
    let chat: ChatRef
    let at: Date
    let edit: Date?
    let versions: Int?
    let kind: Kind
    let value: String?

    static func read(_ message: ChatMessage, in page: ChatPage, explicit: Bool = false) -> Self? {
        guard !page.chat.marks.hiddenInLife, page.chat.personNotify?.hiddenInLife != true,
            page.chat.ref == message.chat || page.chat.merged?.contains(where: { $0.ref == message.chat }) == true,
            message.chat.source == message.id.source, message.cut == false, message.kind == .text, !message.hidden,
            message.deleted == nil, message.unavailable == nil, message.files.isEmpty,
            let (kind, value) = assignment(message.text, explicit: explicit)
        else { return nil }
        return Self(
            id: message.id, chat: message.chat, at: message.at, edit: message.edited?.at,
            versions: message.edited?.versions, kind: kind, value: value)
    }

    static func assignment(_ text: String, explicit: Bool = false) -> (Kind, String?)? {
        guard text.utf8.count <= 8192, text.rangeOfCharacter(from: .controlCharacters) == nil,
            let separator = text.firstIndex(where: { $0 == ":" || $0 == "=" })
        else {
            return nil
        }
        let label = text[..<separator].trimmingCharacters(in: .whitespaces).lowercased()
        let value = text[text.index(after: separator)...].trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty else { return nil }
        switch label {
        case "recovery phrase", "seed phrase":
            guard value.wholeMatch(of: /[a-z]+(?: [a-z]+){11,23}/) != nil else { return nil }
            return explicit ? (.phraseCopy, value) : (.phraseReference, nil)
        case "private key":
            guard value.wholeMatch(of: /[a-zA-Z0-9+\/=._-]{32,8192}/) != nil else { return nil }
            return explicit ? (.keyCopy, value) : (.keyReference, nil)
        case "door code", "gate code":
            guard value.wholeMatch(of: /[0-9]{4,8}/) != nil else { return nil }
            return (label == "door code" ? .door : .gate, value)
        default: break
        }
        guard value.wholeMatch(of: /[^\s:;]{4,512}/) != nil,
            value.wholeMatch(of: /[0-9-]+/) == nil, !value.contains("=")
        else { return nil }
        switch label {
        case "password", "mot de passe": return (.password, value)
        case "wifi password", "wi-fi password": return (.wifi, value)
        case "api key", "api_key", "access token", "api token": return (.token, value)
        default: return nil
        }
    }
}
