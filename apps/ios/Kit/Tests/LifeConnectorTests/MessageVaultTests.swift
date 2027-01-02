import CryptoKit
import Foundation
@testable import LifeMessaging
import LifeWire
import LifeReadState
import LifeTransport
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

private func vaultPage(
    _ text: String, hidden: Bool = false, merged: Bool = false, cut: Bool? = false, refusal: String = ""
) throws
    -> ChatPage
{
    let json = try vaultJSON(text, hidden: hidden, merged: merged, cut: cut, refusal: refusal)
    return try JSONDecoder.wire.decode(ChatPage.self, from: Data(json.utf8))
}

private func vaultJSON(
    _ text: String, hidden: Bool = false, merged: Bool = true, cut: Bool? = false, refusal: String = ""
) throws -> String {
    try edited("read_messaging_chat_page") { page in
        var item = try #require((page["messages"] as? [[String: Any]])?.first { $0["kind"] as? String == "text" })
        item["text"] = text
        item["hidden"] = hidden
        item["cut"] = cut
        var chat = try #require(page["chat"] as? [String: Any])
        chat["personNotify"] = ["person": "person:test"]
        if merged {
            chat["ref"] = nil
            chat["merged"] = [["ref": item["chat"], "unread": 0, "last": ["id": item["id"], "at": item["at"]]]]
        }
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
        try MessageVault(root: root, origin: "loopback", client: client) { _ in key }
    }
    let vault = try make("one")
    #expect(await vault.ticket() == nil)
    try await vault.enable(reason: "enable")
    let ticket = try #require(await vault.ticket())
    let page = try vaultPage("Password: syntheticviolet", merged: true)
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
    var current = try #require(await restarted.ticket())
    let other = try make("two")
    try await other.resume()
    #expect(await other.ticket() == nil)
    let offline = try await restarted.open(row, reason: "show") { _ in throw MCPError.offline }
    #expect(offline.offlineVerified != nil)
    #expect(offline.message.value == "syntheticviolet")
    await #expect(throws: MCPError.self) {
        try await restarted.open(row, reason: "show") { _ in throw MCPError.unknownPhone }
    }
    let shown = try await restarted.open(row, reason: "show") { _ in page }
    #expect(shown.message.value == "syntheticviolet")
    #expect(shown.prepared == nil)
    let recovery = VaultRecovery()
    let recipient = try VaultRecovery(code: recovery.code)
    let saving = try await restarted.open(row, reason: "save", preserve: recovery) { _ in page }
    let record = try #require(saving.prepared)
    let restored = try recipient.restore(record)
    #expect(restored.message.value == "syntheticviolet")
    #expect(restored.verified > restored.message.at)
    #expect(record.sealed.range(of: Data("syntheticviolet".utf8)) == nil)
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(row, reason: "deny", preserve: recovery) { _ in page }
    }
    await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "deny") { _ in page } }
    let keyPage = try vaultPage("Private key: syntheticprivatekeysyntheticprivatekey")
    try await other.enable(reason: "enable")
    try await other.capture(keyPage, ticket: #require(await other.ticket()))
    let keyRow = try #require(try await other.rows().first)
    let keySave = try await other.open(keyRow, reason: "save", preserve: recovery) { _ in keyPage }
    let keyRecord = try #require(keySave.prepared)
    #expect(try recipient.restore(keyRecord).message.kind == .keyCopy)
    let token = try vaultPage("API key: synthetictoken")
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(row, reason: "save", preserve: recovery) { _ in token }
    }
    #expect(try await restarted.rows().isEmpty)
    let changed = try vaultPage("Password: changed42")
    try await restarted.capture(page, ticket: current)
    _ = try await restarted.open(row, reason: "save", preserve: recovery) { _ in changed }
    let edited = try #require(try await restarted.rows().first)
    let latest = try await restarted.open(edited, reason: "show") { _ in throw MCPError.unreachable }
    #expect(latest.message.value == "changed42")
    await #expect(throws: MCPError.self) {
        try await restarted.open(edited, reason: "show") { _ in
            throw MCPError.refused("no chat Messaging lists holds this message.")
        }
    }
    #expect(try await restarted.rows().isEmpty)
    let hidden = try vaultPage("Password: syntheticviolet", hidden: true)
    for refusal in ["chat", "person", "deleted", "unavailable"] {
        let refused = try vaultPage("Password: syntheticviolet", refusal: refusal)
        let item = try #require(refused.messages.first)
        #expect(VaultMessage.read(item, in: refused) == nil)
        try await restarted.capture(page, ticket: current)
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in refused } }
        try await restarted.capture(page, ticket: current)
        await #expect(throws: VaultFailure.self) {
            try await restarted.open(row, reason: "save", preserve: recovery) { _ in refused }
        }
    }
    try await restarted.capture(page, ticket: current)
    try await restarted.invalidate(["person:test"])
    await #expect(throws: VaultFailure.self) { try await restarted.capture(page, ticket: current) }
    current = try #require(await restarted.ticket())
    #expect(try await restarted.rows().isEmpty)
    #expect(try recipient.restore(record).message.value == "syntheticviolet")
    for cut in [true, nil] {
        let partial = try vaultPage("Password: syntheticviolet  ", cut: cut)
        try await restarted.capture(page, ticket: current)
        try await restarted.capture(partial, ticket: current)
        #expect(!FileManager.default.fileExists(atPath: file.path))
        await #expect(throws: (any Error).self) { try await restarted.open(row, reason: "show") { _ in partial } }
        try await restarted.capture(page, ticket: current)
        await #expect(throws: VaultFailure.self) {
            try await restarted.open(row, reason: "save", preserve: recovery) { _ in partial }
        }
    }
    for refused in [changed, hidden] {
        try await restarted.capture(page, ticket: current)
        await #expect(throws: VaultFailure.self) { try await restarted.open(row, reason: "show") { _ in refused } }
    }
    try await restarted.capture(changed, ticket: current)
    #expect(try await restarted.rows().count == 1)
    let phrase = try vaultPage("Recovery phrase: alpha beta gamma delta one two three four five six seven eight")
    try await restarted.capture(phrase, ticket: current)
    let ref = try #require(try await restarted.rows().first)
    let reference = try await restarted.open(ref, reason: "show") { _ in phrase }
    #expect(throws: VaultFailure.self) { try recovery.seal(reference.message, verified: Date()) }
    let saved = try await restarted.open(ref, reason: "save", preserve: recovery) { _ in phrase }
    #expect(saved.message.kind == .phraseCopy)
    let phraseRecord = try #require(saved.prepared)
    #expect(try recipient.restore(phraseRecord).message == saved.message)
    try await restarted.capture(phrase, ticket: current)
    #expect(try await restarted.rows().first?.kind == .phraseReference)
    let copy = try #require(try await restarted.rows().first)
    let replacement = try vaultPage("Recovery phrase: oak beta gamma delta one two three four five six seven eight")
    try await restarted.capture(replacement, ticket: current)
    #expect(try await restarted.open(copy, reason: "show") { _ in replacement }.message.value == nil)
    let different = try vaultPage("Private key: syntheticprivatekeysyntheticprivatekey")
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(copy, reason: "save", preserve: recovery) { _ in different }
    }
    let updated = try await restarted.open(copy, reason: "save", preserve: recovery) { _ in replacement }
    #expect(updated.message.value?.hasPrefix("oak ") == true)
    let reopened = try await restarted.open(copy, reason: "show") { _ in replacement }
    #expect(reopened.message.value == nil)
    #expect(try recipient.restore(#require(updated.prepared)).message == updated.message)
    try await restarted.disable()
    try await restarted.enable(reason: "enable")
    await #expect(throws: VaultFailure.self) { try await restarted.capture(page, ticket: current) }
    let before = try #require(try await restarted.rows().first)
    await #expect(throws: VaultFailure.self) {
        try await restarted.open(before, reason: "save", preserve: recovery) { _ in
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
    let vault = try MessageVault(root: root, origin: "loopback", client: "app") { _ in SyntheticKey() }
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
    #expect(shown.message.value == "4512")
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
    let old = try MessageVault(root: root, origin: "loopback", client: "former") { _ in SyntheticKey() }
    let active = try MessageVault(root: root, origin: "loopback", client: "active") { _ in SyntheticKey() }
    try await old.enable(reason: "enable")
    try await active.enable(reason: "enable")
    var removed: [String] = []
    try MessageVault.sweep(root: root, keeping: active) { removed.append($0) }
    try MessageVault.sweep(root: root, keeping: active) { removed.append($0) }
    #expect(removed.count == 1)
    try MessageVault.sweep(root: root, keeping: nil) { removed.append($0) }
    #expect(Set(removed).count == 2)
}

