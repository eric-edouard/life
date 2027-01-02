import Foundation
@testable import LifeTransport
import LifeWire
import LocalAuthentication
import MacLink
import Security
import Synchronization
import Testing

private let recovery = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"

private func sharedVault() throws -> CodeSaves {
    try JSONDecoder().decode(CodeSaves.self, from: Data(contentsOf: fixtures.appending(path: "vault-sync.json")))
}

@Test func vaultItemsCrossClientFixtureAndAuthenticatedDeletions() throws {
    let key = try VaultItemsKey(recovery)
    var host = try sharedVault()
    #expect(key.vault == host.vault)
    let opened = try key.open(host)
    try #require(opened.count == 2)
    guard case .login(let login) = opened[0].item, case .card(let card) = opened[1].item else {
        Issue.record("Expected a login and a card")
        return
    }
    #expect(login.origin.text == "example.test" && login.account == "demo@example.test")
    #expect(login.password == "fictional-secret")
    #expect(card.face.lastFour == "4242")
    #expect(throws: (any Error).self) { try VaultItemsKey(recovery + "=") }
    #expect(throws: (any Error).self) { try VaultItemsKey().open(host) }
    var combined = host
    combined.records.append(try key.seal(.deleted(try #require(host.deleted.first))))
    #expect(try key.open(combined).count == 2)
    let marker = host.records.removeLast()
    host.records.append(.init(id: String(repeating: "a", count: 32), sealed: marker.sealed))
    #expect(throws: (any Error).self) { try key.open(host) }
    host.records[2] = marker
    host.deleted = []
    #expect(throws: (any Error).self) { try key.open(host) }
    host.records[2] = try key.seal(.deleted(host.records[0].id))
    #expect(throws: (any Error).self) { try key.open(host) }
    let first = try key.seal(.login(login))
    let second = try key.seal(.login(login))
    #expect(first.id != second.id && first.sealed != second.sealed)
    #expect(first.sealed.range(of: Data(login.password.utf8)) == nil)
}

private final class LoginItems: SavedLoginItems {
    let password = Mutex<String?>("local")
    let ref = Data([1])
    let writes = Mutex(0)

    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        guard let value = password.withLock({ $0 }) else { return (errSecItemNotFound, nil) }
        if query[kSecReturnData as String] as? Bool == true {
            guard query[kSecUseAuthenticationContext as String] is LAContext else { return (errSecAuthFailed, nil) }
            return (errSecSuccess, Data(value.utf8) as NSData)
        }
        let row: [String: Any] = [
            kSecAttrServer as String: "example.test", kSecAttrProtocol as String: kSecAttrProtocolHTTPS,
            kSecAttrAccount as String: "demo@example.test", kSecValuePersistentRef as String: ref,
        ]
        return (errSecSuccess, [row] as NSArray)
    }

    func delete(_ query: [String: Any]) -> OSStatus { Issue.record("Sync cannot delete locally"); return errSecParam }

    func add(_ item: [String: Any]) -> OSStatus {
        guard item[kSecAttrAccessControl as String] != nil, password.withLock({ $0 == nil }) else {
            return errSecDuplicateItem
        }
        return save(item)
    }

    func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus {
        guard query[kSecValuePersistentRef as String] as? Data == ref else { return errSecItemNotFound }
        return save(changes)
    }

    private func save(_ values: [String: Any]) -> OSStatus {
        guard let data = values[kSecValueData as String] as? Data else { return errSecParam }
        guard let value = String(bytes: data, encoding: .utf8) else { return errSecParam }
        password.withLock { $0 = value }
        writes.withLock { $0 += 1 }
        return errSecSuccess
    }
}

@MainActor private final class Visit {
    let api = FakeLife()
    let items = LoginItems()
    let sync = VaultSync(authenticate: { _ in true })
    nonisolated let host = Mutex<CodeSaves?>(nil)
    var generation = 1

    init() {
        api.itemRead = { [weak self] in
            guard let self else { throw CancellationError() }
            return self.host.withLock { $0 }
        }
        api.itemWrite = { [weak self] change in
            guard let self else { throw CancellationError() }
            try self.host.withLock { snapshot in
                var next = snapshot ?? CodeSaves(vault: change.vault, records: [], deleted: [])
                guard let save = change.save, change.vault == next.vault else { throw VaultSyncError.stale }
                if let old = change.remove {
                    guard let index = next.records.firstIndex(where: { $0.id == old }) else {
                        throw VaultSyncError.stale
                    }
                    next.records.remove(at: index)
                    next.deleted.append(old)
                }
                next.records.append(save)
                snapshot = next
            }
        }
    }

    func run(_ action: VaultSync.Action? = nil, entry: String? = nil, cards: SavedCards? = nil) async {
        await sync.run(
            api: api, logins: SavedLogins(items: items, hasPasscode: { true }), cards: cards,
            current: {
                PairedLife(origin: testURL("https://computer.test"), clientID: "client", generation: generation)
            },
            entry: entry, action: action)
    }
}

@MainActor @Test func vaultEnrollmentLostReplyAndExplicitComputerDeletion() async throws {
    let visit = Visit()
    await visit.run()
    let code = try #require(visit.sync.recovery)
    await visit.run(entry: recovery)
    #expect(visit.sync.rows == nil)
    await visit.run(entry: code)
    #expect(visit.sync.rows?.first?.state == .local)
    #expect(visit.host.withLock { $0 == nil })
    let save = visit.api.itemWrite
    visit.api.itemWrite = { change in
        try save(change); throw VaultSyncError.offline
    }
    await visit.run(.newItems)
    #expect(visit.sync.failure != nil)
    visit.api.itemWrite = save
    await visit.run()
    let row = try #require(visit.sync.rows?.first)
    #expect(row.state == .synced)
    await visit.run(.delete(row.id))
    #expect(visit.sync.rows?.first?.state == .local)
    let host = try #require(visit.host.withLock { $0 })
    #expect(host.deleted.count == 1 && host.records.count == 1)
    #expect(try VaultItemsKey(code).open(host).isEmpty)
    #expect(visit.items.writes.withLock { $0 } == 0)
    visit.sync.close()
    #expect(visit.sync.rows == nil && visit.sync.recovery == nil)
}

@MainActor @Test func vaultConflictsAreExplicitAndBoundToBothCopies() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    await visit.run(entry: recovery)
    #expect(visit.sync.rows?.count == 1)
    #expect(visit.sync.rows?.first?.state == .conflict)
    await visit.run(.newItems)
    let row = try #require(visit.sync.rows?.first)
    visit.items.password.withLock { $0 = "edited" }
    await visit.run(.download(row.id))
    #expect(visit.sync.failure != nil && visit.items.writes.withLock { $0 } == 0)
    await visit.run()
    let edited = try #require(visit.sync.rows?.first)
    let key = try VaultItemsKey(recovery)
    let revision = try key.seal(key.open(original)[0].item)
    visit.host.withLock { $0?.records[0] = revision }
    await visit.run(.upload(edited.id))
    #expect(visit.sync.failure != nil && visit.host.withLock { $0?.records.first == revision })
    await visit.run()
    let latest = try #require(visit.sync.rows?.first)
    await visit.run(.download(latest.id))
    #expect(visit.items.password.withLock { $0 } == "fictional-secret")
    #expect(visit.sync.rows?.first?.state == .synced)
    #expect(visit.host.withLock { $0?.records[1] == original.records[1] })
}

@MainActor @Test func vaultFreshDeviceImportRequiresOwnerAndCurrentPairing() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    visit.items.password.withLock { $0 = nil }
    let denied = VaultSync(authenticate: { _ in false })
    await denied.run(
        api: visit.api, logins: SavedLogins(items: visit.items), cards: nil,
        current: { PairedLife(origin: testURL("https://computer.test"), generation: 1) }, entry: recovery)
    #expect(denied.failure != nil && denied.rows == nil)
    await visit.run()
    #expect(visit.sync.needsKey && visit.sync.recovery == nil)
    await visit.run(entry: recovery)
    #expect(visit.sync.rows?.first?.state == .computer)
    visit.generation += 1
    await visit.run(.newItems)
    #expect(visit.sync.failure != nil && visit.items.writes.withLock { $0 } == 0)
    await visit.run(entry: recovery)
    await visit.run(.newItems)
    #expect(visit.sync.rows?.first?.state == .synced && visit.items.writes.withLock { $0 } == 1)
}

