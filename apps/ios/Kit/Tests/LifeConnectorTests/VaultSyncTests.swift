import Foundation
@testable import LifeTransport
import LifeWire
import LocalAuthentication
import MacLink
import Security
import Synchronization
import Testing
import Wire

private let recoveryV1 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"

private func sharedVault() throws -> CodeSaves {
    try JSONDecoder().decode(CodeSaves.self, from: Data(contentsOf: fixtures.appending(path: "vault-sync.json")))
}

private func sharedVaultV2() throws -> CodeSaves {
    try JSONDecoder().decode(CodeSaves.self, from: Data(contentsOf: fixtures.appending(path: "vault-sync-v2.json")))
}

@Test func vaultItemsCrossClientFixtureAndAuthenticatedDeletions() throws {
    let key = try VaultItemsKey(recoveryV1)
    #expect(key.version == .v1)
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
    #expect(throws: (any Error).self) { try VaultItemsKey(recoveryV1 + "=") }
    #expect(throws: (any Error).self) { try VaultItemsKey(version: .v1).open(host) }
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

@Test func vaultItemsV2CrossClientFixtureAndStrictParsing() throws {
    let key = try VaultItemsKey(version: .v2, data: Data(0..<32))
    #expect(key.version == .v2)
    #expect(key.recovery.hasPrefix("LV2."))
    let groups = key.recovery.dropFirst(4).split(separator: ".", omittingEmptySubsequences: false)
    #expect(groups.count == 6 && groups.allSatisfy { $0.utf8.count == 8 })
    let parsed = try VaultItemsKey(key.recovery)
    #expect(parsed.version == .v2 && parsed.vault == key.vault)
    let host = try sharedVaultV2()
    #expect(key.vault == host.vault)
    let opened = try key.open(host)
    try #require(opened.count == 2)
    guard case .login(let login) = opened[0].item, case .card(let card) = opened[1].item else {
        Issue.record("Expected a v2 login and card")
        return
    }
    #expect(login.origin.text == "example.test" && login.account == "demo@example.test")
    #expect(login.password == "fictional-secret")
    #expect(card.face.lastFour == "4242")
    // Never infer v2 from v1 or v1 from v2.
    #expect(throws: (any Error).self) { try VaultItemsKey(recoveryV1).open(host) }
    #expect(throws: (any Error).self) { try key.open(sharedVault()) }
    // Corrupted checksum, wrong grouping, padding must all fail.
    var bad = Array(key.recovery)
    bad[bad.count - 1] = bad[bad.count - 1] == "A" ? "B" : "A"
    #expect(throws: (any Error).self) { try VaultItemsKey(String(bad)) }
    #expect(throws: (any Error).self) { try VaultItemsKey(key.recovery + "=") }
    #expect(throws: (any Error).self) { try VaultItemsKey(key.recovery.replacingOccurrences(of: ".", with: "")) }
}

private final class LoginItems: SavedLoginItems {
    let password = Mutex<String?>("local")
    let ref = Data([1])
    let extraCount = Mutex(0)
    let listedOnMain = Mutex(false)
    let writes = Mutex(0)
    let readStatus = Mutex<OSStatus?>(nil)

    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        if let override = readStatus.withLock({ $0 }) { return (override, nil) }
        if query[kSecReturnData as String] as? Bool != true, Thread.isMainThread {
            listedOnMain.withLock { $0 = true }
        }
        guard let value = password.withLock({ $0 }) else { return (errSecItemNotFound, nil) }
        if query[kSecReturnData as String] as? Bool == true {
            guard query[kSecUseAuthenticationContext as String] is LAContext else { return (errSecAuthFailed, nil) }
            return (errSecSuccess, Data(value.utf8) as NSData)
        }
        let row: [String: Any] = [
            kSecAttrServer as String: "example.test", kSecAttrProtocol as String: kSecAttrProtocolHTTPS,
            kSecAttrAccount as String: "demo@example.test", kSecValuePersistentRef as String: ref,
        ]
        let extras = (0..<extraCount.withLock { $0 }).map { index in
            var extra = row
            extra[kSecAttrServer as String] = "site-\(index).test"
            extra[kSecValuePersistentRef as String] = Data("extra-\(index)".utf8)
            return extra
        }
        return (errSecSuccess, ([row] + extras) as NSArray)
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

private final class FakeKeyItems: SavedLoginItems {
    let stored = Mutex<[String: (data: Data, faces: Data?, synchronizable: Bool)]>([:])
    let faces = Mutex<Data?>(Data([1, 2, 3]))
    let readStatus = Mutex<OSStatus?>(nil)
    let addStatus = Mutex<OSStatus?>(nil)
    let deletes = Mutex<[String]>([])
    let deleteSynchronizableFlags = Mutex<[Bool?]>([])

    func add(_ item: [String: Any]) -> OSStatus {
        if let override = addStatus.withLock({ $0 }) { return override }
        guard let account = item[kSecAttrAccount as String] as? String else { return errSecParam }
        guard let data = item[kSecValueData as String] as? Data else { return errSecParam }
        let digest = item[kSecAttrGeneric as String] as? Data
        let sync = item[kSecAttrSynchronizable as String] as? Bool ?? false
        return stored.withLock { map in
            map[account] = (data, digest, sync)
            return errSecSuccess
        }
    }

    func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus { errSecUnimplemented }

    func delete(_ query: [String: Any]) -> OSStatus {
        let syncFlag = query[kSecAttrSynchronizable as String] as? Bool
        deleteSynchronizableFlags.withLock { $0.append(syncFlag) }
        let wantSync = syncFlag ?? false
        if let account = query[kSecAttrAccount as String] as? String {
            deletes.withLock { $0.append(account) }
            let removed = stored.withLock { map -> Bool in
                guard let existing = map[account], existing.synchronizable == wantSync else { return false }
                map.removeValue(forKey: account)
                return true
            }
            return removed ? errSecSuccess : errSecItemNotFound
        }
        stored.withLock { map in
            map = map.filter { $0.value.synchronizable != wantSync }
        }
        return errSecSuccess
    }

    func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
        let wantSync = query[kSecAttrSynchronizable as String] as? Bool ?? false
        if query[kSecReturnData as String] as? Bool == true {
            if let override = readStatus.withLock({ $0 }) { return (override, nil) }
            guard let account = query[kSecAttrAccount as String] as? String,
                let record = stored.withLock({ $0[account] }), record.synchronizable == wantSync
            else { return (errSecItemNotFound, nil) }
            return (errSecSuccess, record.data as NSData)
        }
        let rows = stored.withLock { $0 }.compactMap { account, record -> [String: Any]? in
            guard record.synchronizable == wantSync else { return nil }
            var attributes: [String: Any] = [kSecAttrAccount as String: account]
            attributes[kSecAttrGeneric as String] = record.faces
            return attributes
        }
        return rows.isEmpty ? (errSecItemNotFound, nil) : (errSecSuccess, rows as NSArray)
    }
}

@MainActor private final class Visit {
    let api = FakeLife()
    let items = LoginItems()
    let keyItems = FakeKeyItems()
    let cloudItems = FakeKeyItems()
    let keyStore: VaultSyncKeyStore
    let cloudKeyStore: VaultCloudKeyStore
    let sync: VaultSync
    nonisolated let host = Mutex<CodeSaves?>(nil)
    var generation = 1

    init(authenticate: @escaping @MainActor (LAContext) async throws -> Bool = { _ in true }) {
        let facesRef = keyItems
        keyStore = VaultSyncKeyStore(
            items: keyItems, hasBiometry: { true }, faces: { facesRef.faces.withLock { $0 } })
        cloudKeyStore = VaultCloudKeyStore(items: cloudItems)
        sync = VaultSync(keyStore: keyStore, cloudKeyStore: cloudKeyStore, authenticate: authenticate)
        api.itemRead = { [weak self] in
            guard let self else { throw CancellationError() }
            return self.host.withLock { $0 }
        }
        api.itemReplace = { [weak self] replace in
            guard let self else { throw CancellationError() }
            try self.host.withLock { snapshot in
                guard snapshot == replace.expected else { throw VaultSyncError.stale }
                guard replace.replacement.deleted.isEmpty else { throw VaultSyncError.corrupt }
                snapshot = replace.replacement
            }
        }
    }

    var paired: PairedLife {
        PairedLife(origin: testURL("https://computer.test"), clientID: "client", generation: generation)
    }

    var newItems: VaultSync.Action { .newItems((sync.rows ?? []).filter(\.isNew).map(\.id)) }

    func run(
        _ action: VaultSync.Action? = nil, entry: String? = nil, cards: SavedCards? = nil,
        useRemembered: Bool = false, useCloud: Bool = false
    ) async {
        let source: VaultSync.KeySource? =
            if useCloud { .cloud } else if useRemembered { .remembered } else if let entry { .manual(entry) } else {
                nil
            }
        await sync.run(
            api: api, logins: SavedLogins(items: items, hasPasscode: { true }), cards: cards,
            current: { self.paired }, keySource: source, action: action)
    }
}

@MainActor @Test func vaultEnrollmentLostReplyAndExplicitComputerDeletion() async throws {
    let visit = Visit()
    await visit.run()
    let code = try #require(visit.sync.recovery)
    #expect(code.hasPrefix("LV2."))
    await visit.run(entry: recoveryV1)
    #expect(visit.sync.rows == nil)
    await visit.run(entry: code)
    #expect(visit.sync.rows?.first?.state == .local)
    #expect(visit.host.withLock { $0 == nil })
    let replace = visit.api.itemReplace
    visit.api.itemReplace = { req in
        try replace(req); throw VaultSyncError.offline
    }
    await visit.run(visit.newItems)
    #expect(visit.sync.failure != nil)
    #expect(visit.sync.pendingResolution == .checking)
    visit.api.itemReplace = replace
    // Reread proves exact replacement landed and authenticates it.
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired })
    #expect(visit.sync.pendingResolution == nil)
    let row = try #require(visit.sync.rows?.first)
    #expect(row.state == .synced)
    await visit.run(.delete(row.id))
    #expect(visit.sync.rows?.first?.state == .local)
    let host = try #require(visit.host.withLock { $0 })
    #expect(host.deleted.isEmpty && host.records.isEmpty)
    #expect(try VaultItemsKey(code).open(host).isEmpty)
    #expect(visit.items.writes.withLock { $0 } == 0)
    visit.sync.close()
    #expect(visit.sync.rows == nil && visit.sync.recovery == nil)
}