@Test func messageVaultRecovery() throws {
    // Shared synthetic AES-GCM vector. A combining sequence accepted at capture on Android.
    let recovery = try VaultRecovery(code: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc")
    #expect(recovery.identity == "8692bdb85f550590305eaba93c76e24a761f98d62924d98e16b5dd354d654fdd")
    // Sealed by the Android implementation using the same synthetic recovery key.
    let android = try recovery.restore(
        .init(
            id: "6955a66d43c8416e822c97309f589a18",
            sealed: #require(
                Data(
                    base64Encoded:
                        "mzTSmnsrDbTe4mrdwpKiU7j/gUEX0FuN2hjbhy5RYstnGPdO4ZOr62gcNC9JF7iQJZt1A2xpBexyLfX28YYIdjn4BzKwjB9ldvyKWeKFxoWC/6w0WnrdlxbwqBj8hdyDHoAc+OhtO8ok0YqoZP5SqUehsiX8vxNUlKXd0E4iQ6wZIUFVsFcbc6FL51SKeE6RrX6QnSQyei8xWsJ7jUI85PakAOUcFRV/cSSNX4MVtpiB7mSR1ZZ6JpVn2k72g24oCeWwAEEyLUHUlxj9cZppJMcp"
                ))))
    #expect(android.message.kind == .wifi)
    #expect(android.message.value == "synthetic802")
    #expect(android.verified == Date(timeIntervalSince1970: 98.765))
    let bytes = try #require(
        Data(
            base64Encoded:
                "CQkJCQkJCQkJCQkJXKft8JzK4wzTBfFLj43NvrjMEJpTgJasVdoj1aFbMFj/x4SrgyYIKl3QzXcwDpC9Gzr/+G7gyz0RTS21N2JYtF1NuyKrTYXNvMLzVs+I94ZqhrlyiSvmyxzTI+N9vS8Dz/C2X0h/pytUpOVhDo4pc4k0OU2r6InRWu7UmzyFLbSJcpyfNa0="
        ))
    let id = String(repeating: "a", count: 32)
    let record = VaultRecovery.Record(id: id, sealed: bytes)
    let opened = try recovery.restore(record)
    #expect(opened.message.value?.utf8.elementsEqual("a\u{301}b\u{301}".utf8) == true)
    #expect(opened.verified == Date(timeIntervalSince1970: 0.456))
    #expect(opened.message.at == Date(timeIntervalSince1970: 0.123))
    #expect(throws: VaultFailure.self) { try VaultRecovery().restore(record) }
    #expect(throws: VaultFailure.self) { try VaultRecovery(code: "") }
    #expect(throws: VaultFailure.self) { try VaultRecovery(code: String(repeating: "B", count: 43)) }
    #expect(throws: VaultFailure.self) {
        try recovery.restore(.init(id: String(repeating: "b", count: 32), sealed: bytes))
    }
    // Authenticated, but a reference, an empty value, or a different chat network.
    for encoded in [
        "P1Vcp2tjG01XwSIfIx4ELEKUjbfMCuuNtad6yBYEm0fsny8lV/1DWzrEo/naSL2QDEk3/9bp44bD33uvSZ82JBTh1C8/2EyCoxymQygbGOyR+tqrpjNltGo5GmYVAHzifDLtpoWCYPjxG7ANKJP7xmU9qrsS/EqBM7CWI34GAz0yERaOjM5AlnkZ+eNpjZEYCZIUCIuAZEVbvoPA9w==",
        "3VnbNMZR5u2IaBjad2QimAna0YitxJhOHn8YN2QOCjokB/YF0nXcgfZsEicCUriwrevNUYQe0Nmb5f/AiJgGqvWxZLezGPbfYGbOJHHV8QWRybmt8QZtg1QgrNHmRcEK62kZ+yMv1c5S5rbDrGx0n2zK8rzGp+9wry411tylARC0ltcakGqgax6CzU4=",
        "bNyx6TD7mso9ia6wD9HxKA2x2M23DhLPy1XuRg11cHiAIrx2cwE+YnNIZqnBxKQVLiVmAo+ZceCyNUM7Z4YwZ+Lc9rOBzGhCAe8u0mW2SsTMmUgkxO8/c6TfUEi38nsRdKQHr8QybnuA82Emq/2sj4ql8WZL7JJLaoQQILVgnYM6ZAO+gaAVtUzoO77I5pDaLo659g==",
    ] {
        let invalid = try #require(Data(base64Encoded: encoded))
        #expect(throws: VaultFailure.self) { try recovery.restore(.init(id: id, sealed: invalid)) }
    }
    var tampered = bytes
    tampered[13] ^= 1
    for bad in [tampered, Data(bytes.dropLast()), Data(count: 65537)] {
        #expect(throws: VaultFailure.self) { try recovery.restore(.init(id: id, sealed: bad)) }
    }
}

