import CaptureTypes
import Foundation
import Testing

@testable import SourceStore

private let device = "pendant-1"

private func temporaryDirectory() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "source-store-\(UUID().uuidString)")
}

private func key(_ index: UInt64) -> PageKey { PageKey(deviceID: device, index: index) }

private func page(_ index: UInt64, payload: String? = nil) -> RawPage {
    RawPage(
        key: key(index), session: 3, deviceTimeMillis: 1_790_000_000_000 + Int64(index) * 1000,
        payload: Data((payload ?? "page \(index)").utf8), receivedAt: .now)
}

private func fileSize(_ url: URL) throws -> Int {
    try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? -1
}

@Test func ackCoversOnlyTheContiguousDurableRun() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    for index: UInt64 in [10, 11, 13] {
        #expect(try await store.persist(page(index)) == .stored)
    }
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 9) == nil)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 10) == 11)
    #expect(try await store.ackableIndex(deviceID: "other", startingAt: 10) == nil)
}

/// Every upload pass asks which pendants have pages: listing them once read every page ever stored (29 Dec 2026).
@Test func pendantsAreListedWithoutReadingEveryPage() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    #expect(try await store.devices() == [])
    for pendant in ["pendant-c", "pendant-a", "pendant-b"] {
        for index: UInt64 in 0..<3 {
            _ = try await store.persist(
                RawPage(
                    key: PageKey(deviceID: pendant, index: index), session: 1, deviceTimeMillis: 1_790_000_000_000,
                    payload: Data("\(pendant) \(index)".utf8), receivedAt: .now))
        }
    }
    #expect(try await store.devices() == ["pendant-a", "pendant-b", "pendant-c"])
    let db = try SQLite(path: directory.appending(path: "source.sqlite").path)
    let plan = try db.query("EXPLAIN QUERY PLAN " + SourceStore.eachDevice) { $0.text(3) }
    #expect(!plan.contains { $0.hasPrefix("SCAN receipts") }, "\(plan)")
}

@Test func corruptPageBecomesAGapAndSyncProceeds() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    _ = try await store.persist(page(0))
    _ = try await store.persist(page(2))
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 0)

    try await store.recordGap(key(1), reason: .deviceCorrupt, evidence: Data([0x38, 0x02]))
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 2)
    #expect(try await store.storageStats().gapCountByDevice == [device: 1])
}

@Test func unreadableReplayOfAStoredPageRecordsNothing() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    _ = try await store.persist(page(1))

    #expect(try await store.recordGap(key(1), reason: .deviceReadFailed, evidence: Data([0x38, 0x01])) == false)
    #expect(try await store.gaps(deviceID: device).isEmpty)
    #expect(try await store.incidents().isEmpty)
    #expect(try await store.page(key(1))?.payload == page(1).payload)
}

@Test func replayIsDeduplicated() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    #expect(try await store.persist(page(5)) == .stored)
    #expect(try await store.persist(page(5)) == .duplicate)

    #expect(try fileSize(directory.appending(path: "packs/1.pack")) == page(5).payload.count)
    #expect(try await store.storageStats().sessions.map(\.pageCount) == [1])
    #expect(try await store.page(key(5))?.payload == page(5).payload)
}

@Test func archiveSummaryMatchesStorageStatsAndTracksNewPages() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    let empty = try await store.archiveSummary()
    #expect(empty.newestDeviceTimeMillis == nil)
    #expect(empty.totalBytes > 0)

    // Implausible timestamp (before 2020-01-01) is ignored.
    let implausible = RawPage(
        key: key(0), session: 1, deviceTimeMillis: 1000, payload: Data("early".utf8), receivedAt: .now)
    #expect(try await store.persist(implausible) == .stored)
    #expect(try await store.archiveSummary().newestDeviceTimeMillis == nil)

    // Plausible pages advance the cached newest timestamp without re-grouping.
    #expect(try await store.persist(page(1)) == .stored)
    let first = try await store.archiveSummary()
    let stats1 = try await store.storageStats()
    #expect(first.newestDeviceTimeMillis == stats1.sessions.compactMap(\.newestDeviceTimeMillis).max())
    #expect(first.totalBytes == stats1.totalBytes)

    #expect(try await store.persist(page(2)) == .stored)
    let second = try await store.archiveSummary()
    let stats2 = try await store.storageStats()
    #expect(second.newestDeviceTimeMillis == page(2).deviceTimeMillis)
    #expect(second.newestDeviceTimeMillis == stats2.sessions.compactMap(\.newestDeviceTimeMillis).max())
    #expect(second.totalBytes == stats2.totalBytes)

    // Reopening from disk reads the same newest timestamp.
    let reopened = try SourceStore(directory: directory)
    #expect(try await reopened.archiveSummary().newestDeviceTimeMillis == page(2).deviceTimeMillis)
}

