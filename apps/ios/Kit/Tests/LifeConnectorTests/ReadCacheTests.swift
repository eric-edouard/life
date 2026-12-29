@testable import LifeCache
@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing

@Test func settingsCacheExcludesActivityAndItsVersion() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "reads-\(UUID())")
    let cache = ReadCache(directory: directory)
    defer { cache.clear() }
    let raw = #"{"version":"old","aiOverview":{"privacy":{"events":["attempt"]},"other":true},"settings":[]}"#
    let file = directory.appending(path: "read_settings.json")
    await cache.writeGate().store(raw, key: "read_settings")
    let disk = try Data(contentsOf: file)
    let expected = try #require(JSONSerialization.jsonObject(with: disk) as? [String: Any])
    #expect(expected["version"] == nil)
    #expect(expected["aiOverview"] as? [String: Bool] == ["other": true])
    #expect(expected["settings"] != nil)
    try Data(raw.utf8).write(to: file)
    let hydrated = try #require(cache.load("read_settings"))
    #expect(!hydrated.text.contains("privacy"))
    #expect(!hydrated.text.contains("version"))
    #expect(hydrated.text.contains("other"))
}

@Test func theCacheKeepsEachReadsLastTextAndWhen() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "reads-\(UUID())"))
    #expect(cache.load("read_pending_owner_requests") == nil)
    cache.store(#"{"total":1}"#, key: "read_pending_owner_requests")
    cache.store(#"{"total":2}"#, key: "read_pending_owner_requests")
    cache.store("matter", key: "read_matter/../x")
    let kept = try #require(cache.load("read_pending_owner_requests"))
    #expect(kept.text == #"{"total":2}"#)
    #expect(abs(kept.at.timeIntervalSinceNow) < 60)
    #expect(cache.load("read_matter/../x")?.text == "matter")
    cache.clear()
    #expect(cache.load("read_pending_owner_requests") == nil)
}

@MainActor @Test func writeGatePersistsOffTheMainThreadAndAbortsAfterClear() async throws {
    let ranOnMain = Mutex<Bool?>(nil)
    let directory = FileManager.default.temporaryDirectory.appending(path: "reads-offmain-\(UUID())")
    let cache = ReadCache(
        directory: directory,
        files: {
            ranOnMain.withLock { if $0 == nil { $0 = Thread.isMainThread } }
            return .default
        })
    defer { cache.clear() }
    let asked = Date(timeIntervalSince1970: 1_790_000_123)
    let gate = cache.writeGate()
    await gate.store(#"{"ok":true}"#, key: "read_settings", asked: asked)
    #expect(ranOnMain.withLock { $0 } == false)
    let kept = try #require(cache.load("read_settings"))
    #expect(kept.text == #"{"ok":true}"#)
    #expect(abs(kept.at.timeIntervalSince(asked)) < 1)

    // A clear captured after writeGate() must prevent the stale off-main write from landing or recreating the folder.
    let staleGate = cache.writeGate()
    let copy = cache
    copy.clear()
    await staleGate.store(#"{"stale":true}"#, key: "read_settings", asked: asked)
    #expect(cache.load("read_settings") == nil)
    #expect(!FileManager.default.fileExists(atPath: directory.path))
}

private func makeGate() -> (wait: @Sendable () async -> Void, open: @Sendable () -> Void) {
    let pair: (stream: AsyncStream<Void>, continuation: AsyncStream<Void>.Continuation) =
        AsyncStream<Void>.makeStream()
    return (
        wait: { for await _ in pair.stream { return } },
        open: { pair.continuation.yield() }
    )
}

@MainActor @Test(.timeLimit(.minutes(1)))
internal func staleDecodeNeverWritesToDiskCacheAfterPairingChanges() async throws {
    let cache: ReadCache = .init(
        directory: FileManager.default.temporaryDirectory.appending(path: "reads-\(UUID())"))
    defer { cache.clear() }
    let generation: PairingGeneration = .init()
    let pairingA: Int = generation.current
    let initialAt: Date = .init(timeIntervalSince1970: 1_790_000_000)

    // `LifeStore.load`'s path: decoded under the pairing its read began in, then kept only on a value.
    @MainActor func decodeAndKeep(
        _ text: String, asked: Date, pairing: Int,
        parse: @escaping @Sendable (String) async throws -> String
    ) async throws -> String? {
        guard let value = try await generation.decoded(text, since: pairing, parse: parse) else { return nil }
        cache.store(text, key: "read_life_conversation", asked: asked)
        return value
    }

    // Same-generation decode writes and returns cleanly.
    let first: String? = try await decodeAndKeep("fresh-a", asked: initialAt, pairing: pairingA) { text in text }
    #expect(first == "fresh-a")
    #expect(cache.load("read_life_conversation")?.text == "fresh-a")

    // Start a slow off-main-actor decode under pairing A, then switch to pairing B before decode finishes.
    let started: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
    let release: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
    let inFlightA: Task<String?, any Error> = Task {
        try await decodeAndKeep("block-me", asked: initialAt.addingTimeInterval(1), pairing: pairingA) { text in
            started.open()
            await release.wait()
            return text
        }
    }
    defer {
        release.open()
        inFlightA.cancel()
    }
    await started.wait()
    // Switch to pairing B: clear cache, advance generation, and store B's fresh read.
    cache.clear()
    generation.next()
    let pairingB: Int = generation.current
    let fromB: String? = try await decodeAndKeep(
        "fresh-b", asked: initialAt.addingTimeInterval(2), pairing: pairingB
    ) { text in text }
    #expect(fromB == "fresh-b")
    // Release pairing A's off-main-actor decode: it must return nil and leave B's disk cache untouched.
    release.open()
    let staleResult: String? = try await inFlightA.value
    #expect(staleResult == nil)
    #expect(cache.load("read_life_conversation")?.text == "fresh-b")
}

/// Regression case `stale-decode-throws-nil`: a decode that fails after another pairing began is nil, never its error.
@MainActor @Test(.timeLimit(.minutes(1)))
internal func aStaleDecodesFailureIsNilNotThrown() async throws {
    struct Broken: Error {}
    let generation: PairingGeneration = .init()
    let began: Int = generation.current
    let started: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
    let release: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
    let decoding: Task<Int?, any Error> = Task {
        try await generation.decoded("x", since: began) { _ -> Int in
            started.open()
            await release.wait()
            throw Broken()
        }
    }
    defer {
        release.open()
        decoding.cancel()
    }
    await started.wait()
    generation.next()
    release.open()
    #expect(try await decoding.value == nil)
}

/// Regression case `stale-decode-cooperative-pool`: pausing more concurrent decodes than CPU cores never pins Swift's
/// cooperative thread pool or starves a fresh decode on a small runner.
@MainActor @Test(.timeLimit(.minutes(1)))
internal func concurrentPausedStaleDecodesNeverStarveCooperativePool() async throws {
    struct Broken: Error {}
    let generation: PairingGeneration = .init()
    let pairingA: Int = generation.current
    let minCoreMultiplier: Int = 4
    let oversubscribeFactor: Int = 2
    let pausedCount: Int = max(ProcessInfo.processInfo.activeProcessorCount, minCoreMultiplier) * oversubscribeFactor
    var startedGates: [(wait: @Sendable () async -> Void, open: @Sendable () -> Void)] = []
    var releaseGates: [(wait: @Sendable () async -> Void, open: @Sendable () -> Void)] = []
    var tasks: [Task<String?, any Error>] = []

    for index in 0..<pausedCount {
        let started: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
        let release: (wait: @Sendable () async -> Void, open: @Sendable () -> Void) = makeGate()
        let shouldThrow: Bool = index.isMultiple(of: oversubscribeFactor)
        startedGates.append(started)
        releaseGates.append(release)
        let task: Task<String?, any Error> = Task {
            try await generation.decoded("stale-\(index)", since: pairingA) { text in
                started.open()
                await release.wait()
                if shouldThrow { throw Broken() }
                return text
            }
        }
        tasks.append(task)
    }
    defer {
        for release in releaseGates { release.open() }
        for task in tasks { task.cancel() }
    }

    for started in startedGates { await started.wait() }
    generation.next()
    let pairingB: Int = generation.current
    let fresh: String? = try await generation.decoded("fresh", since: pairingB) { text in text }
    #expect(fresh == "fresh")

    for release in releaseGates { release.open() }
    for task in tasks {
        #expect(try await task.value == nil)
    }
}

/// Regression case `messaging-phone-speed`: page one is encrypted, authenticated and bound to its pairing.
@Test func encryptedChatListCacheRejectsOtherKeysAndTampering() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "chat-cache-\(UUID())")
    let pairing = credentials(host: newHost()).endpoint
    let secret = Data(repeating: 7, count: 32)
    let cache = ReadCache(directory: directory, secret: secret, pairing: pairing)
    defer { cache.clear() }
    cache.store("private list text", key: "page-one", asked: epoch)
    #expect(cache.load("page-one")?.text == "private list text")
    let file = directory.appending(path: "page-one.json")
    let bytes = try Data(contentsOf: file)
    #expect(!String(decoding: bytes, as: UTF8.self).contains("private list text"))
    #expect(try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    #expect(
        ReadCache(directory: directory, secret: Data(repeating: 8, count: 32), pairing: pairing).load("page-one") == nil
    )
    var damaged = bytes
    damaged[damaged.count - 1] ^= 1
    try damaged.write(to: file)
    #expect(cache.load("page-one") == nil)
}

