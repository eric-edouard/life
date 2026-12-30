import CryptoKit
import Foundation
@testable import LifeMessaging
import LifeWire
import Testing
import Wire

private struct SyntheticKey: VaultKey {
    let key = SymmetricKey(size: .bits256)
    func enroll() {}
    func forget() {}
    func seal(_ data: Data) throws -> Data {
        try #require(AES.GCM.seal(data, using: key).combined)
    }
    func open(_ data: Data, reason: String) throws -> Data {
        guard reason != "deny" else { throw VaultFailure.unavailable }
        return try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: key)
    }
}

private func vaultPage(_ text: String, hidden: Bool = false) throws -> ChatPage {
    let json = try edited("read_messaging_chat_page") { page in
        var item = try #require((page["messages"] as? [[String: Any]])?.first { $0["kind"] as? String == "text" })
        item["text"] = text
        item["hidden"] = hidden
        page["messages"] = [item]
    }
    return try JSONDecoder.wire.decode(ChatPage.self, from: Data(json.utf8))
}

@Test func messageVaultAssignments() {
    for text in [
        "OTP: 123456", "Password: 123456", "forgot my password", "API key: a b", "Door code: 1234\nOTP: 5678",
        "Password: test;OTP:123456", "Card: 4111111111111111", "pin this message",
    ] {
        #expect(VaultMessage.assignment(text) == nil)
    }
    for text in ["Password: violet42", "API_KEY=synthetic42", "Wi-Fi password: lilac!24", "Gate code: 4512"] {
        #expect(VaultMessage.assignment(text)?.1 != nil)
    }
}

@Test func messageVaultLifecycle() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let key = SyntheticKey()
    func make(_ client: String) throws -> MessageVault {
        try MessageVault(root: root, origin: "loopback", client: client, testingKey: key)
    }
    let vault = try make("one")
    #expect(await vault.ticket() == nil)
    try await vault.enable(reason: "enable")
    let ticket = try #require(await vault.ticket())
    let page = try vaultPage("Password: syntheticviolet")
    try await vault.capture(page, ticket: ticket)
    let rows = try await vault.rows()
    let row = try #require(rows.first)
    let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
    let file = try #require((files.allObjects as? [URL])?.first { $0.pathExtension == "sealed" })
    let bytes = try Data(contentsOf: file)
    #expect(bytes.range(of: Data("syntheticviolet".utf8)) == nil)
    #expect(bytes.range(of: Data("msg:whatsapp".utf8)) == nil)
    let restarted = try make("one")
    try await restarted.resume()
    let current = try #require(await restarted.ticket())
    let other = try make("two")
    try await other.resume()
    #expect(await other.ticket() == nil)
    let shown = try await restarted.open(row, reason: "show") { _ in page }
    #expect(shown.value == "syntheticviolet")
    await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "deny") { _ in page } }
    let changed = try vaultPage("Password: changed42")
    let hidden = try vaultPage("Password: syntheticviolet", hidden: true)
    for refused in [changed, hidden] {
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in refused } }
    }
    try await restarted.capture(changed, ticket: current)
    #expect(try await restarted.rows().count == 1)
    let phrase = try vaultPage("Recovery phrase: alpha beta gamma delta one two three four five six seven eight")
    try await restarted.capture(phrase, ticket: current)
    let ref = try #require(try await restarted.rows().first)
    let saved = try await restarted.open(ref, reason: "save", preserve: true) { _ in phrase }
    #expect(saved.value == nil)
    try await restarted.capture(phrase, ticket: current)
    #expect(try await restarted.rows().first?.kind == .phraseCopy)
    try await restarted.disable()
    try await restarted.enable(reason: "enable")
    await #expect(throws: VaultFailure.self) { try await restarted.capture(page, ticket: current) }
    try await restarted.forget()
    #expect(!FileManager.default.fileExists(atPath: file.path))
}