@Test func messageVaultCopiesAfterLostReply() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let file = root.appendingPathComponent("copies")
    let device = SyntheticKey()
    let recovery = VaultRecovery()
    _ = try VaultCopies.enroll(VaultRecovery(), key: device, at: file, reason: "abandoned")
    var copies = try VaultCopies.enroll(recovery, key: device, at: file, reason: "enable")
    let page = try vaultPage("Password: syntheticviolet")
    let item = try #require(page.messages.first)
    let message = try #require(VaultMessage.read(item, in: page))
    let record = try recovery.seal(message, verified: Date())
    try copies.prepare(record, replacing: nil, using: recovery)
    do {
        try await copies.sync(at: file, using: recovery, read: { nil }) { change in
            #expect(change.save == record)
            throw MCPError.streamDropped
        }
        Issue.record("A lost reply must stay pending")
    } catch MCPError.streamDropped {}
    let data = try Data(contentsOf: file)
    #expect(data.range(of: Data("syntheticviolet".utf8)) == nil)
    #expect(data.range(of: Data(recovery.code.utf8)) == nil)
    var restarted = try JSONDecoder().decode(VaultCopies.self, from: data)
    #expect(throws: (any Error).self) { try restarted.unlock(SyntheticKey(), reason: "show") }
    let unlocked = try restarted.unlock(device, reason: "show")
    #expect(try restarted.reconcile(nil, using: unlocked).first?.save == record)
    #expect(restarted.pending != nil && restarted.saves.records.isEmpty)
    let host = CodeSaves(vault: recovery.identity, records: [record], deleted: [])
    var firstSave = restarted
    try firstSave.remove(record.id)
    #expect(try firstSave.reconcile(host, using: unlocked).isEmpty)
    #expect(firstSave.saves == host && !firstSave.canAdopt(sameComputer: true))
    try await restarted.sync(at: file, using: unlocked, read: { host }) { _ in
        Issue.record("An exact readback must not repost")
    }
    #expect(restarted.pending == nil)
    let vault = try MessageVault(root: root, origin: "loopback", client: "app") { _ in device }
    let label = vault.row(message, person: nil)
    restarted.labels = [record.id: label]
    try restarted.write(to: file)
    let raw = try Data(contentsOf: file)
    #expect(raw.range(of: Data("syntheticviolet".utf8)) == nil)
    #expect(raw.range(of: Data(message.id.description.utf8)) == nil)
    #expect(try JSONDecoder().decode(VaultCopies.self, from: raw).labels[record.id] == label)
    let replacementSave = try recovery.seal(message, verified: Date())
    let committed = CodeSaves(vault: recovery.identity, records: [replacementSave], deleted: [record.id])
    var lost = restarted
    try lost.prepare(replacementSave, replacing: record.id, using: recovery)
    do {
        try await lost.sync(at: file, using: recovery, read: { host }) { change in
            #expect(change.save == replacementSave && change.unlessCommitted == nil)
            #expect(try JSONEncoder().encode(change).range(of: Data("unlessCommitted".utf8)) == nil)
            throw MCPError.streamDropped
        }
        Issue.record("Expected lost replacement reply")
    } catch MCPError.streamDropped {}
    try lost.remove(replacementSave.id)
    try lost.write(to: file)
    var cancelled = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: file))
    #expect(!cancelled.canAdopt(sameComputer: true))
    #expect(try cancelled.reconcile(committed, using: recovery).isEmpty)
    #expect(cancelled.saves == committed && cancelled.cancelling == nil)
    try await lost.sync(at: file, using: recovery, initial: host, read: { committed }) { change in
        #expect(change.save == nil && change.remove == replacementSave.id && change.unlessCommitted == true)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: Any]
        #expect(body?["unlessCommitted"] as? Bool == true && body?.count == 3)
        throw MCPError.failed("Encrypted save not confirmed")
    }
    #expect(lost.saves == committed && lost.cancelling == nil)
    let refused = CodeSaves(vault: recovery.identity, records: [record], deleted: [replacementSave.id])
    var cancelledFirst = restarted
    try cancelledFirst.prepare(replacementSave, replacing: record.id, using: recovery)
    try cancelledFirst.remove(replacementSave.id)
    try await cancelledFirst.sync(at: file, using: recovery, initial: host, read: { refused }) { change in
        #expect(change.unlessCommitted == true && change.remove == replacementSave.id)
    }
    #expect(cancelledFirst.saves == refused && cancelledFirst.cancelling == nil)
    let full = try recovery.seal(message, verified: Date())
    var retry = restarted
    try retry.prepare(full, replacing: nil, using: recovery)
    do {
        try await retry.sync(at: file, using: recovery, read: { host }) { _ in
            throw MCPError.failed("Encrypted saves are full")
        }
        Issue.record("A full store cannot confirm a save")
    } catch MCPError.failed("Encrypted saves are full") {}
    #expect(retry.saves.records == [record])
    try retry.remove(record.id)
    try retry.remove(full.id)
    #expect(retry.labels.isEmpty && retry.pending == nil)
    #expect(try restarted.reconcile(nil, using: unlocked).first?.save == record)
    let replacement = try VaultRecovery(code: recovery.code)
    var other = try VaultCopies.enroll(
        replacement, key: SyntheticKey(), at: root.appendingPathComponent("other"), reason: "enable")
    #expect(throws: VaultFailure.self) { try other.reconcile(host, using: VaultRecovery()) }
    #expect(try other.reconcile(host, using: replacement).isEmpty)
    #expect(try replacement.restore(#require(other.saves.records.first)).message == message)
    var stale = other
    let pending = try recovery.seal(message, verified: Date())
    let newer = try recovery.seal(message, verified: Date())
    try stale.prepare(pending, replacing: record.id, using: recovery)
    let latest = CodeSaves(vault: recovery.identity, records: [newer], deleted: [record.id])
    #expect(try stale.reconcile(latest, using: recovery).isEmpty)
    #expect(stale.saves.records == [newer])
    #expect(stale.pending?.save == pending)
    try stale.remove(newer.id)
    try stale.remove(pending.id)
    #expect(stale.pending == nil)
    #expect(Set(try stale.reconcile(latest, using: recovery).compactMap(\.remove)) == [newer.id, pending.id])
    try other.remove(record.id)
    let removed = root.appendingPathComponent("other")
    do {
        try await other.sync(at: removed, using: replacement, read: { throw MCPError.offline }) { _ in
            Issue.record("No send while offline")
        }
        Issue.record("An unreachable host cannot confirm removal")
    } catch MCPError.offline {}
    let afterRestart = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: removed))
    #expect(afterRestart.saves.records.isEmpty)
    #expect(afterRestart.saves.deleted.contains(record.id))
    #expect(try other.reconcile(host, using: replacement).first?.remove == record.id)
    #expect(try restarted.reconcile(other.saves, using: unlocked).isEmpty)
    #expect(restarted.saves.records.isEmpty)
}