@Test func conflictingReplayIsKeptAsEvidenceWithoutBlockingAck() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    for index: UInt64 in 0...2 { _ = try await store.persist(page(index)) }

    let replay = page(1, payload: "after a reset")
    #expect(try await store.persist(replay) == .duplicate)
    #expect(try await store.persist(replay) == .duplicate)
    #expect(try await store.page(key(1))?.payload == page(1).payload)
    let incidents = try await store.incidents()
    #expect(incidents.map(\.kind) == [.replayConflict])
    #expect(incidents.map(\.resolution) == [.storedCopy])
    #expect(incidents.map(\.evidence) == [replay.payload])
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 2)
}

@Test func crashBetweenPackWriteAndReceiptLeavesARecoverableTail() async throws {
    let directory = temporaryDirectory()
    let pack = directory.appending(path: "packs/1.pack")
    do {
        let store = try SourceStore(directory: directory)
        _ = try await store.persist(page(0))
    }
    // Bytes written and synced, but the process died before the receipt committed.
    let handle = try FileHandle(forWritingTo: pack)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data("page 1, torn".utf8))
    try handle.close()

    let store = try SourceStore(directory: directory)
    #expect(try fileSize(pack) == page(0).payload.count)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 0)
    #expect(try await store.persist(page(1)) == .stored)
    #expect(
        try await store.pages(deviceID: device, from: 0, limit: 10).map(\.payload) == [0, 1].map { page($0).payload })
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 1)
}

@Test func checksumFailureIsReportedNotSkipped() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    _ = try await store.persist(page(0))
    let handle = try FileHandle(forWritingTo: directory.appending(path: "packs/1.pack"))
    try handle.write(contentsOf: Data("X".utf8))
    try handle.close()

    await #expect(throws: SourceStoreError.checksumMismatch(key(0))) { try await store.page(key(0)) }
    #expect(try await store.incidents().map(\.kind) == [.checksumMismatch])
}

@Test func openingFailsClosed() async throws {
    let directory = temporaryDirectory()
    let database = directory.appending(path: "source.sqlite")
    do {
        let store = try SourceStore(directory: directory)
        _ = try await store.persist(page(0))
    }
    try SQLite(path: database.path).execute("PRAGMA user_version = 99")
    #expect(throws: SourceStoreError.unknownSchemaVersion(99)) { try SourceStore(directory: directory) }

    for suffix in ["", "-wal", "-shm"] {
        try? FileManager.default.removeItem(at: URL(filePath: database.path + suffix))
    }
    #expect(throws: SourceStoreError.missingDatabase) { try SourceStore(directory: directory) }
}

@Test func failedDerivedJobNeverAffectsAck() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    for index: UInt64 in 0...2 { _ = try await store.persist(page(index)) }

    let job = try #require(try await store.claimJob())
    #expect(job.indices == 0...2)
    try await store.failJob(job.id, error: "decode failed")
    #expect(try await store.claimJob() == nil)

    #expect(try await store.persist(page(3)) == .stored)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 3)

    let retry = try await store.claimJob(now: .now + 3600)
    #expect(retry?.indices == 0...2)
    #expect(retry?.attempts == 2)

    try await store.releaseJob(try #require(retry).id)
    #expect(try await store.claimJob(now: .now + 3600)?.attempts == 2, "a cancelled run costs no attempt")
}