@MainActor @Test func vaultOnlyCopiesTheReviewedRowsAfterADeletion() async throws {
    let visit = Visit()
    let host = try sharedVault()
    visit.host.withLock { $0 = host }
    visit.items.password.withLock { $0 = "fictional-secret" }
    visit.items.extraCount.withLock { $0 = 299 }
    await visit.run(entry: recoveryV1)
    let original = try #require(visit.sync.rows)
    let same = try #require(original.first { $0.state == .synced })
    let ids = original.filter(\.isNew).map(\.id)
    try #require(ids.count == 299)
    await visit.run(.delete(same.id))
    #expect(visit.sync.rows?.contains { $0.id == same.id } == false)
    await visit.run(.upload(ids[0]))
    #expect(visit.sync.failure == nil)
    await visit.run(.newItems([ids[1], ids[2]]))
    #expect(visit.sync.failure == nil)
    let after = try #require(visit.sync.rows)
    #expect(after.filter { $0.state == .synced }.count == 3)
    #expect(after.first { $0.name == "example.test" }?.state == .local)
    #expect(!visit.items.listedOnMain.withLock { $0 })
    let saved = visit.host.withLock { $0 }
    await visit.run(.newItems([ids[3], same.id]))
    #expect(visit.sync.failure != nil && visit.host.withLock { $0 } == saved)
}

