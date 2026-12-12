@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing

private struct BlockingRead: ParsedRead, Equatable {
    let value: String

    /// Synchronization hooks used only by `staleDecodeNeverWritesToDiskCacheAfterPairingChanges`.
    static let started = Mutex<AsyncStream<Void>.Continuation?>(nil)
    static let gate = DispatchSemaphore(value: 0)

    static func parsed(_ text: String) throws -> BlockingRead {
        if text == "block-me" {
            started.withLock {
                $0?.yield()
                $0?.finish()
            }
            gate.wait()
        }
        return BlockingRead(value: text)
    }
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

/// `LifeStore.load`'s path: decoded under the pairing its read began in, then kept only on a value.
@MainActor private func decodeAndKeep(
    _ text: String, in cache: ReadCache, asked: Date, generation: PairingGeneration, pairing: Int
) async throws -> BlockingRead? {
    guard let value = try await generation.decoded(text, since: pairing, parse: BlockingRead.parsed) else { return nil }
    cache.store(text, key: "read_life_conversation", asked: asked)
    return value
}

@MainActor @Test func staleDecodeNeverWritesToDiskCacheAfterPairingChanges() async throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "reads-\(UUID())"))
    defer { cache.clear() }
    let generation = PairingGeneration()
    let pairingA = generation.current
    let t0 = Date(timeIntervalSince1970: 1_790_000_000)

    // Same-generation decode writes and returns cleanly.
    let ok = try await decodeAndKeep("fresh-a", in: cache, asked: t0, generation: generation, pairing: pairingA)
    #expect(ok == BlockingRead(value: "fresh-a"))
    #expect(cache.load("read_life_conversation")?.text == "fresh-a")

    // Start a slow off-main-actor decode under pairing A, then switch to pairing B before decode finishes.
    let (startedStream, startedCont) = AsyncStream<Void>.makeStream()
    BlockingRead.started.withLock { $0 = startedCont }
    let inFlightA = Task {
        try await decodeAndKeep(
            "block-me", in: cache, asked: t0.addingTimeInterval(1), generation: generation, pairing: pairingA)
    }
    for await _ in startedStream { break }
    var released = false
    defer { if !released { BlockingRead.gate.signal() } }
    // Switch to pairing B: clear cache, advance generation, and store B's fresh read.
    cache.clear()
    generation.next()
    let pairingB = generation.current
    let fromB = try await decodeAndKeep(
        "fresh-b", in: cache, asked: t0.addingTimeInterval(2), generation: generation, pairing: pairingB)
    #expect(fromB == BlockingRead(value: "fresh-b"))
    // Release pairing A's off-main-actor decode: it must return nil and leave B's disk cache untouched.
    released = true
    BlockingRead.gate.signal()
    let staleResult = try await inFlightA.value
    #expect(staleResult == nil)
    #expect(cache.load("read_life_conversation")?.text == "fresh-b")
}

/// Regression case `stale-decode-throws-nil`: a decode that fails after another pairing began is nil, never its error.
@MainActor @Test func aStaleDecodesFailureIsNilNotThrown() async throws {
    struct Broken: Error {}
    let generation = PairingGeneration()
    let began = generation.current
    let (started, startedCont) = AsyncStream<Void>.makeStream()
    let gate = DispatchSemaphore(value: 0)
    let decoding = Task {
        try await generation.decoded("x", since: began) { _ -> Int in
            startedCont.yield()
            startedCont.finish()
            gate.wait()
            throw Broken()
        }
    }
    for await _ in started { break }
    generation.next()
    gate.signal()
    #expect(try await decoding.value == nil)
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
