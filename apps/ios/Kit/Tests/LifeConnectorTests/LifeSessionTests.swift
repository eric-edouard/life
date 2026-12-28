@testable import LifeTransport
@testable import LifeWire
import Foundation
import MacLink
import Synchronization
import Testing
import Wire

@Test func tenCallsWithAnExpiredTokenMakeOneRefresh() async throws {
    let host = newHost()
    let refreshes = Mutex(0)
    let session = Stub.session(host: host) { _ in
        refreshes.withLock { $0 += 1 }
        return tokenReply(access: "access-2")
    }
    let store = MemoryStore(credentials(host: host, expiresIn: 30))
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let bearers = try await withThrowingTaskGroup(of: String.self) { group in
        for _ in 0..<10 { group.addTask { try await life.bearer() } }
        return try await group.reduce(into: []) { $0.append($1) }
    }
    #expect(bearers == Array(repeating: "access-2", count: 10))
    #expect(refreshes.withLock { $0 } == 1)
    #expect(store.load()?.tokens.refresh == "refresh-2")
    // A token with time left is used as it is.
    #expect(try await life.bearer() == "access-2")
    #expect(refreshes.withLock { $0 } == 1)
}

@Test func aRefusedTokenIsReplacedOnceNoMatterHowManyAsk() async throws {
    let host = newHost()
    let refreshes = Mutex(0)
    let session = Stub.session(host: host) { _ in
        refreshes.withLock { $0 += 1 }
        return tokenReply(access: "access-2")
    }
    let life = LifeSession(
        store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    #expect(try await life.refreshed(rejecting: "access-1") == "access-2")
    // The second caller was refused the same token: it takes the new one.
    #expect(try await life.refreshed(rejecting: "access-1") == "access-2")
    #expect(refreshes.withLock { $0 } == 1)
}

@Test func lifeRefusingTheRefreshTokenKeepsThePairingAndRecovers() async throws {
    let host = newHost()
    let refused = Mutex(true)
    let session = Stub.session(host: host) { _ in
        refused.withLock { $0 }
            ? .json(#"{"error":"invalid_grant"}"#, status: 400)
            : tokenReply(access: "access-2", refresh: "refresh-2")
    }
    let initial = credentials(host: host, expiresIn: 0)
    let store = MemoryStore(initial)
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    await #expect(throws: MCPError.unknownPhone) { try await life.bearer() }
    #expect(store.load() == initial)
    refused.withLock { $0 = false }
    #expect(try await life.bearer() == "access-2")
    #expect(store.load()?.tokens.refresh == "refresh-2")
    #expect(store.load()?.endpoint == initial.endpoint)
}

@Test func aRefusedRefreshKeepsThePairingWhenAnotherProcessSavedNewerTokens() async throws {
    let host = newHost()
    let store = MemoryStore(credentials(host: host, expiresIn: 0))
    // Another process (the notification extension) refreshed first: Life refuses this one, the store holds its tokens.
    let session = Stub.session(host: host) { _ in
        store.save(
            LifeCredentials(
                endpoint: credentials(host: host).endpoint,
                tokens: LifeTokens(access: "access-9", refresh: "refresh-9", expiresAt: epoch.addingTimeInterval(3600)))
        )
        return .json(#"{"error":"invalid_grant"}"#, status: 400)
    }
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    // Every caller waiting on that refresh keeps the pairing, not only the one that started it.
    let bearers = try await withThrowingTaskGroup(of: String.self) { group in
        for _ in 0..<3 { group.addTask { try await life.bearer() } }
        return try await group.reduce(into: []) { $0.append($1) }
    }
    #expect(bearers == Array(repeating: "access-9", count: 3))
    #expect(store.load()?.tokens.refresh == "refresh-9")
}

@Test func aRefreshFailingForAnyOtherReasonKeepsThePairing() async throws {
    for reply in [Reply.json("bad gateway", status: 502), .json("<html>proxy</html>", status: 400)] {
        let host = newHost()
        let session = Stub.session(host: host) { _ in reply }
        let store = MemoryStore(credentials(host: host, expiresIn: 0))
        let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        await #expect(throws: MCPError.failed("Life gave no tokens (\(reply.status)).")) { try await life.bearer() }
        #expect(store.load() != nil)
    }
}

/// Regression (#1638): a refresh failing because the Mac link key is unavailable (locked Keychain -> cannotConnectToHost)
/// surfaces unreachable and keeps the stored pairing tokens intact.
@Test internal func aRefreshFailingWithNoMacLinkKeyKeepsThePairing() async throws {
    let host: String = newHost()
    let session: URLSession = Stub.session(host: host) { _ in Reply(failure: .cannotConnectToHost) }
    let store: MemoryStore = .init(credentials(host: host, expiresIn: 0))
    let oauth: LifeOAuth = .init(session: session) { epoch }
    let life: LifeSession = .init(store: store, oauth: oauth) { epoch }
    await #expect(throws: MCPError.unreachable) { try await life.bearer() }
    #expect(store.load()?.tokens.refresh == "refresh-1")
}

/// Regression case `messaging-phone-speed`: a 401 reloads another process's credentials before refreshing.
@Test func a401ReloadsCredentialsSavedByTheExtension() async throws {
    final class CachedTokens: TokenStore {
        let disk: MemoryStore
        let held: MemoryStore
        init(_ value: LifeCredentials) { disk = MemoryStore(value); held = MemoryStore(value) }
        func load() -> LifeCredentials? { held.load() }
        func reload() -> LifeCredentials? {
            if let value = disk.load() { held.save(value) }
            return held.load()
        }
        func save(_ value: LifeCredentials) -> Bool { disk.save(value) && held.save(value) }
        func clear() { disk.clear(); held.clear() }
    }
    let original = credentials(host: newHost())
    let store = CachedTokens(original)
    let life = LifeSession(store: store, now: { epoch })
    #expect(try await life.bearer() == original.tokens.access)
    store.disk.save(
        LifeCredentials(
            endpoint: original.endpoint,
            tokens: LifeTokens(
                access: "extension-token", refresh: "extension-refresh", expiresAt: epoch.addingTimeInterval(3600))))
    #expect(try await life.refreshed(rejecting: original.tokens.access) == "extension-token")
}

@Test internal func failedKeychainSaveLeavesPreviousDefaultsEndpointUntouched() throws {
    let suite: String = "life-token-save-failure-\(UUID().uuidString)"
    let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let stored: Mutex<String?> = .init(nil)
    let shouldSave: Mutex<Bool> = .init(true)
    let token: LifeToken = .init(
        defaults: defaults,
        readKeychain: { _ in stored.withLock { $0 } },
        saveKeychain: { value, _ in
            guard shouldSave.withLock({ $0 }) else { return false }
            stored.withLock { $0 = value }
            return true
        },
        deleteKeychain: { _ in stored.withLock { $0 = nil } }, destination: .phone
    )
    let first: LifeCredentials = credentials(host: newHost(), access: "access-first")
    let second: LifeCredentials = credentials(host: newHost(), access: "access-second")
    #expect(token.save(first))
    #expect(token.load() == first)

    shouldSave.withLock { $0 = false }
    #expect(!token.save(second))

    let rawEndpoint: Data = try #require(defaults.data(forKey: LifeToken.endpointKey))
    let decodedEndpoint: LifeEndpoint = try JSONDecoder.json().decode(LifeEndpoint.self, from: rawEndpoint)
    #expect(decodedEndpoint == first.endpoint)
    #expect(token.load() == first)
    #expect(token.reload() == first)
}

@Test internal func failedStoreSaveDuringRefreshDoesNotClearPairing() async throws {
    final class FailingSaveStore: TokenStore {
        private let held: Mutex<LifeCredentials?>
        let clearCount: Mutex<Int> = .init(0)
        let saveCount: Mutex<Int> = .init(0)

        init(_ value: LifeCredentials) { held = Mutex(value) }
        deinit { /* no cleanup needed */  }
        func load() -> LifeCredentials? { held.withLock { $0 } }
        func save(_: LifeCredentials) -> Bool {
            saveCount.withLock { $0 += 1 }
            return false
        }
        func clear() {
            clearCount.withLock { $0 += 1 }
            held.withLock { $0 = nil }
        }
    }

    let host: String = newHost()
    let session: URLSession = Stub.session(host: host) { _ in tokenReply(access: "access-refreshed") }
    let original: LifeCredentials = credentials(host: host, expiresIn: 0)
    let store: FailingSaveStore = .init(original)
    let life: LifeSession = .init(
        store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })

    let bearer: String = try await life.bearer()
    #expect(bearer == "access-refreshed")
    #expect(store.saveCount.withLock { $0 } == 1)
    #expect(store.clearCount.withLock { $0 } == 0)
    #expect(store.load() == original)
}

@Test func failedSavesNeverSpendTheUnsavedSuccessorAcrossProcesses() async throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    let lock = URL.temporaryDirectory.appending(path: suite)
    defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: lock) }
    let item = Mutex<String?>(nil)
    let writable = Mutex(true)
    func store() -> LifeToken {
        LifeToken(
            defaults: defaults, readKeychain: { _ in item.withLock { $0 } },
            saveKeychain: { value, _ in
                guard writable.withLock({ $0 }) else { return false }
                item.withLock { $0 = value }
                return true
            }, deleteKeychain: { _ in item.withLock { $0 = nil } }, destination: .phone)
    }
    let host = newHost()
    let original = credentials(host: host, expiresIn: 0)
    #expect(store().save(original))
    let spent = Mutex<[String]>([])
    let session = Stub.session(host: host) { request in
        let token = request.form["refresh_token"] ?? ""
        spent.withLock { $0.append(token) }
        return tokenReply(access: "access-2")
    }
    func process() -> LifeSession {
        LifeSession(store: store(), lockURL: lock, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    }
    let app = process()
    let notification = process()
    writable.withLock { $0 = false }
    #expect(try await app.bearer() == "access-2")
    #expect(try await notification.bearer() == "access-2")
    #expect(store().load() == original)
    writable.withLock { $0 = true }
    #expect(try await process().bearer() == "access-2")
    #expect(store().load()?.tokens.refresh == "refresh-2")
    #expect(try await app.bearer() == "access-2")
    #expect(spent.withLock { $0 } == Array(repeating: "refresh-1", count: 3))
}