@MainActor @Test func vaultLostReplyRetryAndDivergedReload() async throws {
    let visit = Visit()
    await visit.run()
    let code = try #require(visit.sync.recovery)
    await visit.run(entry: code)
    let replace = visit.api.itemReplace
    // Simulate lost write that did not land (exact old state remains).
    visit.api.itemReplace = { _ in throw VaultSyncError.offline }
    await visit.run(visit.newItems)
    #expect(visit.sync.pendingResolution == .checking)
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, retryIfUnchanged: false)
    #expect(visit.sync.pendingResolution == .retryable)
    visit.api.itemReplace = replace
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, retryIfUnchanged: true)
    #expect(visit.sync.pendingResolution == nil)
    #expect(visit.sync.rows?.first?.state == .synced)

    // Diverged state requires reload and preserves keys until dismissed.
    let key = try VaultItemsKey(code)
    let current = try #require(visit.host.withLock { $0 })
    visit.api.itemReplace = { _ in throw VaultSyncError.offline }
    let row = try #require(visit.sync.rows?.first)
    await visit.run(.delete(row.id))
    #expect(visit.sync.pendingResolution == .checking)
    visit.host.withLock {
        $0 = CodeSaves(
            vault: current.vault,
            records: current.records + [
                try! key.seal(
                    .login(
                        .init(
                            origin: SavedLogins.Origin(URL(string: "https://other.test"))!,
                            account: "other", password: "pw")))
            ],
            deleted: [])
    }
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired })
    #expect(visit.sync.pendingResolution == .needsReload)
    #expect(visit.sync.previousRecoveryKey == code)
}