/// A job out of tries (a full disk all afternoon) is counted, then gets one more try at each launch, after its backoff.
@Test func aFailedDerivedJobIsCountedAndRetriedAfterTheNextOpen() async throws {
    let directory = temporaryDirectory()
    do {
        let store = try SourceStore(directory: directory)
        _ = try await store.persist(page(0))
        var now = Date.now
        while let job = try await store.claimJob(now: now) {
            try await store.failJob(job.id, error: "No space left on device", now: now)
            now += 86_400
        }
        #expect(try await store.failedJobCount() == 1)
        #expect(try await store.queuedJobs(deviceID: device).isEmpty)
    }
    let reopened = try SourceStore(directory: directory)
    #expect(try await reopened.failedJobCount() == 0)
    let job = try #require(try await reopened.claimJob(now: .now + 30 * 86_400))
    #expect(job.indices == 0...0 && job.attempts == SourceStore.maxJobAttempts)
    try await reopened.failJob(job.id, error: "No space left on device", now: .now + 30 * 86_400)
    #expect(try await reopened.failedJobCount() == 1, "one try per launch")
}

/// Only actionable encrypted-audio pages wait on the owner; replay conflicts auto-settle in the background.
@Test func encryptedPageWaitsOnOwnerWhileReplayConflictDoesNot() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    for index: UInt64 in 0...2 { _ = try await store.persist(page(index)) }
    #expect(try await store.hasPagesWaitingOnOwner() == false)
    #expect(try await store.persist(page(1, payload: "replay")) == .duplicate)
    #expect(try await store.hasPagesWaitingOnOwner() == false)

    _ = try await store.recordHeld(key(3), reason: .encrypted, evidence: Data("enc".utf8))
    #expect(try await store.hasPagesWaitingOnOwner() == true)
    let encrypted = try #require(try await store.incidents().first { $0.kind == .encryptedAudio })
    try await store.resolveIncident(encrypted.id, keeping: .gap)
    #expect(try await store.hasPagesWaitingOnOwner() == false)
}

@Test(arguments: [HeldReason.encrypted, .undecodable(detail: "truncated")])
func heldPageIsAckableAndBecomesAGapOnlyWhenTheOwnerSays(reason: HeldReason) async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    _ = try await store.persist(page(0))
    _ = try await store.persist(page(2))
    let evidence = Data("held".utf8)
    #expect(try await store.recordHeld(key(1), reason: reason, evidence: evidence) == false)
    #expect(try await store.recordHeld(key(1), reason: reason, evidence: evidence) == false)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 2, "its bytes are kept: ACK passes it")
    #expect(try await store.savedIndex(deviceID: device, startingAt: 0) == 2)
    let incident = try #require(try await store.incidents().first)
    #expect(try await store.incidents().count == 1, "a re-send adds nothing")
    #expect(incident.kind == (reason == .encrypted ? .encryptedAudio : .undecodablePage))
    #expect(incident.evidence == evidence && incident.resolution == nil)

    await #expect(throws: SourceStoreError.resolutionNotAllowed) {
        try await store.resolveIncident(incident.id, keeping: .storedCopy)
    }
    try await store.resolveIncident(incident.id, keeping: .gap)
    #expect(try await store.gaps(deviceID: device) == [1: reason.gap])
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 2)
    #expect(try await store.recordHeld(key(1), reason: reason, evidence: evidence) == true)
    #expect(try await store.recordHeld(key(1), reason: reason, evidence: Data("other".utf8)) == false)
    #expect(try await store.incidents().filter { $0.resolution == nil }.count == 1, "other bytes are held again")
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 2)
}

@Test func undecodablePageStoredLaterIsRepaired() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    _ = try await store.persist(page(0))
    #expect(try await store.recordHeld(key(1), reason: .undecodable(detail: "truncated"), evidence: Data()) == false)
    #expect(try await store.persist(page(1)) == .stored)
    #expect(try await store.incidents().map(\.resolution) == [.repaired])
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 1)
}

