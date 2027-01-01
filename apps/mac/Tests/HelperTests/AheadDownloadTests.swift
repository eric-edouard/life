import CryptoKit
import Foundation
import MacRecovery
import Sparkle
import Testing
@testable import LifeApp
@testable import LifeAppWire

@MainActor struct AheadDownloadTests {
    private let bytes = Data("a release, made up".utf8)
    private let signer = Curve25519.Signing.PrivateKey()
    private var key: String { signer.publicKey.rawRepresentation.base64EncodedString() }
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)

    private func package(
        _ version: String = "1.9.0", signature: String? = nil, size: Int? = nil
    ) throws -> AheadDownload.Package {
        AheadDownload.Package(
            version: version, url: try #require(URL(string: "https://example.test/Life-\(version).zip")),
            size: UInt64(size ?? bytes.count),
            signature: try signature ?? signer.signature(for: bytes).base64EncodedString())
    }

    /// Counts the downloads and writes what "GitHub" sends.
    private actor GitHub {
        private(set) var downloads = 0
        func send(_ bytes: Data, to file: URL) throws {
            downloads += 1
            try bytes.write(to: file)
        }
    }

    private func ahead(_ github: GitHub) -> AheadDownload {
        AheadDownload(folder: folder, key: key) { [bytes] _, file in try await github.send(bytes, to: file) }
    }

    private func settled(_ isDone: @MainActor () async -> Bool) async throws {
        for _ in 0..<200 where await !isDone() { try await Task.sleep(for: .milliseconds(10)) }
        #expect(await isDone())
    }

    @Test("update-ahead-served-once: a checked file reaches Sparkle from this Mac, whole, once, and nothing is left")
    func servedOnce() async throws {
        defer { Files.remove(folder) }
        let github = GitHub()
        let ahead = ahead(github)
        let package = try package()
        for _ in 0..<3 { ahead.want(package) }
        try await settled { ahead.ready == package }
        #expect(await github.downloads == 1)

        #expect(ahead.handOver(try #require(URL(string: "https://example.test/other.zip"))) == nil)
        let local = try #require(ahead.handOver(package.url))
        #expect(local.host() == "localhost" && local.lastPathComponent == "Life-1.9.0.zip")
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        let session = URLSession(configuration: .ephemeral)
        let guess = local.deletingLastPathComponent().appending(path: "guess.zip")
        #expect((try await session.data(from: guess).1 as? HTTPURLResponse)?.statusCode == 404)
        let (served, answer) = try await session.data(from: local)
        #expect((answer as? HTTPURLResponse)?.statusCode == 200)
        #expect(served == bytes)
        await #expect(throws: (any Error).self) { try await session.data(from: local) }
        // The next try, if this one fails, takes the release from GitHub again.
        #expect(ahead.handOver(package.url) == nil)
    }

    @Test("update-ahead-checked: a file that isn't the release's is deleted, never handed over, and rests an hour")
    func refused() async throws {
        defer { Files.remove(folder) }
        let other = try Curve25519.Signing.PrivateKey().signature(for: bytes).base64EncodedString()
        for wrong in [try package(signature: other), try package(size: 3), try package(signature: "")] {
            let github = GitHub()
            let ahead = ahead(github)
            ahead.want(wrong)
            let file = folder.appending(path: "1.9.0/Life-1.9.0.zip")
            try await settled { await github.downloads == 1 && !FileManager.default.fileExists(atPath: file.path) }
            try await Task.sleep(for: .milliseconds(50))
            #expect(ahead.ready == nil && ahead.handOver(wrong.url) == nil)
            ahead.want(wrong)
            try await Task.sleep(for: .milliseconds(50))
            #expect(await github.downloads == 1)
            ahead.want(wrong, now: Files.now + AheadDownload.restMs + 1000)
            try await settled { await github.downloads == 2 }
            ahead.clear()
        }
    }

    @Test(
        "update-ahead-kept: a restart of Life checks the file again instead of downloading, and a newer one replaces it"
    )
    func kept() async throws {
        defer { Files.remove(folder) }
        let first = GitHub()
        let before = ahead(first)
        let package = try package()
        before.want(package)
        try await settled { before.ready == package }

        let second = GitHub()
        let after = ahead(second)
        after.want(package)
        try await settled { after.ready == package }
        #expect(await second.downloads == 0)

        let newer = try self.package("1.9.1")
        after.want(newer)
        #expect(after.ready == nil)
        try await settled { after.ready == newer }
        #expect(!FileManager.default.fileExists(atPath: folder.appending(path: "1.9.0").path))
        after.clear()
        #expect(after.ready == nil && !FileManager.default.fileExists(atPath: folder.path))
    }

    /// By selector: Sparkle marks this initializer deprecated, and warnings are errors here.
    private func release(_ signature: String?) throws -> SUAppcastItem {
        var enclosure = [
            "url": "https://example.test/Life-1.9.0.zip", "length": "\(bytes.count)", "sparkle:version": "1.9.0",
            "sparkle:shortVersionString": "1.9.0",
        ]
        enclosure["sparkle:edSignature"] = signature
        let blank = try #require(class_createInstance(SUAppcastItem.self, 0) as? SUAppcastItem)
        let item = blank.perform(NSSelectorFromString("initWithDictionary:"), with: ["enclosure": enclosure])
        return try #require(item?.takeUnretainedValue() as? SUAppcastItem)
    }

    @Test("update-ahead-switch: only his switch and a standing offer download, and nothing installs by itself")
    func followsHisSwitch() async throws {
        defer { Files.remove(folder) }
        let root = folder.appending(path: "host-update", directoryHint: .isDirectory)
        let updates = MacUpdates(session: UpdateSession(root: root))
        let github = GitHub()
        updates.ahead = AheadDownload(folder: root.appending(path: "ahead"), key: key) { [bytes] _, file in
            try await github.send(bytes, to: file)
        }
        updates.readActiveTransaction = { nil }
        updates.automatic = true
        let signature = try signer.signature(for: bytes).base64EncodedString()
        #expect(MacUpdates.package(of: try release(nil), for: "1.8.0") == nil)
        updates.offered = MacUpdates.package(of: try release(signature), for: "1.8.0")
        #expect(updates.offered == (try package(signature: signature)))
        var answers: [SPUUserUpdateChoice] = []
        _ = updates.session.offer(target: "1.9.0", notes: nil, eligible: true) { answers.append($0) }

        // Before his settings are read, a file from before the restart stays.
        let kept = root.appending(path: "ahead/1.9.0/Life-1.9.0.zip")
        try FileManager.default.createDirectory(at: kept.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("half".utf8).write(to: kept)
        updates.tick { false }
        try await Task.sleep(for: .milliseconds(50))
        #expect(await github.downloads == 0 && updates.session.status.downloaded == nil)
        #expect(FileManager.default.fileExists(atPath: kept.path))

        updates.downloadsAhead = true
        try await settled {
            updates.tick { false }
            return updates.session.status.downloaded == true
        }
        #expect(updates.session.status.phase == "available" && updates.session.status.offerId != nil)
        #expect(answers.isEmpty)

        updates.downloadsAhead = false
        updates.tick { false }
        #expect(updates.session.status.downloaded == nil && updates.ahead.ready == nil)
        #expect(!FileManager.default.fileExists(atPath: root.appending(path: "ahead").path))
    }

    @Test("update-lookup-failed: looking again fails, and the offer on screen stands")
    func failedLookupKeepsTheOffer() throws {
        defer { Files.remove(folder) }
        let updates = MacUpdates(session: UpdateSession(root: folder))
        updates.standard = SparkleWindow()
        _ = updates.session.offer(target: "1.9.0", notes: nil, eligible: true) { _ in }
        let offerId = updates.session.status.offerId
        updates.session.beginRefresh()
        updates.session.noteRefreshChecking()
        var isAcknowledged = false
        updates.showUpdaterError(URLError(.notConnectedToInternet)) { isAcknowledged = true }
        #expect(isAcknowledged && updates.session.refresh == nil)
        #expect(updates.session.status.phase == "available" && updates.session.status.offerId == offerId)
    }
}