@MainActor @Test func vaultConflictsAreExplicitAndBoundToBothCopies() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    await visit.run(entry: recoveryV1)
    #expect(visit.sync.rows?.count == 1)
    #expect(visit.sync.rows?.first?.state == .conflict)
    await visit.run(visit.newItems)
    let row = try #require(visit.sync.rows?.first)
    visit.items.password.withLock { $0 = "edited" }
    await visit.run(.download(row.id))
    #expect(visit.sync.failure != nil && visit.items.writes.withLock { $0 } == 0)
    await visit.run()
    let edited = try #require(visit.sync.rows?.first)
    let key = try VaultItemsKey(recoveryV1)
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

@MainActor @Test func vaultUnsupportedRemoteCardAndExpiredCardArePreservedVerbatim() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    // On Mac (cards: nil), only the login shows, but uploading it must keep the card's exact record untouched!
    await visit.run(entry: recoveryV1, cards: nil)
    #expect(visit.sync.rows?.count == 1)
    let row = try #require(visit.sync.rows?.first)
    await visit.run(.upload(row.id), cards: nil)
    let after = try #require(visit.host.withLock { $0 })
    #expect(after.deleted.isEmpty)
    #expect(after.records.contains(original.records[1]))
    #expect(after.records.count == 2)
}

@MainActor @Test func vaultRotationResealsAllLiveRecordsToV2AndForgetsOldRememberedKey() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    visit.sync.setRememberKey(true, current: { visit.paired })
    await visit.run(entry: recoveryV1, cards: nil)
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: original.vault) == true)
    visit.sync.beginRotation()
    let newCode = try #require(visit.sync.nextRecovery)
    #expect(newCode.hasPrefix("LV2."))
    #expect(visit.sync.previousRecoveryKey == recoveryV1)
    // Wrong confirmation refused, both keys remain.
    await visit.sync.confirmRotation(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: "wrong")
    #expect(visit.sync.isRotating && visit.sync.nextRecovery == newCode)
    await visit.sync.confirmRotation(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: newCode)
    #expect(!visit.sync.isRotating && visit.sync.keyVersion == "v2")
    let rotated = try #require(visit.host.withLock { $0 })
    let newKey = try VaultItemsKey(newCode)
    #expect(rotated.vault == newKey.vault && rotated.deleted.isEmpty)
    // Both login and unsupported card survived rotation!
    #expect(try newKey.open(rotated).count == 2)
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: original.vault) == false)
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: newKey.vault) == true)
}

@MainActor @Test func vaultResetRequiresSnapshotBindingAndNeverResetsLocalItems() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    await visit.run()
    #expect(visit.sync.needsKey && visit.sync.canReset)
    visit.sync.beginReset()
    let newCode = try #require(visit.sync.nextRecovery)
    // Stale snapshot blocks reset.
    visit.host.withLock { $0?.deleted = [] }
    await visit.sync.confirmReset(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: newCode)
    #expect(visit.sync.failure != nil && visit.sync.isResetting)
    // Restore original snapshot so reset succeeds.
    visit.host.withLock { $0 = original }
    await visit.sync.confirmReset(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: newCode)
    #expect(!visit.sync.isResetting && visit.sync.keyVersion == "v2")
    let after = try #require(visit.host.withLock { $0 })
    #expect(after.records.isEmpty && after.deleted.isEmpty)
    #expect(visit.items.password.withLock { $0 } == "local")
    #expect(visit.items.writes.withLock { $0 } == 0)
}

