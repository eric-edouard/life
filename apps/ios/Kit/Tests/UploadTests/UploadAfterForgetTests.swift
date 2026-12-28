@testable import AudioPipeline
import Capture
import CaptureTypes
import Foundation
import Library
import PendantProtocol
@testable import ServerAPI
@testable import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

/// Repro & regression tests for uploading recordings after forgetting or replacing a pendant.
@Test func recordingsWaitingStillUploadAfterForgettingPendant() async throws {
    let host = "forget-upload-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)

    // After Forget, CaptureStore.pairedPeripheral is nil, so CaptureStore.deviceID falls back to "limitless-pendant",
    // isActive is false, and CaptureStatus is empty.
    let forgottenDeviceID = DeviceKind.limitless.deviceID(for: nil)
    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: forgottenDeviceID, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(CaptureStatus())

    let sent = RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/")
    #expect(sent.count == 1, "recordings stored under \(pendantA) must still upload after Forget")
    let status = try await uploader.status()
    #expect(status != nil)
    #expect(status?.unsent == .zero)
    #expect(status?.sentThrough != nil)

    // A second run never uploads the same recording twice.
    try await driver.run(CaptureStatus())
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").count == 1)
}

@Test func uploadingContinuesAfterRelaunchWithoutAPairedPendant() async throws {
    let host = "forget-relaunch-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)

    // First run fails offline: nothing is lost or deleted before the server confirms it.
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/sources/\(pendantA)/speech/0"] = [0]
    }
    let forgottenDeviceID = DeviceKind.limitless.deviceID(for: nil)
    let firstScanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: forgottenDeviceID, flushes: false)
    let firstUploader = try Uploader(
        source: fixture.source, scanner: firstScanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let firstDriver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: firstUploader))
    await #expect(throws: URLError.self) { try await firstDriver.run(CaptureStatus()) }

    // Relaunch with fresh stores and still no paired pendant: waiting recordings are found as-is and uploaded once.
    let reopenedSource = try SourceStore(directory: fixture.directory.appending(path: "source"), flushes: false)
    let reopenedLibrary = try LibraryStore(directory: fixture.directory.appending(path: "library"), flushes: false)
    let reopenedWorker = DerivedAudioWorker(
        store: reopenedSource, output: fixture.derived, canRunHeavyWork: { true },
        event: { _, _ in }, wall: { ProcessInfo.processInfo.systemUptime }, encodesAudio: false)
    let reopenedScanner = try TimelineScanner(
        source: reopenedSource, derived: fixture.derived, library: reopenedLibrary,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: forgottenDeviceID, flushes: false)
    let reopenedUploader = try Uploader(
        source: reopenedSource, scanner: reopenedScanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let reopenedDriver = Driver(
        library: reopenedLibrary, client: RebuildServer.client(host),
        capture: .init(worker: reopenedWorker, uploader: reopenedUploader))

    try await reopenedDriver.run(CaptureStatus())
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").count == 2, "1 failed + 1 confirmed")
    try await reopenedDriver.run(CaptureStatus())
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").count == 2, "never sent again")
}

@Test func pairingAnotherPendantStillUploadsTheForgottenOneWithoutMixing() async throws {
    let host = "forget-pair-another-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "cccccccc-cccc-cccc-cccc-cccccccccccc"))
    let pendantB = DeviceKind.limitless.deviceID(for: UUID(uuidString: "dddddddd-dddd-dddd-dddd-dddddddddddd"))
    try await persistPages(0..<20, in: fixture.source, shift: 0, deviceID: pendantA)
    try await persistPages(0..<20, in: fixture.source, shift: 200, deviceID: pendantB)

    // Pendant B is now active; Pendant A was forgotten earlier and still has recordings waiting.
    let scannerB = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantB, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scannerB, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: true, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(status(at: 400))

    let sentA = RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/")
    let sentB = RebuildServer.requests(host, "PUT", "/sources/\(pendantB)/speech/")
    #expect(sentA.count == 1, "forgotten pendant A still uploads under its own source")
    #expect(sentB.count == 1, "new pendant B uploads under its own source")
    #expect(try segments(try #require(sentA.first).body)?.first?.first == base, "A's timestamps stay A's")
    #expect(try segments(try #require(sentB.first).body)?.first?.first == base + 200_000, "B's timestamps stay B's")
}