@MainActor @Test func messageVaultLockedSearch() throws {
    let page = try vaultPage("Password: syntheticviolet")
    let first = try #require(page.messages.first)
    let message = try #require(VaultMessage.read(first, in: page))
    let vault = try MessageVault(
        root: FileManager.default.temporaryDirectory, origin: "loopback", client: "test"
    ) { _ in SyntheticKey() }
    let row = vault.row(message, person: nil)
    let items = [OwnerCodes.Item(row: row, record: nil)]
    for name in ["Beach house", "Inês", "Paulo’s garage", "Jean-Luc", "京都"] {
        #expect(OwnerCodes.safeName(name) == name)
    }
    for name in ["PIN", "code", "OTP", "abc123", "key: blue", "a@b", "abc\nxyz", "one two three four five"] {
        #expect(OwnerCodes.safeName(name) == nil)
    }
    func chatRow(_ name: String, hidden: Bool = false) throws -> ChatRow {
        let json = try edited("read_chat_list") { list in
            var chat = try #require((list["chats"] as? [[String: Any]])?.first)
            chat["ref"] = message.chat.description
            chat["name"] = name
            chat["person"] = "person:test"
            var marks = try #require(chat["marks"] as? [String: Any])
            marks["hiddenInLife"] = hidden
            marks["archived"] = false
            chat["marks"] = marks
            list = chat
        }
        return try JSONDecoder.wire.decode(ChatRow.self, from: Data(json.utf8))
    }
    func label(_ rows: [ChatRow], _ hidden: Set<String> = []) -> String? {
        OwnerCodes.context(items[0], rows: rows, hidden: hidden, identifier: vault.identifier)
    }
    let beach = try chatRow("Beach house")
    #expect(label([beach]) == "Beach house")
    #expect(label([beach], ["person:test"]) == nil)
    #expect(label([beach], [message.chat.description]) == nil)
    #expect(try label([chatRow("Beach house", hidden: true)]) == nil)
    #expect(try label([beach, chatRow("Other")]) == nil)
    #expect(OwnerCodes.matching("beach house", items: items, context: { _ in "Beach house" }).count == 1)
    #expect(OwnerCodes.matching("password", items: items).count == 1)
    #expect(OwnerCodes.matching("syntheticviolet", items: items).isEmpty)
    #expect(OwnerCodes.cited(in: "[source](life:\(message.id))", items: items, identifier: vault.identifier).count == 1)
    #expect(OwnerCodes.cited(in: "life:\(message.id)", items: items, identifier: vault.identifier).isEmpty)
    let visit = VaultVisit()
    visit.close()
    #expect(visit.context == nil)
}