@MainActor @Test func vaultRememberedKeyInvalidationAndUnpairCleanup() async throws {
    let visit = Visit()
    let original = try sharedVaultV2()
    let v2 = try VaultItemsKey(version: .v2, data: Data(0..<32))
    visit.host.withLock { $0 = original }
    #expect(visit.keyStore.save(v2, for: visit.paired.target))
    // Failed look (faces unchanged) keeps the key.
    visit.keyItems.readStatus.withLock { $0 = errSecAuthFailed }
    let cancelled = await visit.keyStore.read(for: visit.paired.target, vault: v2.vault, reason: "Open")
    guard case .cancelled = cancelled else { Issue.record("Expected cancelled"); return }
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: v2.vault) == true)
    // Biometry change invalidates and deletes ONLY the remembered key.
    visit.keyItems.faces.withLock { $0 = Data([9, 9, 9]) }
    let gone = await visit.keyStore.read(for: visit.paired.target, vault: v2.vault, reason: "Open")
    guard case .gone = gone else { Issue.record("Expected gone"); return }
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: v2.vault) == false)
    // Unpair clears all remembered keys.
    #expect(visit.keyStore.save(v2, for: visit.paired.target))
    #expect(visit.keyStore.clearAll())
    #expect(visit.keyStore.presence(for: visit.paired.target, vault: v2.vault) == false)
}

@MainActor @Test func vaultFreshDeviceImportRequiresOwnerAndCurrentPairing() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    visit.items.password.withLock { $0 = nil }
    let denied = VaultSync(authenticate: { _ in false })
    await denied.run(
        api: visit.api, logins: SavedLogins(items: visit.items), cards: nil,
        current: { PairedLife(origin: testURL("https://computer.test"), generation: 1) },
        keySource: .manual(recoveryV1))
    #expect(denied.failure != nil && denied.rows == nil)
    await visit.run()
    #expect(visit.sync.needsKey && visit.sync.recovery == nil)
    await visit.run(entry: recoveryV1)
    #expect(visit.sync.rows?.first?.state == .computer)
    visit.generation += 1
    await visit.run(visit.newItems)
    #expect(visit.sync.failure != nil && visit.items.writes.withLock { $0 } == 0)
    await visit.run(entry: recoveryV1)
    await visit.run(visit.newItems)
    #expect(visit.sync.rows?.first?.state == .synced && visit.items.writes.withLock { $0 } == 1)
    #expect(!visit.items.listedOnMain.withLock { $0 })
}

@MainActor @Test func vaultDuplicateComputerRevisionsStayOutOfBulkSync() async throws {
    let visit = Visit()
    var host = try sharedVault()
    let key = try VaultItemsKey(recoveryV1)
    let login = try key.open(host)[0].item
    host.records.append(try key.seal(login))
    visit.host.withLock { $0 = host }
    visit.items.password.withLock { $0 = nil }
    await visit.run(entry: recoveryV1)
    #expect(visit.sync.rows?.map(\.state) == [.duplicate, .duplicate])
    await visit.run(visit.newItems)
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
    await visit.run(entry: recoveryV1)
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
    await visit.run(entry: recoveryV1)
    let row = try #require(visit.sync.rows?.first)
    await visit.run(.upload(row.id))
    #expect(visit.sync.rows?.first?.state == .synced)
    let after = try #require(visit.host.withLock { $0 })
    #expect(after.deleted.isEmpty)
    #expect(!after.records.contains(host.records[0]))
    #expect(after.records.contains(host.records[1]))
    #expect(visit.items.writes.withLock { $0 } == 0)
}

