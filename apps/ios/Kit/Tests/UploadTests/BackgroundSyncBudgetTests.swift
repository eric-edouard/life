import AudioPipeline
import BackgroundWork
import CaptureTypes
import Foundation
import Library
import SourceStore
import Synchronization
import Testing
@testable import Upload

struct BackgroundSyncBudgetTests {
    @Test("sync-budget-retains-partial-feed") func feedStopsAtAdmissionLimitAndResumesWithoutClaimingAWholePull()
        async throws
    {
        let host = "budget-\(UUID().uuidString).test"
        let directory = FileManager.default.temporaryDirectory.appending(path: "feed-budget-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LibraryStore(directory: directory, flushes: false)
        RebuildServer.hosts.withLock { $0[host, default: .init()].feed = #"{"cursor":"opaque:partial","more":true}"# }
        let driver = Driver(library: library, client: RebuildServer.client(host), capture: nil)
        #expect(try await driver.pull())
        #expect(RebuildServer.requests(host, "GET", "/changes").count == 16)
        #expect(try await library.feedCursor() == "opaque:partial")
        #expect(try await !library.hasPulledWholeFeed())
        RebuildServer.hosts.withLock { $0[host, default: .init()].feed = #"{"cursor":"opaque:complete","more":false}"# }
        #expect(try await driver.pull())
        #expect(try await library.hasPulledWholeFeed())
    }
}

@Test("audio-budget-keeps-sync-window") func exhaustedDerivedAudioDoesNotSpendTheFeedAndLocationWindow() async throws {
    let fixture = try ScannerFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await persistPages(0..<1, in: fixture.source)
    try await fixture.library.record(PlaceObservation(at: at(100), latitude: 12, longitude: 34, accuracyMeters: 9))
    let time = Mutex(0.0)
    let audioFields = Mutex<[String: String]>([:])
    let worker = DerivedAudioWorker(
        store: fixture.source, output: fixture.derived,
        canRunHeavyWork: {
            time.withLock { $0 = BackgroundBudget.of(.derivedAudio).wallSeconds }
            return true
        },
        event: { name, fields in
            if name == "background.budget" { audioFields.withLock { $0 = fields } }
        }, wall: { time.withLock { $0 } })
    let host = "audio-budget-\(UUID().uuidString).test"
    let driver = Driver(
        library: fixture.library, client: RebuildServer.client(host),
        capture: .init(worker: worker, uploader: try makeUploader(fixture, host: host)),
        wall: { time.withLock { $0 } })
    try await driver.run(status(at: 400))
    #expect(audioFields.withLock { $0["stopReason"] } == "wall")
    #expect(audioFields.withLock { $0["wallMs"] } == "60000")
    #expect(try await !fixture.source.queuedJobs(deviceID: "limitless-pendant").isEmpty)
    #expect(RebuildServer.requests(host, "GET", "/changes").count == 1)
    #expect(RebuildServer.requests(host, "POST", "/location-history").count == 1)
    #expect(try await fixture.library.unsentLocations(limit: 10).fixes.isEmpty)
}