@MainActor @Test func messageVaultFirstSave() async throws {
    for cancel in [true, false] {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let api = FakeLife()
        let messaging = MessagingStore(api: api, generation: PairingGeneration())
        let life = PairedLife(origin: lifeA, clientID: "test", generation: 1)
        messaging.pairedLife = { life }
        let device = SyntheticKey()
        let file = directory.appendingPathComponent("code-copies/records")
        let page = try vaultPage("Password: syntheticviolet", merged: true)
        let linked = try MessageVault(
            root: directory.appendingPathComponent("message-vault"),
            origin: lifeA.absoluteString, client: "test"
        ) { _ in device }
        try await linked.enable(reason: "enable")
        let ticket = try #require(await linked.ticket())
        try await linked.capture(page, ticket: ticket)
        let codes = OwnerCodes(directory: directory, visit: VaultVisit { _, _ in true }, deviceKey: { _ in device })
        defer { codes.lock() }
        api.codeRead = { nil }
        api.codeWrite = { _ in throw MCPError.unreachable }
        api.paged = { _ in try vaultJSON("Password: syntheticviolet") }
        await codes.pair(life, messaging: messaging, api: api).value
        let source = try #require(codes.items.first)
        await codes.show(source, save: true)
        let offered = try #require(codes.recoveryCode)
        #expect(!FileManager.default.fileExists(atPath: file.path))
        if cancel {
            codes.lock()
            let other = VaultRecovery()
            let first = try #require(page.messages.first)
            let message = try #require(VaultMessage.read(first, in: page))
            let record = try other.seal(message, verified: Date())
            let host = CodeSaves(vault: other.identity, records: [record], deleted: [])
            api.codeRead = { host }
            await codes.unlock()
            #expect(codes.needsKey)
            await codes.unlock(code: offered)
            #expect(!FileManager.default.fileExists(atPath: file.path))
            await codes.unlock(code: other.code)
            #expect(codes.items.contains { $0.saved })
        } else {
            await codes.show(source, save: true, acknowledged: true)
            let journal = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: file))
            #expect(try journal.unlock(device, reason: "verify").code == offered)
            #expect(!journal.canAdopt(sameComputer: true))
            let winner = VaultRecovery()
            let first = try #require(page.messages.first)
            let message = try #require(VaultMessage.read(first, in: page))
            let record = try winner.seal(message, verified: Date())
            let host = CodeSaves(vault: winner.identity, records: [record], deleted: [])
            api.codeRead = { host }
            await codes.remove(nil)
            #expect(codes.needsKey && !codes.pending)
            let cancelled = try JSONDecoder().decode(VaultCopies.self, from: Data(contentsOf: file))
            #expect(!cancelled.canAdopt(sameComputer: false))
            #expect(cancelled.saves.deleted.isEmpty && cancelled.cancelling != nil)
            await codes.unlock(code: winner.code)
            #expect(codes.items.contains { $0.record == record })
        }
    }
}