@MainActor @Test func vaultRotationAndResetRejectDisappearingComputerCopy() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    await visit.run(entry: recoveryV1, cards: nil)
    visit.sync.beginRotation()
    let rotationCode = try #require(visit.sync.nextRecovery)
    let replace = visit.api.itemReplace
    visit.api.itemReplace = { req in
        try replace(req)
        visit.host.withLock { $0 = nil }
    }
    await visit.sync.confirmRotation(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: rotationCode)
    #expect(visit.sync.failure == "Your Vault changed. Compare again.")

    visit.api.itemReplace = replace
    visit.host.withLock { $0 = original }
    await visit.run(entry: recoveryV1, cards: nil)
    visit.sync.beginReset()
    let resetCode = try #require(visit.sync.nextRecovery)
    visit.api.itemReplace = { req in
        try replace(req)
        visit.host.withLock { $0 = nil }
    }
    await visit.sync.confirmReset(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: resetCode)
    #expect(visit.sync.failure == "Your Vault changed. Compare again.")
}

@MainActor @Test func vaultResolvePendingRetryClearsStaleRowsOnPostFinishLocalFailure() async throws {
    let visit = Visit()
    await visit.run()
    let code = try #require(visit.sync.recovery)
    await visit.run(entry: code)
    #expect(visit.sync.rows?.first?.state == .local)
    let replace = visit.api.itemReplace
    visit.api.itemReplace = { _ in throw VaultSyncError.offline }
    await visit.run(visit.newItems)
    #expect(visit.sync.pendingResolution == .checking)
    #expect(visit.sync.rows?.first?.state == .local)

    let read = visit.api.itemRead
    let reads = Mutex(0)
    visit.api.itemRead = {
        reads.withLock { $0 += 1 }
        return try read()
    }
    visit.api.itemReplace = { req in
        try replace(req)
        visit.items.readStatus.withLock { $0 = errSecInteractionNotAllowed }
    }
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, retryIfUnchanged: true)
    #expect(reads.withLock { $0 } == 1)
    #expect(visit.host.withLock { $0 } != nil)
    #expect(visit.sync.pendingResolution == nil)
    #expect(visit.sync.rows == nil)
    #expect(!visit.sync.canReset)
    #expect(visit.sync.failure != nil)

    visit.items.readStatus.withLock { $0 = nil }
    visit.api.itemRead = read
    visit.api.itemReplace = replace
    await visit.run()
    #expect(visit.sync.failure == nil)
    #expect(visit.sync.rows?.first?.state == .synced)
}

@MainActor @Test func vaultCloudKeyIsOptInAndUnlocksOnlyAfterDeviceAuthentication() async throws {
    let visit = Visit()
    let original = try sharedVaultV2()
    let v2 = try VaultItemsKey(version: .v2, data: Data(0..<32))
    visit.host.withLock { $0 = original }

    // Off by default: unlocking manually never writes to iCloud Keychain.
    await visit.run(entry: v2.recovery)
    #expect(!visit.sync.hasCloudKey && !visit.sync.syncKeyInCloud)
    #expect(visit.cloudKeyStore.presence(for: v2.vault) == false)

    // Turning opt-in ON stores with synchronizable: true; turning OFF deletes with synchronizable: true.
    visit.sync.setSyncKeyInCloud(true)
    #expect(visit.sync.hasCloudKey && visit.sync.syncKeyInCloud)
    #expect(visit.cloudKeyStore.presence(for: v2.vault) == true)
    visit.sync.setSyncKeyInCloud(false)
    #expect(!visit.sync.hasCloudKey && !visit.sync.syncKeyInCloud)
    #expect(visit.cloudKeyStore.presence(for: v2.vault) == false)
    #expect(visit.cloudItems.deleteSynchronizableFlags.withLock { $0.allSatisfy { $0 == true } })

    // Re-enable for cross-device recovery check.
    visit.sync.setSyncKeyInCloud(true)
    #expect(visit.cloudKeyStore.presence(for: v2.vault) == true)

    // Unpairing clears local remembered keys only and leaves iCloud Keychain intact.
    #expect(visit.keyStore.clearAll())
    #expect(visit.cloudKeyStore.presence(for: v2.vault) == true)

    // Auth failure blocks cloud key unlock completely.
    let denied = Visit(authenticate: { _ in false })
    denied.host.withLock { $0 = original }
    #expect(denied.cloudKeyStore.save(v2))
    await denied.run(useCloud: true)
    #expect(denied.sync.failure != nil && denied.sync.rows == nil)

    // New device discovers cloud key by vault ID and unlocks it after device authentication.
    let newPhone = Visit()
    newPhone.host.withLock { $0 = original }
    #expect(newPhone.cloudKeyStore.save(v2))
    await newPhone.run()
    #expect(newPhone.sync.needsKey && newPhone.sync.hasCloudKey && !newPhone.sync.syncKeyInCloud)
    await newPhone.run(useCloud: true)
    #expect(!newPhone.sync.needsKey && newPhone.sync.hasCloudKey && newPhone.sync.syncKeyInCloud)
    #expect(newPhone.sync.rows?.count == 1)

    // Closing resets cloud flags.
    newPhone.sync.close()
    #expect(!newPhone.sync.hasCloudKey && !newPhone.sync.syncKeyInCloud)

    // New vault creation with opt-in enabled saves the fresh key to iCloud Keychain on confirmation.
    let fresh = Visit()
    await fresh.run()
    let freshCode = try #require(fresh.sync.recovery)
    let freshKey = try VaultItemsKey(freshCode)
    fresh.sync.setSyncKeyInCloud(true)
    await fresh.run(entry: freshCode)
    #expect(fresh.sync.hasCloudKey && fresh.sync.syncKeyInCloud)
    #expect(fresh.cloudKeyStore.presence(for: freshKey.vault) == true)
}

