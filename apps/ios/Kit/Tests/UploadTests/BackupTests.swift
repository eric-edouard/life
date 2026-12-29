import CryptoKit
import Foundation
@testable import ServerAPI
import SourceStore
import Synchronization
import Testing
@testable import Upload

// MARK: Raw backup

private func backupUploader(_ fixture: ScannerFixture, host: String) throws -> Uploader {
    try Uploader(
        source: fixture.source, scanner: try fixture.scanner(), client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false,
        canRunHeavyWork: { true })
}

private func puts(_ host: String, _ prefix: String) -> [(path: String, body: Data, sha: String?)] {
    RebuildServer.hosts.withLock { $0[host]?.requests ?? [] }.filter { $0.method == "PUT" && $0.path.hasPrefix(prefix) }
        .map { ($0.path, $0.body, $0.sha) }
}

private func hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

/// What the store holds and would ACK: unchanged by anything the backup does.
private func ackState(_ fixture: ScannerFixture) async throws -> [String] {
    let packs = fixture.directory.appending(path: "source/packs")
    let files = try FileManager.default.contentsOfDirectory(atPath: packs.path).sorted()
    return try files.map { "\($0) \(hex(try Data(contentsOf: packs.appending(path: $0))))" } + [
        "\(try await fixture.source.pages(deviceID: "limitless-pendant", afterSeq: 0, limit: .max).map(\.seq))",
        "\(try await fixture.source.ackableIndex(deviceID: "limitless-pendant", startingAt: 0) ?? 0)",
        "\(try await fixture.source.incidents().count)",
    ]
}

@Test func aPackThatCantBeReadNowGoesNextRound() async throws {
    let host = "unreadable-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    let packs = fixture.directory.appending(path: "source/packs")
    try Data("open".utf8).write(to: packs.appending(path: "2.pack"))
    let sealed = packs.appending(path: "1.pack").path
    let uploader = try backupUploader(fixture, host: host)
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: sealed)
    try await uploader.backUp()
    #expect(puts(host, "/backup/packs/").isEmpty)
    try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: sealed)
    try await uploader.backUp()
    #expect(puts(host, "/backup/packs/").map(\.path) == ["/backup/packs/limitless-pendant/1"])
}

@Test func aSealedPackGoesUpOnceTheOpenOneWaitsAndTheStoreIsOnlyRead() async throws {
    let host = "packs-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    var uploader = try backupUploader(fixture, host: host)

    // One pack, still open: only today's snapshot of the receipts goes.
    let before = try await ackState(fixture)
    try await uploader.backUp()
    #expect(puts(host, "/backup/packs/").isEmpty)
    let snapshot = try #require(puts(host, "/backup/source-db/limitless-pendant").first)
    #expect(snapshot.sha == hex(snapshot.body))
    #expect(
        try await uploader.backupStatus().snapshot?.bytes == Int64(snapshot.body.count), "the newest snapshot shows")
    #expect(try await uploader.backupStatus().packs == 0)

    // The store rolls to a second pack: the first is sealed and goes once, with its hash.
    let packs = fixture.directory.appending(path: "source/packs")
    try Data("open".utf8).write(to: packs.appending(path: "2.pack"))
    #expect(try await uploader.backupStatus().packs == 1)
    try await uploader.backUp()
    let sent = puts(host, "/backup/packs/")
    #expect(sent.map(\.path) == ["/backup/packs/limitless-pendant/1"])
    let first = try Data(contentsOf: packs.appending(path: "1.pack"))
    #expect(sent.first?.body == first)
    #expect(sent.first?.sha == sent.first.map { hex($0.body) })

    // A relaunch sends nothing again, nor does a reinstall whose server already holds both.
    uploader = try backupUploader(fixture, host: host)
    try await uploader.backUp()
    try FileManager.default.removeItem(at: fixture.directory.appending(path: "upload"))
    let pack = try #require(sent.first)
    let today = Date.now.formatted(.iso8601.year().month().day())
    RebuildServer.hosts.withLock { servers in
        servers[host]?.backup = """
            {"packs":[{"name":"1","sha256":"\(hex(pack.body))","bytes":\(pack.body.count)}],
             "latestSnapshot":{"date":"\(today)","sha256":"\(snapshot.sha ?? "")","bytes":1,"uploadedAt":"2026-10-14T00:00:00.000Z"}}
            """
    }
    uploader = try backupUploader(fixture, host: host)
    #expect(try await uploader.backupStatus().packs == 1, "not known before the server is asked")
    try await uploader.backUp()
    #expect(puts(host, "/backup/").count == 2)
    #expect(try await uploader.backupStatus().packs == 0)

    // voice-verified-retry. After pairing again, a pack with the same size and name can be different.
    try await uploader.resetServerState()
    RebuildServer.hosts.withLock { servers in
        servers[host]?.backup = """
            {"packs":[{"name":"1","sha256":"\(hex(Data()))","bytes":\(pack.body.count)}]}
            """
    }
    try await uploader.backUp()
    #expect(puts(host, "/backup/packs/").map(\.body) == [first, first])

    try FileManager.default.removeItem(at: packs.appending(path: "2.pack"))
    #expect(try await ackState(fixture) == before, "the backup never writes the source store")
}

