import Foundation
import LifeWire
import Synchronization
import Testing
@testable import LifeTransport

/// Uploads whose Mac answers when a test says so.
@MainActor private final class Bench {
    private(set) var tries: [Upload.ID: Int] = [:]
    private(set) var failures: [String] = []
    private(set) var awake = 0
    private(set) var isKeptUnlocked = false
    private var ends: [Upload.ID: CheckedContinuation<ThreadFile, any Error>] = [:]
    private var heard: [Upload.ID: @Sendable (Int64) -> Void] = [:]
    private(set) lazy var uploads = Uploads(
        stayAwake: { [weak self] in
            self?.awake += 1
            return { self?.awake -= 1 }
        },
        keepUnlocked: { [weak self] in self?.isKeptUnlocked = $0 },
        failed: { [weak self] in self?.failures.append($0) })
    let kept = URL.temporaryDirectory.appending(path: "kept-\(UUID().uuidString)")

    func upload(_ bytes: Int = 100, isKept: Bool = false) throws -> Upload {
        let file = try Uploads.newFile()
        try Data(count: bytes).write(to: file)
        let upload = Upload(file: file)
        let (id, kept) = (upload.id, kept)
        uploads.start(upload, keptAt: isKept ? { _ in kept } : nil) { [self] _, sent in
            tries[id, default: 0] += 1
            heard[id] = sent
            return try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { ends[id] = $0 }
            } onCancel: {
                Task { @MainActor in self.end(id, .failure(CancellationError())) }
            }
        }
        return upload
    }

    func hears(_ bytes: Int64, of upload: Upload) { heard[upload.id]?(bytes) }

    func lands(_ upload: Upload) { end(upload.id, .success(ThreadFile(id: "file_1", name: "a.pdf", type: "b"))) }

    func fails(_ upload: Upload, _ error: MCPError) { end(upload.id, .failure(error)) }

    private func end(_ id: Upload.ID, _ result: Result<ThreadFile, any Error>) {
        ends.removeValue(forKey: id)?.resume(with: result)
    }

    func until(_ what: () -> Bool, sourceLocation: SourceLocation = #_sourceLocation) async {
        for _ in 0..<2000 where !what() { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(what(), sourceLocation: sourceLocation)
    }
}

private func isOnDisk(_ upload: Upload) -> Bool {
    upload.file.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
}

@MainActor struct UploadsTests {
    private let bench = Bench()

    @Test func itsShareRisesThenItsFileIsKeptOrDeleted() async throws {
        let (kept, chat) = try (bench.upload(isKept: true), bench.upload())
        await bench.until { bench.tries.count == 2 }
        bench.hears(40, of: kept)
        await bench.until { kept.share == 0.4 }
        // A 401 begins it again: what he saw never goes back.
        try await Task.sleep(for: .milliseconds(120))
        bench.hears(10, of: kept)
        bench.hears(100, of: kept)
        await bench.until { kept.share == 1 }
        bench.lands(kept)
        bench.lands(chat)
        await bench.until { kept.sent != nil && chat.sent != nil }
        #expect(!isOnDisk(kept) && !isOnDisk(chat))
        #expect(FileManager.default.fileExists(atPath: bench.kept.path))
        try FileManager.default.removeItem(at: bench.kept)
    }

    @Test func threeGoAtOnceAndTheRestInOrder() async throws {
        let all = try (0..<5).map { _ in try bench.upload() }
        await bench.until { bench.tries.count == 3 }
        #expect(all[3...].allSatisfy { bench.tries[$0.id] == nil })
        bench.lands(all[1])
        await bench.until { bench.tries[all[3].id] == 1 }
        #expect(bench.tries[all[4].id] == nil)
        bench.uploads.startOver()
    }

    @Test func aRemovedOneStopsDeletesItsFileAndFreesItsPlace() async throws {
        let all = try (0..<4).map { _ in try bench.upload() }
        await bench.until { bench.tries.count == 3 }
        bench.uploads.remove(all[0])
        #expect(!isOnDisk(all[0]))
        await bench.until { bench.tries[all[3].id] == 1 }
        #expect(bench.failures.isEmpty && all[0].failure == nil)
        bench.uploads.startOver()
    }

    /// Another Life: none goes on, and none is said to have failed.
    @Test func startingOverStopsThemAll() async throws {
        let all = try (0..<5).map { _ in try bench.upload() }
        await bench.until { bench.tries.count == 3 }
        bench.uploads.startOver()
        #expect(!all.contains(where: isOnDisk))
        try await Task.sleep(for: .milliseconds(50))
        #expect(bench.tries.count == 3 && bench.failures.isEmpty)
    }