/// Regression case `messaging-phone-speed`: a cold launch draws page one and validates its held version.
@Test @MainActor func chatListLoadsEncryptedPageOneThenReadsIfNot() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "chat-cache-\(UUID())")
    let cache = ReadCache(
        directory: directory, secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
    defer { cache.clear() }
    let life = FakeLife()
    life.listed = { _ in try listText(["orchard"], version: "cached-version") }
    let first = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    first.list.didRead = {}
    await first.list.refresh()
    let second = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    second.list.didRead = {}
    #expect(second.list.rows.map(\.name) == ["Chat orchard"])
    #expect(second.list.read.phase == .unreachable)
    await second.list.refresh()
    #expect(life.listAsks.withLock { $0.last?.ifNot } == "cached-version")
    second.startOver()
    #expect(cache.load("chat-list-false-chat-") == nil)
}

/// Regression case `messaging-phone-speed`: invalidations and a local hide discard encrypted page one on disk.
@Test @MainActor func deletionsAndHidesClearTheEncryptedListCache() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "invalidated-list-\(UUID())")
    let cache = ReadCache(
        directory: directory, secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
    defer { cache.clear() }
    let life = FakeLife()
    life.listed = { _ in throw MCPError.unreachable }  // A failed reread must not resurrect the deleted preview.
    let store = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    store.list.didRead = {}
    for change in ["edit", "marks", "reread"] {
        cache.store("private list text", key: "page-one")
        #expect(cache.load("page-one") != nil)
        await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["\#(change)"],"chat":null}]"#))
        #expect(cache.load("page-one") == nil)
    }
    cache.store("private list text", key: "page-one")
    let page = try ChatPage.parsed(wireText("life/read_messaging_chat_page.json"))
    #expect(await store.list.hide(try #require(page.messages.first)))
    #expect(cache.load("page-one") == nil)
}

