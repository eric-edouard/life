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