@Test func ownerDeletionsAndWithdrawnFragmentsStillHoldAfterForget() async throws {
    let host = "forget-privacy-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)

    // Release pages 0..<10 (privacy / owner deletion) before uploading after Forget.
    try await fixture.source.release(deviceID: pendantA, pages: Array(0..<10), anchors: [UInt64(Int64.max)])

    let forgottenDeviceID = DeviceKind.limitless.deviceID(for: nil)
    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: forgottenDeviceID, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(CaptureStatus())

    let sent = RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/")
    #expect(sent.count == 1)
    let sentPages = try metadata(try #require(sent.first).body)["pages"] as? [[Int]]
    #expect(sentPages == [[10, 19]], "released pages must never upload after Forget")

    // Withdrawn fragment for forgotten pendant A rewinds A's cursor.
    let before = try await uploader.state(of: pendantA)?.nextPage
    #expect(before == 20)
    try await uploader.withdrawn([(sourceId: pendantA, firstPage: 10)])
    #expect(try await uploader.state(of: pendantA)?.nextPage == 10)
}

@Test func soundJourneyShowsWaitingPhoneUploadsAfterForget() {
    let now = Date(timeIntervalSince1970: 1_790_000_500)
    let waiting = SoundJourney(
        held: whatIsNotOnTheMac(
            backlog: nil,
            uploads: UploadStatus(unsent: .seconds(90), sentThrough: now.addingTimeInterval(-120), heardThrough: now),
            now: now),
        wordless: nil, isPaired: true, isComputerAway: false, now: now)
    #expect(waiting.hasPhoneUploadsWaiting)
    #expect(waiting.standing == .leavingPhone)

    let failed = SoundJourney(
        held: whatIsNotOnTheMac(
            backlog: nil,
            uploads: UploadStatus(unsent: .zero, lastError: "server 503", sentThrough: now, heardThrough: now),
            now: now),
        wordless: nil, isPaired: true, isComputerAway: false, now: now, uploadFailed: true)
    #expect(failed.hasPhoneUploadsWaiting)

    let caughtUp = SoundJourney(
        held: whatIsNotOnTheMac(
            backlog: nil,
            uploads: UploadStatus(unsent: .zero, sentThrough: now, heardThrough: now),
            now: now),
        wordless: nil, isPaired: true, isComputerAway: false, now: now)
    #expect(!caughtUp.hasPhoneUploadsWaiting)
}

@Test func upgradedPhoneWithAnalysisMarkerStillUploadsForgottenPendant() async throws {
    let host = "forget-upgrade-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "11111111-1111-1111-1111-111111111111"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)

    // Simulate an already-upgraded phone on the old build:
    // 1. timeline.sqlite is already at schema version 11 (listingDropped migration already ran for limitless-pendant).
    _ = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: "limitless-pendant", flushes: false)
    // 2. DerivedAudioWorker ran (creating derived/<pendantA>/ sidecars and marking jobs done) and wrote .analysis,
    //    while the old scanner dropped pendantA's segments because segment.deviceID != "limitless-pendant".
    await fixture.worker.run { _ in }
    try await fixture.worker.requeueStaleAnalysis()
    #expect(FileManager.default.fileExists(atPath: fixture.derived.url.appending(path: ".analysis").path))

    // Now the upgraded app runs with no paired pendant.
    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: DeviceKind.limitless.deviceID(for: nil), flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(CaptureStatus())

    let sent = RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/")
    #expect(sent.count == 1, "sidecars already on disk under \(pendantA) must be indexed and uploaded on upgrade")
}

