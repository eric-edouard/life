import CaptureTypes
import Foundation
import Library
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
        let library = try LibraryStore(directory: directory)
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