@MainActor @Test func vaultDuplicateComputerRevisionsStayOutOfBulkSync() async throws {
    let visit = Visit()
    var host = try sharedVault()
    let key = try VaultItemsKey(recovery)
    let login = try key.open(host)[0].item
    host.records.append(try key.seal(login))
    visit.host.withLock { $0 = host }
    visit.items.password.withLock { $0 = nil }
    await visit.run(entry: recovery)
    #expect(visit.sync.rows?.map(\.state) == [.duplicate, .duplicate])
    await visit.run(.newItems)
    #expect(visit.items.writes.withLock { $0 } == 0)
    #expect(visit.host.withLock { $0 == host })
    let row = try #require(visit.sync.rows?.first)
    await visit.run(.download(row.id))
    #expect(visit.sync.rows?.map(\.state) == [.duplicateMatch, .duplicateMatch])
}

@MainActor @Test func vaultFailedReadAfterComputerCopyDisappears() async throws {
    let visit = Visit()
    var host = try sharedVault()
    host.records.removeFirst()
    visit.host.withLock { $0 = host }
    await visit.run(entry: recovery)
    let local = try #require(visit.sync.rows?.first)
    visit.host.withLock { $0 = nil }
    await visit.run(.upload(local.id))
    #expect(visit.sync.failure != nil)
    #expect(visit.host.withLock { $0 == nil })
}

@MainActor @Test func vaultFailedReadKeepsTheHostAndRequiresFreshReview() async throws {
    let visit = Visit()
    let host = try sharedVault()
    visit.host.withLock { $0 = host }
    let read = visit.api.itemRead
    visit.api.itemRead = { throw VaultSyncError.offline }
    await visit.run()
    #expect(visit.sync.failure != nil && visit.sync.recovery == nil)
    visit.api.itemRead = read
    await visit.run(entry: recovery)
    let row = try #require(visit.sync.rows?.first)
    await visit.run(.upload(row.id))
    #expect(visit.sync.rows?.first?.state == .synced)
    let after = try #require(visit.host.withLock { $0 })
    #expect(after.deleted.contains(host.records[0].id))
    #expect(after.records.contains(host.records[1]))
    #expect(visit.items.writes.withLock { $0 } == 0)
}