@Test func oldPendantServerErrorNeverBlocksPairedPendantOrPollutesStatus() async throws {
    let host = "forget-old-422-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // pendantA sorts lexicographically before pendantB.
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "11111111-1111-1111-1111-111111111111"))
    let pendantB = DeviceKind.limitless.deviceID(for: UUID(uuidString: "22222222-2222-2222-2222-222222222222"))
    try await persistPages(0..<20, in: fixture.source, shift: 0, deviceID: pendantA)
    try await persistPages(0..<20, in: fixture.source, shift: 200, deviceID: pendantB)

    // Old pendant returns 422 on /blocks (non-network server error).
    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/sources/\(pendantA)/blocks"] = [422]
    }
    let scannerB = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantB, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scannerB, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: true, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await fixture.library.record(PlaceObservation(at: at(100), latitude: 21.0, longitude: 105.8, accuracyMeters: 9))
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))

    try await driver.run(status(at: 400))

    let sentB = RebuildServer.requests(host, "PUT", "/sources/\(pendantB)/speech/")
    #expect(sentB.count == 1, "paired pendant B must still upload even when old pendant A fails with 422")
    #expect(try await fixture.library.unsentLocations(limit: 10).fixes.isEmpty, "locations must still run")
    try await uploader.backUp()
    #expect(RebuildServer.requests(host, "PUT", "/backup/packs/\(pendantB)/1").count == 1, "backup must still run")
    let uploadStatus = try await uploader.status()
    #expect(uploadStatus?.lastError == nil, "paired pendant status must not show old pendant's error")
    #expect(uploadStatus?.sentThrough != nil, "paired pendant status must reflect its own sentThrough")
}

@Test func timelineScannerInitDoesNotIndexSidecarsOnDisk() async throws {
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "77777777-7777-7777-7777-777777777777"))
    try await persistPages(0..<5, in: fixture.source, deviceID: pendantA)
    await fixture.worker.run { _ in }

    let dbURL = fixture.directory.appending(path: "timeline.sqlite")
    _ = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: dbURL, deviceID: pendantA, flushes: false)
    let count =
        try SQLite(path: dbURL.path).query(
            "SELECT COUNT(*) FROM sidecars WHERE device_id = ?1", [.text(pendantA)]
        ) { $0.int(0) }.first ?? 0
    #expect(count == 0, "TimelineScanner.init must not touch the filesystem or index sidecars")
}

@Test func pairedPendantUploadsBeforeOldPendantBacklog() async throws {
    let host = "forget-order-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    // pendantA sorts lexicographically before pendantB.
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "11111111-1111-1111-1111-111111111111"))
    let pendantB = DeviceKind.limitless.deviceID(for: UUID(uuidString: "22222222-2222-2222-2222-222222222222"))
    try await persistPages(0..<20, in: fixture.source, shift: 0, deviceID: pendantA)
    try await persistPages(0..<20, in: fixture.source, shift: 200, deviceID: pendantB)

    let scannerB = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantB, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scannerB, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: true, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(status(at: 400))

    let speechPaths = RebuildServer.requests(host, "PUT", "/sources/").map(\.path).filter { $0.contains("/speech/") }
    #expect(speechPaths.first == "/sources/\(pendantB)/speech/0", "paired pendant B must upload before old pendant A")
    #expect(speechPaths.count == 2)
}

@Test func unsentRecordingsOfForgottenPendantAreNeverReleasedAfterSevenDays() async throws {
    let host = "forget-no-7day-erase-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "33333333-3333-3333-3333-333333333333"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)
    let scannerA = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantA, flushes: false)
    _ = try await scannerA.scan()

    let forgottenScanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: DeviceKind.limitless.deviceID(for: nil), flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: forgottenScanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })

    try await uploader.letGo([at(4)...at(14)], now: .now.addingTimeInterval(8 * 86_400))
    #expect(
        try await fixture.source.releasedPages(deviceID: pendantA).isEmpty,
        "unsent pages of a forgotten pendant must never be erased even after 7 days")
}

