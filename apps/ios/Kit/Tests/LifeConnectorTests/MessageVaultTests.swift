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

private func vaultPage(_ text: String, hidden: Bool = false, cut: Bool? = false, refusal: String = "") throws
    -> ChatPage
{
    let json = try edited("read_messaging_chat_page") { page in
        var item = try #require((page["messages"] as? [[String: Any]])?.first { $0["kind"] as? String == "text" })
        item["text"] = text
        item["hidden"] = hidden
        item["cut"] = cut
        var chat = try #require(page["chat"] as? [String: Any])
        switch refusal {
        case "chat":
            var marks = try #require(chat["marks"] as? [String: Any])
            marks["hiddenInLife"] = true
            chat["marks"] = marks
        case "person": chat["personNotify"] = ["person": "person:test", "hiddenInLife": true]
        case "deleted": item["deleted"] = ["at": item["at"]]
        case "unavailable": item["unavailable"] = ["kind": "message", "reason": "expired"]
        default: break
        }
        page["chat"] = chat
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
    for refusal in ["chat", "person", "deleted", "unavailable"] {
        let refused = try vaultPage("Password: syntheticviolet", refusal: refusal)
        let item = try #require(refused.messages.first)
        #expect(VaultMessage.read(item, in: refused) == nil)
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in refused } }
    }
    for cut in [true, nil] {
        let partial = try vaultPage("Password: syntheticviolet  ", cut: cut)
        try await restarted.capture(partial, ticket: current)
        #expect(try Data(contentsOf: file) == bytes)
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in partial } }
    }
    for refused in [changed, hidden] {
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in refused } }
    }
    try await restarted.capture(changed, ticket: current)
    #expect(try await restarted.rows().count == 1)
    let phrase = try vaultPage("Recovery phrase: alpha beta gamma delta one two three four five six seven eight")
    try await restarted.capture(phrase, ticket: current)
    let ref = try #require(try await restarted.rows().first)
    let saved = try await restarted.open(ref, reason: "save", preserve: true) { _ in phrase }
    #expect(saved.kind == .phraseCopy)
    try await restarted.capture(phrase, ticket: current)
    #expect(try await restarted.rows().first?.kind == .phraseCopy)
    let copy = try #require(try await restarted.rows().first)
    let replacement = try vaultPage("Recovery phrase: oak beta gamma delta one two three four five six seven eight")
    try await restarted.capture(replacement, ticket: current)
    await #expect(throws: VaultFailure.self) { try await restarted.open(copy, reason: "show") { _ in replacement } }
    let different = try vaultPage("Private key: syntheticprivatekeysyntheticprivatekey")
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(copy, reason: "save", preserve: true) { _ in different }
    }
    let updated = try await restarted.open(copy, reason: "save", preserve: true) { _ in replacement }
    #expect(updated.value?.hasPrefix("oak ") == true)
    let reopened = try await restarted.open(copy, reason: "show") { _ in replacement }
    #expect(reopened == updated)
    try await restarted.disable()
    try await restarted.enable(reason: "enable")
    await #expect(throws: VaultFailure.self) { try await restarted.capture(page, ticket: current) }
    let before = try #require(try await restarted.rows().first)
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(before, reason: "show") { _ in
            try await restarted.disable()
            return phrase
        }
    }
    try await restarted.forget()
    #expect(!FileManager.default.fileExists(atPath: file.path))
}

@Test @MainActor func messageVaultOpenPageOnly() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let vault = try MessageVault(root: root, origin: "loopback", client: "app", testingKey: SyntheticKey())
    try await vault.enable(reason: "enable")
    let ticket = try #require(await vault.ticket())
    let life = FakeLife()
    life.paged = { _ in
        try edited("read_messaging_chat_page") { page in
            var item = try #require((page["messages"] as? [[String: Any]])?.first { $0["kind"] as? String == "text" })
            item["cut"] = false
            item["text"] = "Gate code: 4512"
            page["messages"] = [item]
        }
    }
    let store = messaging(life, clock: FakeClock())
    let source = try vaultPage("Gate code: 4512")
    let target = try #require(source.chat.ref)
    let page = store.page(.chat(target))
    var saves: [ChatPage] = []
    store.list.vaultCapture = { saves.append($0) }
    page.seed(source)
    #expect(saves.isEmpty)
    await page.open()
    #expect(saves.count == 1)
    for save in saves { try await vault.capture(save, ticket: ticket) }
    let row = try #require(try await vault.rows().first)
    let shown = try await vault.open(row, reason: "show") { id in
        try await life.readMessagingChatPage(nil, before: nil, after: nil, around: id, limit: 1, includeHidden: false)
    }
    #expect(shown.value == "4512")
    #expect(saves.count == 1)
    page.close()
    store.showsHiddenInLife = { true }
    await page.open()
    #expect(saves.count == 1)
    page.close()
}

@Test func messageVaultInterruptedPairingCleanup() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let old = try MessageVault(root: root, origin: "loopback", client: "former", testingKey: SyntheticKey())
    let active = try MessageVault(root: root, origin: "loopback", client: "active", testingKey: SyntheticKey())
    try await old.enable(reason: "enable")
    try await active.enable(reason: "enable")
    var removed: [String] = []
    try MessageVault.sweep(root: root, keeping: active) { removed.append($0) }
    try MessageVault.sweep(root: root, keeping: active) { removed.append($0) }
    #expect(removed.count == 1)
    try MessageVault.sweep(root: root, keeping: nil) { removed.append($0) }
    #expect(Set(removed).count == 2)
}
