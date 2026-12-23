import LifeCache
@testable import LifeMessaging
@testable import LifeReadState
import LifeTransport
import Foundation
import Synchronization
import Testing

private let kept = "00000000000000000000000000000a02"
private let gone = "00000000000000000000000000000b01"

private func folder() -> URL { URL.temporaryDirectory.appending(path: "pictures-\(UUID().uuidString)") }

@MainActor @Test func aPictureIsAskedOnceThenReadFromDisk() async throws {
    let life = FakeLife()
    let directory = folder()
    let cache = PictureCache(directory: directory, api: life)
    await cache.want([kept, gone, "../not-an-id"])
    await cache.want([kept, gone])
    #expect(life.pictureCalls.withLock { $0.map(Set.init) } == [[kept, gone]])
    #expect(cache.shown[kept] == Data([0xFF, 0xD8, 0xFF, 0xD9]))
    #expect(cache.shown[gone] == nil)

    // The extension's cache: no Life, only what the app kept.
    let extensionCache = PictureCache(directory: directory)
    await extensionCache.want([kept, gone])
    #expect(extensionCache.shown[kept] == cache.shown[kept])
}

@MainActor @Test func aFailedCallIsAskedAgainAndManyIdsGoInBatches() async {
    let life = FakeLife()
    life.picturesDown.withLock { $0 = true }
    let cache = PictureCache(directory: folder(), api: life)
    let ids = (0..<(PictureCache.batch + 1)).map { String(format: "%032x", $0) }
    await cache.want(ids)
    #expect(life.pictureCalls.withLock { $0.map(\.count) } == [PictureCache.batch, 1])
    await cache.want(ids)
    #expect(life.pictureCalls.withLock { $0.count } == 4)
}

@MainActor @Test func aCacheWithNoFolderHoldsPicturesInMemoryOnly() async {
    let life = FakeLife()
    let cache = PictureCache(directory: nil, api: life)
    await cache.want([kept])
    #expect(cache.shown[kept] == Data([0xFF, 0xD8, 0xFF, 0xD9]))
    await cache.want([kept])
    #expect(life.pictureCalls.withLock { $0.count } == 1)
}

@MainActor @Test func theLeastRecentlyWantedPictureGoesAndComesBackOnItsNextWant() async throws {
    let life = FakeLife()
    let directory = folder()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let (a, b) = (String(format: "%032x", 1), String(format: "%032x", 2))
    for id in [a, b] { try Data([1]).write(to: directory.appending(path: id + ".jpg")) }
    let cache = PictureCache(directory: directory, api: life, capacity: 2)
    await cache.want([kept])
    await cache.want([a])
    await cache.want([kept])
    await cache.want([b])
    #expect(Set(cache.shown.keys) == [kept, b])

    // Let go, then wanted again: read from disk; with its file gone too, asked of Life again.
    await cache.want([a])
    #expect(Set(cache.shown.keys) == [a, b])
    try FileManager.default.removeItem(at: directory.appending(path: kept + ".jpg"))
    await cache.want([kept])
    #expect(Set(cache.shown.keys) == [a, kept])
    #expect(life.pictureCalls.withLock { $0 } == [[kept], [kept]])
}

@MainActor @Test func anotherLifePairedLeavesNoPictureAndAReadUnderWayKeepsNone() async throws {
    let life = FakeLife()
    let directory = folder()
    let cache = PictureCache(directory: directory, api: life)
    await cache.want([kept])
    let file = directory.appending(path: kept + ".jpg")
    #expect(FileManager.default.fileExists(atPath: file.path))

    cache.clear()
    #expect(cache.shown.isEmpty && cache.images.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: file.path))

    // Paired again while the answer is on its way: it lands on nothing.
    let (wait, open) = gate()
    life.picturesHeld = wait
    let asked = life.pictureCalls.withLock { $0.count }
    let wanting = Task { await cache.want([kept]) }
    while life.pictureCalls.withLock({ $0.count }) == asked { await Task.yield() }
    cache.clear()
    open()
    await wanting.value
    #expect(cache.shown.isEmpty)
    #expect(!FileManager.default.fileExists(atPath: file.path))
}

/// The faces of the page kept from the last launch are on hand before the tab opens, asked of no one.
@MainActor @Test func theCachedPagesFacesAreReadFromDiskAtLaunch() async throws {
    let life = FakeLife()
    let (reads, faces) = (folder(), folder())
    let cache = ReadCache(
        directory: reads, secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
    defer { cache.clear() }
    var list = try #require(
        try JSONSerialization.jsonObject(with: Data(listText(["a"]).utf8)) as? [String: Any])
    var chats = try #require(list["chats"] as? [[String: Any]])
    chats[0]["picture"] = ["id": kept]
    list["chats"] = chats
    let page = try #require(String(bytes: JSONSerialization.data(withJSONObject: list), encoding: .utf8))
    cache.store(page, key: "chat-list-false-chat-")
    try FileManager.default.createDirectory(at: faces, withIntermediateDirectories: true)
    try Data([1]).write(to: faces.appending(path: kept + ".jpg"))

    let store = MessagingStore(api: life, generation: PairingGeneration(), cache: cache)
    #expect(store.list.pictureIDs == [kept])
    let pictures = PictureCache(directory: faces, api: life)
    await store.warmFaces(in: pictures)
    #expect(pictures.shown[kept] == Data([1]))
    #expect(life.pictureCalls.withLock { $0.isEmpty } && life.listAsks.withLock { $0.isEmpty })
}