@Test func aServerRefusalIsSkippedOnceAndAnOutageWaitsForTheNextRound() async throws {
    let host = "refusal-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    let packs = fixture.directory.appending(path: "source/packs")
    try Data("open".utf8).write(to: packs.appending(path: "2.pack"))
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/backup/packs/limitless-pendant/1"] = [503, 401, 400]
    }
    let uploader = try backupUploader(fixture, host: host)

    try await uploader.backUp()
    #expect(try await uploader.backupStatus().packs == 1, "the bucket was down: it waits")
    try await uploader.backUp()
    #expect(try await uploader.backupStatus().packs == 1, "the token was refused: it waits")
    #expect(try await uploader.backUp().count == 1)
    try await uploader.backUp()
    #expect(puts(host, "/backup/packs/").count == 3)
}

@Test internal func missingPackRepairSurvivesRestartAfterSnapshot() async throws {
    let host: String = "repair-\(UUID().uuidString).test"
    let fixture: ScannerFixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    var uploader: Uploader = try backupUploader(fixture, host: host)
    try await uploader.backUp()
    #expect(try await uploader.backupStatus().packs == 0)
    try SQLite(path: fixture.directory.appending(path: "upload/upload.sqlite").path)
        .run("DELETE FROM backup WHERE kind = 'snapshot'")
    let unavailable: Int = 503
    RebuildServer.hosts.withLock { $0[host]?.failures["/backup/packs/limitless-pendant/1"] = [unavailable] }
    try await uploader.backUp()
    uploader = try backupUploader(fixture, host: host)
    #expect(try await uploader.backupStatus().packs == 1)
    try await uploader.backUp()
    #expect(try await uploader.backupStatus().packs == 0)
    #expect(puts(host, "/backup/packs/").count == 3)
}

@Test func aRefusedSnapshotIsNotCopiedAgainAtEveryRound() async throws {
    let host = "refused-snapshot-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    let path = "/backup/source-db/limitless-pendant"
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures[path] = [413] }
    let uploader = try backupUploader(fixture, host: host)
    #expect(try await uploader.backUp().count == 1)
    #expect(puts(host, "/backup/packs/").count == 1, "packs go meanwhile")
    #expect(try await uploader.backUp().isEmpty)
    #expect(try await uploader.backUp().isEmpty)
    #expect(puts(host, path).count == 1, "a refused copy was made again at every run (29 Dec 2026)")
    #expect(try await uploader.backupStatus().snapshot == nil, "still due")
}

@Test func aFailedSnapshotLeavesTheNextRoundForPacksAndRemainsDue() async throws {
    let host = "snapshot-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    try await fixture.store(0..<5)
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))
    let path = "/backup/source-db/limitless-pendant"
    RebuildServer.hosts.withLock { $0[host, default: .init()].failures[path] = [503, 400] }
    var uploader = try backupUploader(fixture, host: host)
    try await uploader.backUp()
    try await uploader.backUp()
    #expect(puts(host, path).count == 1)
    let pack = try #require(puts(host, "/backup/packs/").first)
    RebuildServer.hosts.withLock { servers in
        servers[host]?.backup = """
            {"packs":[{"name":"1","sha256":"\(hex(pack.body))","bytes":\(pack.body.count)}]}
            """
    }
    #expect(try await uploader.backupStatus().packs == 0)
    uploader = try backupUploader(fixture, host: host)
    #expect(try await uploader.backUp().count == 1, "a relaunch tries again")
    #expect(try await uploader.backupStatus().snapshot == nil)
    uploader = try backupUploader(fixture, host: host)
    try await uploader.backUp()
    #expect(puts(host, path).count == 3)
    #expect(try await uploader.backupStatus().snapshot != nil)
}