@Test func forgottenPendantsLastConversationClosesOnceAllSpeechIsSent() async throws {
    let host = "forget-close-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "44444444-4444-4444-4444-444444444444"))
    try await persistPages(0..<20, in: fixture.source, deviceID: pendantA)

    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: DeviceKind.limitless.deviceID(for: nil), flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    try await driver.run(CaptureStatus())

    let timeline = try json(
        try #require(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/timeline").last).body)
    // 20 pages end at 20s; quietAllowanceMillis (600s) advances heardThrough to 620s so the last conversation closes.
    #expect(try seconds(timeline["heardThrough"]) >= 320, "heardThrough must pass the end by at least 5 minutes")
    #expect(try seconds(timeline["sentThrough"]) >= 320)
}

@Test func backupAfterForgetUsesLastPairedPendantNotHighestID() async throws {
    let host = "forget-backup-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "11111111-1111-1111-1111-111111111111"))
    let pendantZ = DeviceKind.limitless.deviceID(for: UUID(uuidString: "ffffffff-ffff-ffff-ffff-ffffffffffff"))
    try await persistPages(0..<5, in: fixture.source, deviceID: pendantA)
    try await persistPages(0..<5, in: fixture.source, deviceID: pendantZ)
    try Data("open".utf8).write(to: fixture.directory.appending(path: "source/packs/2.pack"))

    let scanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: DeviceKind.limitless.deviceID(for: nil), flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, backupDeviceID: pendantA, canRunHeavyWork: { true })

    try await uploader.backUp()

    #expect(RebuildServer.requests(host, "PUT", "/backup/packs/\(pendantA)/1").count == 1)
    #expect(RebuildServer.requests(host, "PUT", "/backup/packs/\(pendantZ)/").isEmpty)
}

@Test func rePairingFirstPendantResumesWithoutDuplicatesOrLoss() async throws {
    let host = "forget-repair-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "55555555-5555-5555-5555-555555555555"))
    try await persistPages(0..<10, in: fixture.source, shift: 0, deviceID: pendantA)

    // 1. Forgotten pendant uploads 0..<10.
    let forgottenScanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: DeviceKind.limitless.deviceID(for: nil), flushes: false)
    let forgottenUploader = try Uploader(
        source: fixture.source, scanner: forgottenScanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: false, canRunHeavyWork: { true })
    let forgottenDriver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: forgottenUploader))
    try await forgottenDriver.run(CaptureStatus())
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").count == 1)

    // 2. Re-pair pendant A and record 10..<20 (after a pause past the previous heardThrough).
    try await persistPages(10..<20, in: fixture.source, shift: 700, deviceID: pendantA)
    let repairedScanner = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantA, flushes: false)
    let repairedUploader = try Uploader(
        source: fixture.source, scanner: repairedScanner, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: true, canRunHeavyWork: { true })
    let repairedDriver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: repairedUploader))
    try await repairedDriver.run(status(at: 800))

    let sent = RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/")
    #expect(sent.count == 2, "0..<10 sent once before re-pair, 10..<20 sent once after")
    #expect(try metadata(try #require(sent.last).body)["pages"] as? [[Int]] == [[10, 19]])
}

@Test func existingSourceStoreOpensAtLaunchWithoutBluetooth() async throws {
    let emptyDir = FileManager.default.temporaryDirectory.appending(path: "empty-source-\(UUID().uuidString)")
    #expect(try SourceStore.openExisting(in: emptyDir, flushes: false) == nil)
    #expect(!FileManager.default.fileExists(atPath: emptyDir.appending(path: "source.sqlite").path))

    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "66666666-6666-6666-6666-666666666666"))
    try await persistPages(0..<5, in: fixture.source, deviceID: pendantA)

    let opened = try #require(
        try SourceStore.openExisting(in: fixture.directory.appending(path: "source"), flushes: false))
    #expect(try await opened.devices() == [pendantA])
}