@MainActor @Test func messageVaultOwnerController() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let api = FakeLife()
    let messaging = MessagingStore(api: api, generation: PairingGeneration())
    let life = PairedLife(origin: lifeA, clientID: "test", generation: 1)
    messaging.pairedLife = { life }
    let device = SyntheticKey()
    let recovery = VaultRecovery()
    let file = directory.appendingPathComponent("code-copies/records")
    var journal = try VaultCopies.enroll(recovery, key: device, at: file, reason: "enable")
    let page = try vaultPage("Password: syntheticviolet", merged: true)
    let first = try #require(page.messages.first)
    let message = try #require(VaultMessage.read(first, in: page))
    let record = try recovery.seal(message, verified: Date())
    let host = CodeSaves(vault: recovery.identity, records: [record], deleted: [])
    _ = try journal.reconcile(host, using: recovery)
    try journal.prepare(recovery.seal(message, verified: Date()), replacing: record.id, using: recovery)
    try journal.write(to: file)
    api.codeRead = { host }
    api.codeWrite = { _ in throw MCPError.failed("Encrypted saves are full") }
    let linked = try MessageVault(
        root: directory.appendingPathComponent("message-vault"),
        origin: lifeA.absoluteString, client: "test"
    ) { _ in device }
    try await linked.enable(reason: "enable")
    let ticket = try #require(await linked.ticket())
    try await linked.capture(page, ticket: ticket)
    func controller() -> OwnerCodes {
        OwnerCodes(directory: directory, visit: VaultVisit { _, _ in true }, deviceKey: { _ in device })
    }
    let codes = controller()
    let hidden: Set<String> = ["person:test"]
    await codes.updateHidden(hidden)
    await codes.pair(life, messaging: messaging, api: api).value
    let sourceItem = try #require(codes.items.first)
    #expect(!sourceItem.saved)
    api.paged = { _ in try vaultJSON("Password: syntheticviolet") }
    await codes.show(sourceItem)
    #expect(codes.source == first.id && codes.chat == first.chat)
    api.paged = { _ in throw MCPError.unreachable }
    await codes.show(sourceItem)
    #expect(codes.source == nil && codes.chat == nil && codes.lastVerified != nil)
    #expect(codes.value == "syntheticviolet")
    await codes.updateHidden(hidden)
    #expect(codes.items.isEmpty)
    await codes.unlock()
    #expect(codes.unlocked && codes.pending && codes.failure?.contains("full") == true)
    let saved = try #require(codes.items.first)
    await codes.updateHidden(hidden)
    #expect(codes.unlocked && saved.saved)
    api.paged = { _ in try vaultJSON("Password: syntheticviolet") }
    await codes.show(saved)
    #expect(codes.value == "syntheticviolet" && codes.source == nil)
    await codes.updateHidden([])
    let presenter = UUID()
    await codes.show(saved, presenter: presenter)
    codes.leave(UUID())
    #expect(codes.presenter == presenter && codes.source == first.id)
    codes.leave(presenter)
    #expect(codes.value == nil && !codes.unlocked)
    api.paged = { _ in try vaultJSON("Password: different") }
    await codes.show(saved)
    #expect(codes.source == nil && codes.value == "syntheticviolet")
    api.paged = { _ in throw MCPError.refused("no chat Messaging lists holds this message") }
    await codes.show(saved)
    #expect(codes.source == nil && codes.value == "syntheticviolet")
    api.paged = { _ in throw MCPError.unreachable }
    await codes.show(saved)
    #expect(codes.source == nil && codes.lastVerified != nil && codes.value == "syntheticviolet")
    api.paged = { _ in throw MCPError.refused("denied") }
    await codes.show(saved, presenter: presenter)
    #expect(codes.value == nil && !codes.unlocked && codes.failedPresenter == presenter)
    api.codeRead = { throw MCPError.unreachable }
    await codes.showRecoveryKey()
    #expect(codes.recoveryCode != nil)
    await codes.unlock(acknowledged: true)
    #expect(codes.recoveryCode == nil)
    codes.revoke()
    let restarted = controller()
    await restarted.pair(life, messaging: messaging, api: api).value
    await restarted.unlock()
    #expect(!restarted.unlocked && restarted.items.isEmpty)
    let other = PairedLife(origin: lifeA, clientID: "new", generation: 2)
    messaging.pairedLife = { other }
    await restarted.pair(other, messaging: messaging, api: api).value
    await restarted.unlock()
    #expect(restarted.unlocked && restarted.items.isEmpty)
    api.codeRead = { host }
    await restarted.unlock()
    #expect(restarted.pending && restarted.items.count == 1)
    api.codeRead = { throw MCPError.unreachable }
    await restarted.remove(nil)
    #expect(!restarted.pending)
    await restarted.remove(saved)
    #expect(restarted.checkingDeletions)
    #expect(restarted.unlocked && restarted.items.isEmpty)
    restarted.lock()
}