    @Test func aFailedOneSaysWhyKeepsItsFileAndGoesAgainOnATap() async throws {
        let upload = try bench.upload()
        await bench.until { bench.tries[upload.id] == 1 }
        bench.fails(upload, .failed("The Mac’s disk is full."))
        await bench.until { upload.failure != nil }
        #expect(upload.failure == "The Mac’s disk is full." && bench.failures == ["The Mac’s disk is full."])
        #expect(isOnDisk(upload))
        bench.uploads.retry(upload)
        #expect(upload.failure == nil)
        await bench.until { bench.tries[upload.id] == 2 }
        bench.lands(upload)
        await bench.until { upload.sent != nil }
    }

    @Test func oneCutByLeavingStartsAgainWhenHeIsBackAndOnlyThen() async throws {
        let upload = try bench.upload()
        await bench.until { bench.tries[upload.id] == 1 }
        bench.uploads.left()
        #expect(bench.awake == 1)
        bench.fails(upload, .unreachable)
        // Nothing goes any more: iOS gets its background time back.
        await bench.until { bench.awake == 0 }
        #expect(upload.failure == nil && bench.tries[upload.id] == 1)
        bench.uploads.cameBack()
        await bench.until { bench.tries[upload.id] == 2 }
        // Cut again with him there: said.
        bench.fails(upload, .unreachable)
        await bench.until { upload.failure != nil }
    }

    /// The others go on in the time iOS gives, until one is cut.
    @Test func theRestGoOnWhileHeIsAwayUntilOneIsCut() async throws {
        let all = try (0..<5).map { _ in try bench.upload() }
        await bench.until { bench.tries.count == 3 }
        bench.uploads.left()
        bench.lands(all[0])
        await bench.until { bench.tries[all[3].id] == 1 }
        #expect(bench.awake == 1)
        bench.fails(all[3], .streamDropped)
        bench.lands(all[1])
        await bench.until { all[1].sent != nil }
        #expect(bench.tries[all[4].id] == nil && bench.tries[all[3].id] == 1)
        bench.uploads.cameBack()
        await bench.until { bench.tries[all[3].id] == 2 }
        #expect(bench.awake == 0 && bench.failures.isEmpty)
        bench.uploads.startOver()
    }

    /// A refusal is the Mac's own answer, whether he left or not.
    @Test func aRefusalWhileHeIsAwayIsSaid() async throws {
        let upload = try bench.upload()
        await bench.until { bench.tries[upload.id] == 1 }
        bench.uploads.left()
        bench.fails(upload, .failed("The Mac’s disk is full."))
        await bench.until { upload.failure == "The Mac’s disk is full." }
        #expect(bench.awake == 0)
    }

    /// The phone put down with Life open would lock itself and cut a long one, again and again.
    @Test func thePhoneStaysUnlockedOnlyWhileOneGoesAndHeIsThere() async throws {
        #expect(!bench.isKeptUnlocked)
        let upload = try bench.upload()
        #expect(bench.isKeptUnlocked)
        await bench.until { bench.tries[upload.id] == 1 }
        bench.uploads.left()
        #expect(!bench.isKeptUnlocked)
        bench.fails(upload, .unreachable)
        await bench.until { bench.awake == 0 }
        #expect(!bench.isKeptUnlocked)
        bench.uploads.cameBack()
        #expect(bench.isKeptUnlocked)
        await bench.until { bench.tries[upload.id] == 2 }
        bench.fails(upload, .failed("The Mac’s disk is full."))
        await bench.until { upload.failure != nil }
        #expect(!bench.isKeptUnlocked)
        bench.uploads.retry(upload)
        #expect(bench.isKeptUnlocked)
        await bench.until { bench.tries[upload.id] == 3 }
        bench.lands(upload)
        await bench.until { upload.sent != nil }
        #expect(!bench.isKeptUnlocked)
        let removed = try bench.upload()
        bench.uploads.remove(removed)
        #expect(!bench.isKeptUnlocked)
        _ = try (0..<4).map { _ in try bench.upload() }
        #expect(bench.isKeptUnlocked)
        bench.uploads.startOver()
        #expect(!bench.isKeptUnlocked)
    }

    @Test func oneNothingShowsLeavesNoFile() async throws {
        var upload: Upload? = Upload(file: try Uploads.newFile())
        let file = try #require(upload?.file)
        try Data("a".utf8).write(to: file)
        upload = nil
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }
}