@Test func interruptedOneTimeIndexingRollsBackAndNextScanPullsFactsBack() async throws {
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "88888888-8888-8888-8888-888888888888"))
    try await persistPages(0..<5, in: fixture.source, deviceID: pendantA)
    await fixture.worker.run { _ in }

    let dbURL = fixture.directory.appending(path: "timeline.sqlite")
    let store = try TimelineStore(file: dbURL, derived: fixture.derived, deviceID: pendantA, flushes: false)

    struct Fault: Error {}
    #expect(throws: Fault.self) {
        try store.indexUnlistedIfNeeded(fixture.derived, deviceID: pendantA) { throw Fault() }
    }
    // Transaction rolled back: neither sidecar rows nor sidecarsIndexed committed.
    #expect(try !store.isSidecarsIndexed(deviceID: pendantA))
    let countAfterFault =
        try SQLite(path: dbURL.path).query(
            "SELECT COUNT(*) FROM sidecars WHERE device_id = ?1", [.text(pendantA)]
        ) { $0.int(0) }.first ?? -1
    #expect(countAfterFault == 0, "interrupted indexing must roll back rows")

    // Next run indexes everything and pulls facts back.
    let indexed = try store.indexUnlistedIfNeeded(fixture.derived, deviceID: pendantA)
    #expect(indexed == 1)
    #expect(try store.isSidecarsIndexed(deviceID: pendantA))
    #expect(try store.scanState(deviceID: pendantA).facts != nil, "facts must be pulled back")

    // Second call does no indexing work.
    #expect(try store.indexUnlistedIfNeeded(fixture.derived, deviceID: pendantA) == 0)
}

@Test func oneTimeIndexingHandlesThreeThousandSidecarsFast() throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "scale-sidecars-\(UUID().uuidString)")
    let derived = DerivedAudioDirectory(url: dir.appending(path: "derived"))
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "99999999-9999-9999-9999-999999999999"))
    try FileManager.default.createDirectory(
        at: derived.sidecarURL(pendantA, pages: 0...9).deletingLastPathComponent(), withIntermediateDirectories: true)
    for i in 0..<3000 {
        let start = at(Double(i * 10))
        let end = at(Double(i * 10 + 10))
        let segment = PlaybackSegment(
            deviceID: pendantA, file: "\(i * 10)-\(i * 10 + 9).caf",
            pages: UInt64(i * 10)...UInt64(i * 10 + 9),
            interval: start..<end, decodeGaps: [], windows: [])
        try derived.write(segment)
    }

    let dbURL = dir.appending(path: "timeline.sqlite")
    let store = try TimelineStore(file: dbURL, derived: derived, deviceID: pendantA, flushes: false)
    let started = ContinuousClock.now
    let indexed = try store.indexUnlistedIfNeeded(derived, deviceID: pendantA)
    let elapsed = started.duration(to: .now)
    #expect(indexed == 3000)
    #expect(elapsed < .seconds(15), "3000 sidecars indexed in \(elapsed)")
    #expect(try store.indexUnlistedIfNeeded(derived, deviceID: pendantA) == 0)
}

@Test func oldPendantUploadsOnceServerAcceptsItAfterEarlierError() async throws {
    let host = "forget-recover-422-\(UUID().uuidString).test"
    let fixture = try ScannerFixture()
    let pendantA = DeviceKind.limitless.deviceID(for: UUID(uuidString: "11111111-1111-1111-1111-111111111111"))
    let pendantB = DeviceKind.limitless.deviceID(for: UUID(uuidString: "22222222-2222-2222-2222-222222222222"))
    try await persistPages(0..<10, in: fixture.source, shift: 0, deviceID: pendantA)
    try await persistPages(0..<10, in: fixture.source, shift: 200, deviceID: pendantB)

    RebuildServer.hosts.withLock {
        $0[host, default: .init()].failures["/sources/\(pendantA)/blocks"] = [422]
    }
    var config = Uploader.Configuration()
    config.retryMillis = 0
    let scannerB = try TimelineScanner(
        source: fixture.source, derived: fixture.derived, library: fixture.library,
        database: fixture.directory.appending(path: "timeline.sqlite"),
        deviceID: pendantB, flushes: false)
    let uploader = try Uploader(
        source: fixture.source, scanner: scannerB, client: RebuildServer.client(host),
        directory: fixture.directory.appending(path: "upload"), flushes: false, rendersAudio: false,
        isActive: true, configuration: config, canRunHeavyWork: { true })
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: fixture.worker, uploader: uploader))

    // Run 1: old pendant A fails with 422, paired pendant B succeeds, run succeeds.
    try await driver.run(status(at: 400))
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantB)/speech/").count == 1)
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").isEmpty)

    // Run 2: server now accepts A, so A uploads cleanly.
    try await driver.run(status(at: 400))
    #expect(RebuildServer.requests(host, "PUT", "/sources/\(pendantA)/speech/").count == 1)
}