@MainActor @Test func vaultCloudKeyHydratesOnManualUnlockAndRejectsMismatchedVault() async throws {
    let original = try sharedVaultV2()
    let v2 = try VaultItemsKey(version: .v2, data: Data(0..<32))
    let other = VaultItemsKey(version: .v2)

    // Mismatched vault key stored under host.vault is rejected and removed.
    let mismatch = Visit()
    mismatch.host.withLock { $0 = original }
    mismatch.cloudItems.stored.withLock { $0[v2.vault] = (Data(other.recovery.utf8), nil, true) }
    await mismatch.run(useCloud: true)
    #expect(mismatch.sync.needsKey && !mismatch.sync.hasCloudKey)
    #expect(mismatch.sync.failure == "Your recovery key isn’t in iCloud Keychain. Type it instead.")
    #expect(mismatch.cloudKeyStore.presence(for: v2.vault) == false)

    // Manual unlock on another device hydrates syncKeyInCloud from existing cloud key.
    let deviceB = Visit()
    deviceB.host.withLock { $0 = original }
    #expect(deviceB.cloudKeyStore.save(v2))
    await deviceB.run(entry: v2.recovery)
    #expect(deviceB.sync.hasCloudKey && deviceB.sync.syncKeyInCloud)
}

@MainActor @Test func vaultCloudKeyRotationAndResetKeepOldKeyUntilConfirmed() async throws {
    let visit = Visit()
    let original = try sharedVault()
    visit.host.withLock { $0 = original }
    await visit.run(entry: recoveryV1, cards: nil)
    visit.sync.setSyncKeyInCloud(true)
    #expect(visit.cloudKeyStore.presence(for: original.vault) == true)

    // Unconfirmed rotation leaves old cloud key untouched until resolvePending proves replacement landed.
    visit.sync.beginRotation()
    let newCode = try #require(visit.sync.nextRecovery)
    let newKey = try VaultItemsKey(newCode)
    let replace = visit.api.itemReplace
    visit.api.itemReplace = { req in
        try replace(req)
        throw VaultSyncError.offline
    }
    await visit.sync.confirmRotation(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired }, entry: newCode)
    #expect(visit.sync.pendingResolution == .checking)
    #expect(visit.cloudKeyStore.presence(for: original.vault) == true)
    #expect(visit.cloudKeyStore.presence(for: newKey.vault) == false)

    // Confirming via resolvePending saves newKey and removes old vault's cloud key.
    visit.api.itemReplace = replace
    await visit.sync.resolvePending(
        api: visit.api, logins: SavedLogins(items: visit.items, hasPasscode: { true }), cards: nil,
        current: { visit.paired })
    #expect(visit.sync.pendingResolution == nil)
    #expect(visit.cloudKeyStore.presence(for: newKey.vault) == true)
    #expect(visit.cloudKeyStore.presence(for: original.vault) == false)

    // Reset from needsKeyView (syncKeyInCloud OFF) still deletes the wiped vault's cloud key without saving a new one.
    let resetVisit = Visit()
    let rotated = try #require(visit.host.withLock { $0 })
    resetVisit.host.withLock { $0 = rotated }
    #expect(resetVisit.cloudKeyStore.save(newKey))
    await resetVisit.run()
    #expect(resetVisit.sync.needsKey && resetVisit.sync.hasCloudKey && !resetVisit.sync.syncKeyInCloud)
    resetVisit.sync.beginReset()
    let resetCode = try #require(resetVisit.sync.nextRecovery)
    let resetKey = try VaultItemsKey(resetCode)
    await resetVisit.sync.confirmReset(
        api: resetVisit.api, logins: SavedLogins(items: resetVisit.items, hasPasscode: { true }), cards: nil,
        current: { resetVisit.paired }, entry: resetCode)
    #expect(!resetVisit.sync.isResetting)
    #expect(resetVisit.cloudKeyStore.presence(for: newKey.vault) == false)
    #expect(resetVisit.cloudKeyStore.presence(for: resetKey.vault) == false)
}