/// The other row mode shows its page kept on disk at once; a filter's page is never kept there; an edit drops what is
/// held on disk and here, so nothing deleted comes back with the next filter.
@Test @MainActor func aModePickedShowsItsKeptPageAndAnEditDropsEveryHeldRow() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "chat-cache-\(UUID())")
    let cache = ReadCache(
        directory: directory, secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
    defer { cache.clear() }
    cache.store(try listText(["orchard"]), key: "chat-list-false-chat-")
    cache.store(try listText(["harbour"]), key: "chat-list-false-person-")
    let life = FakeLife()
    let whole = Held<String>()
    let filtered = try listText(["lagoon"])
    life.listed = { ask in ask.sources == nil ? try await whole.wait() : filtered }
    let store = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    let list = store.list
    list.didRead = { /* no longer watched */  }
    let picked = Task { await list.show(by: .person) }
    try await until { whole.waiting == 1 }
    #expect(list.rows.map(\.name) == ["Chat harbour"])
    whole.give(.success(try listText(["harbour", "meadow"])))
    await picked.value

    await list.filter(["whatsapp"])
    #expect(list.rows.map(\.name) == ["Chat lagoon"])
    #expect(cache.load("chat-list-false-person-")?.text.contains("meadow") == true)

    await store.apply(try facts(#"[{"at":"2026-12-09T10:00:00Z","changes":["edit"],"chat":null}]"#))
    #expect(cache.load("chat-list-false-person-") == nil && cache.load("chat-list-false-chat-") == nil)
    let back = Task { await list.filter(nil) }
    try await until { whole.waiting == 1 }
    #expect(list.rows.map(\.name) == ["Chat lagoon"])
    whole.give(.success(try listText(["harbour"])))
    await back.value
    #expect(list.rows.map(\.name) == ["Chat harbour"])
}

@Test("pending-thread-survives-cache-pruning") func reloadableCacheIsBoundedButDurableWorkIsNeverEvicted() throws {
    let directory = URL.temporaryDirectory.appending(path: "read-bounds-\(UUID())")
    defer { try? FileManager.default.removeItem(at: directory) }
    let cache = ReadCache(directory: directory)
    cache.store("durable pending answers", key: "queued_answers", asked: .distantPast)
    cache.store("durable pending asks", key: "thread", asked: .distantPast)
    for index in 0..<100 {
        cache.store("read \(index)", key: "read_\(index)", asked: Date(timeIntervalSince1970: Double(index)))
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path).count == ReadCache.maxFiles + 2)
    #expect(cache.load("queued_answers")?.text == "durable pending answers")
    #expect(cache.load("read_0") == nil)
    #expect(cache.load("read_99")?.text == "read 99")
    cache.store(String(repeating: "x", count: Int(ReadCache.maxBytes) + 1), key: "oversized")
    #expect(cache.load("oversized") == nil)
    #expect(cache.load("queued_answers") != nil)
    #expect(cache.load("thread")?.text == "durable pending asks")
}