@Test func flashLivesFollowTheGenerationEvidence() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    let first = try await store.flashLife(deviceID: device, evidence: "serial A, storage_instance 1")
    #expect(first.number == 1)
    #expect(try await store.flashLife(deviceID: device, evidence: "serial A, storage_instance 1") == first)
    #expect(try await store.flashLife(deviceID: device, evidence: nil) == first, "no evidence keeps the current life")
    _ = try await store.persist(page(first.base + 100))

    let second = try await store.flashLife(deviceID: device, evidence: "serial A, storage_instance 2")
    #expect(second.number == 2)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: second.base + 100) == nil)
    let third = try await store.startNewFlashLife(deviceID: device, reason: "index 100 came back with another time")
    #expect(third.number == 3)
    #expect(try await store.flashLife(deviceID: device, evidence: "serial A, storage_instance 2") == third)
}

@Test func anIndexBackWithAnotherDeviceTimeIsReused() async throws {
    let store = try SourceStore(directory: temporaryDirectory())
    _ = try await store.persist(page(1))
    var restarted = page(1, payload: "after a clear")
    restarted.deviceTimeMillis += 1
    #expect(try await store.persist(restarted) == .indexReused)
    // A retry after a failed or interrupted rollover must still report `.indexReused`, never `.duplicate`.
    #expect(try await store.persist(restarted) == .indexReused)
    #expect(try await store.incidents().map(\.kind) == [.replayConflict])
}

private func corrupt(_ directory: URL, at offset: UInt64) throws {
    let handle = try FileHandle(forWritingTo: directory.appending(path: "packs/1.pack"))
    try handle.seek(toOffset: offset)
    try handle.write(contentsOf: Data("X".utf8))
    try handle.close()
}

@Test func rottedBytesBlockAck() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    for index: UInt64 in 0...2 { _ = try await store.persist(page(index)) }
    try corrupt(directory, at: UInt64(page(0).payload.count))

    await #expect(throws: SourceStoreError.checksumMismatch(key(1))) { try await store.page(key(1)) }
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 0)
}

@Test func replayRepairsRottedBytes() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    for index: UInt64 in 0...1 { _ = try await store.persist(page(index)) }
    try corrupt(directory, at: 0)

    #expect(try await store.persist(page(0)) == .stored, "stored bytes no longer verify, so the replay is kept")
    #expect(try await store.page(key(0))?.payload == page(0).payload)
    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == 1)
    #expect(try await store.incidents().map(\.kind) == [.checksumMismatch], "the rot stays on record")
}

extension SourceStore {
    fileprivate func failAfterNextCommit() {
        var fired = false
        afterReceiptCommit = {
            guard !fired else { return }
            fired = true
            throw SourceStoreError.sqlite(code: 10, message: "disk I/O error after commit")
        }
    }
}

@Test func errorAfterCommitNeverCutsCommittedBytes() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    await store.failAfterNextCommit()
    await #expect(throws: SourceStoreError.self) { try await store.persist(page(0)) }
    _ = try await store.persist(page(1))

    #expect(
        try await store.pages(deviceID: device, from: 0, limit: 10).map(\.payload) == [0, 1].map { page($0).payload })
    #expect(try await SourceStore(directory: directory).page(key(0))?.payload == page(0).payload)
}

@Test func aBatchReadAcrossPacksReturnsEachPagesOwnBytes() async throws {
    let directory = temporaryDirectory()
    var store = try SourceStore(directory: directory)
    for index: UInt64 in [0, 1] { _ = try await store.persist(page(index)) }
    // The store reopens on the newest pack: an empty second one takes the next pages.
    try Data().write(to: directory.appending(path: "packs/2.pack"))
    store = try SourceStore(directory: directory)
    for index: UInt64 in [2, 3] { _ = try await store.persist(page(index)) }
    #expect(try fileSize(directory.appending(path: "packs/2.pack")) > 0)
    let read = try await store.pages(deviceID: device, afterSeq: 0, limit: .max)
    #expect(read.map(\.payload) == (0...3).map { page($0).payload })
}