@Test func vaultItemsKeyNormalizesWhitespaceAndLineBreaks() throws {
    let key = try VaultItemsKey(version: .v2, data: Data(0..<32))
    let groups = key.recovery.dropFirst(4).split(separator: ".").map(String.init)
    let spaced = "  LV2. " + groups.joined(separator: " ") + "  \n"
    let grid = "LV2.\n\(groups[0]) \(groups[1])\n\(groups[2]) \(groups[3])\n\(groups[4]) \(groups[5])\n"
    #expect(try VaultItemsKey(spaced).vault == key.vault)
    #expect(try VaultItemsKey(grid).vault == key.vault)
    #expect(try VaultItemsKey("  \(recoveryV1)\n").vault == (try VaultItemsKey(recoveryV1)).vault)
    // One wrong character still fails.
    var bad = Array(grid)
    if let lastIndex = bad.lastIndex(where: { $0.isLetter || $0.isNumber }) {
        bad[lastIndex] = bad[lastIndex] == "A" ? "B" : "A"
    }
    #expect(throws: (any Error).self) { try VaultItemsKey(String(bad)) }
}

@MainActor @Test func vaultSyncPayloadTooLargeStaysOnReviewWithoutPendingWrite() async throws {
    let visit = Visit()
    await visit.run()
    let code = try #require(visit.sync.recovery)
    let spaced = "  " + code.replacingOccurrences(of: ".", with: " ").replacingOccurrences(of: "LV2 ", with: "LV2. ")
    await visit.run(entry: spaced)
    let initialRows = try #require(visit.sync.rows)
    #expect(initialRows.first?.name == "example.test")
    #expect(initialRows.first?.detail == "demo@example.test")
    #expect(initialRows.first?.state == .local)

    visit.api.itemReplace = { _ in throw VaultSyncPayloadTooLarge() }
    await visit.run(visit.newItems)
    #expect(visit.sync.pendingResolution == nil)
    #expect(visit.sync.rows == initialRows)
    #expect(visit.sync.failure == "Your computer’s Vault is full. Delete a computer copy before adding more.")
}

@Test func retainedSessionDecodesFractionalLastUsedAt() throws {
    let json =
        #"{"id":"s1","origin":"https://www.shop.example","account":"sam@mail.example","state":"active","lastUsedAt":"2026-12-28T09:41:12.345Z"}"#
    let session = try JSONDecoder.json().decode(SiteSignIn.RetainedSession.self, from: Data(json.utf8))
    #expect(session.siteLabel == "shop.example")
    #expect(session.lastUsedAt == "2026-12-28T09:41:12.345Z")
    #expect(session.lastUsedDate != nil)
}
