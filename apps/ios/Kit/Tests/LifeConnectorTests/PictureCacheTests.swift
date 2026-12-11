@testable import LifeReadState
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

/// Regression case `kit-bounded-client-state`: disk files and bytes stay within the cache's caps.
@MainActor @Test func diskPicturesEvictOldestPastFileAndByteCaps() async throws {
    let directory = folder()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let ids = (1...3).map { String(format: "%032x", $0) }
    for id in ids {
        try Data(repeating: 1, count: 3).write(to: directory.appending(path: id + ".jpg"))
    }
    let cache = PictureCache(directory: directory, api: nil, capacity: 64, diskMaxFiles: 2, diskMaxBytes: 6)
    await cache.want(ids)
    let files = try FileManager.default.contentsOfDirectory(atPath: directory.path())
    #expect(files.count <= 2)
    var bytes = 0
    for name in files {
        let path = directory.appending(path: name).path()
        bytes += (try FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? 0
    }
    #expect(bytes <= 6)
}

@MainActor @Test func theLeastRecentlyWantedPictureGoesAndComesBackOnItsNextWant() async throws {
    let life = FakeLife()
    let directory = folder()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let (one, two) = (String(format: "%032x", 1), String(format: "%032x", 2))
    for id in [one, two] { try Data([1]).write(to: directory.appending(path: id + ".jpg")) }
    let cache = PictureCache(directory: directory, api: life, capacity: 2)
    await cache.want([kept])
    await cache.want([one])
    await cache.want([kept])
    await cache.want([two])
    #expect(Set(cache.shown.keys) == [kept, two])

    // Let go, then wanted again: read from disk; with its file gone too, asked of Life again.
    await cache.want([one])
    #expect(Set(cache.shown.keys) == [one, two])
    try FileManager.default.removeItem(at: directory.appending(path: kept + ".jpg"))
    await cache.want([kept])
    #expect(Set(cache.shown.keys) == [a, kept])
    #expect(life.pictureCalls.withLock { $0 } == [[kept], [kept]])
}
