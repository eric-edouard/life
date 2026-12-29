import Foundation
import LifeWire
import Observation
import Synchronization

/// One photo or file on its way to Life's Mac: a file of the phone's own, never held in memory, gone once the Mac has it
/// or nothing shows it any more. Read each part where it is drawn: `share` moves ten times a second.
@preconcurrency
@MainActor @Observable public final class Upload: Identifiable {
    nonisolated public let id = UUID()
    nonisolated public let byteCount: Int
    /// The phone's copy, this upload's alone; nil for a file already on Life's Mac.
    @ObservationIgnored nonisolated public let file: URL?
    /// The file once Life's Mac holds it: what his ask carries.
    public fileprivate(set) var sent: ThreadFile?
    /// Why it could not go, in plain words; a tap tries again.
    public fileprivate(set) var failure: String?
    /// How much of it went, from 0 to 1.
    public fileprivate(set) var share = 0.0

    @ObservationIgnored fileprivate var task: Task<Void, Never>?
    @ObservationIgnored fileprivate var plan: Uploads.Plan?
    /// Which try is under way: an earlier one's late bytes count for nothing.
    @ObservationIgnored fileprivate var tries = 0
    /// He left the app while it went: a lost connection is then no failure.
    @ObservationIgnored fileprivate var isCutByLeaving = false

    /// A file to send: it is deleted with this upload.
    nonisolated public init(file: URL) {
        self.file = file
        byteCount = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    }

    /// A file already on Life's Mac.
    public init(sent: ThreadFile, byteCount: Int) {
        file = nil
        self.byteCount = byteCount
        self.sent = sent
    }

    deinit { deleteFile() }

    /// Marks a local file ready to send with the message rather than uploading ahead of time.
    public func markReady(as file: ThreadFile) {
        guard sent == nil, plan == nil else { return }
        sent = file
    }

    /// Deletes this upload's temporary file immediately.
    nonisolated public func dropFile() { deleteFile() }

    nonisolated fileprivate func deleteFile() {
        if let file { try? FileManager.default.removeItem(at: file) }
    }
}

/// The phone's uploads to Life's Mac: three at once, the others in their order, whatever page shows them. A composer
/// starts, retries and removes them, and draws each from its `Upload`.
@preconcurrency
@MainActor public final class Uploads {
    /// How one goes: `send` gives Life's file, hearing the bytes gone; `keptAt`, where the phone keeps its copy of it
    /// then, nil when it keeps none.
    struct Plan {
        let send: Send
        let keptAt: ((ThreadFile) -> URL)?
    }
    public typealias Send =
        @MainActor (_ file: URL, _ sent: @escaping @Sendable (Int64) -> Void) async throws -> ThreadFile

    static let atOnce = 3

    private var waiting: [Upload] = []
    private var going: [Upload] = []
    private var isAway = false
    /// One was cut while he is away: the way is gone, so nothing starts until he is back.
    private var isPaused = false
    /// Ends iOS's background time, while it runs.
    private var endAwake: (() -> Void)?
    private let stayAwake: () -> () -> Void
    private let keepUnlocked: (Bool) -> Void
    private let failed: (String) -> Void

    /// `stayAwake` asks iOS for its short background time and gives its end; `keepUnlocked` holds off the phone's own lock, which
    /// would cut a long one again and again; `failed` says why one could not go.
    public init(
        stayAwake: @escaping () -> () -> Void, keepUnlocked: @escaping (Bool) -> Void,
        failed: @escaping (String) -> Void
    ) {
        self.stayAwake = stayAwake
        self.keepUnlocked = keepUnlocked
        self.failed = failed
    }

    /// Where uploads' own files are: temporary, so in no backup.
    nonisolated private static let folder = URL.temporaryDirectory.appending(path: "uploads")

    /// A place for a new upload's file.
    nonisolated public static func newFile() throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: UUID().uuidString)
    }

    /// Deletes what a killed app left: nothing goes yet at launch.
    nonisolated public static func sweepAtLaunch() { try? FileManager.default.removeItem(at: folder) }

    public func start(_ upload: Upload, keptAt: ((ThreadFile) -> URL)?, send: @escaping Send) {
        guard upload.file != nil, upload.sent == nil, upload.plan == nil else { return }
        upload.plan = Plan(send: send, keptAt: keptAt)
        waiting.append(upload)
        goOn()
    }

    /// Sends a failed one again, from the beginning.
    public func retry(_ upload: Upload) {
        guard upload.plan != nil, upload.failure != nil else { return }
        upload.failure = nil
        waiting.append(upload)
        goOn()
    }

    /// Stops it at once and deletes its file.
    public func remove(_ upload: Upload) {
        waiting.removeAll { $0 === upload }
        going.removeAll { $0 === upload }
        upload.task?.cancel()
        (upload.task, upload.plan) = (nil, nil)
        upload.deleteFile()
        goOn()
    }

    /// Another Life, or none: none of the last one's goes on.
    public func startOver() {
        let all = going + waiting
        waiting = []
        all.forEach(remove)
    }

    /// He left the app: what goes has iOS's short time to end.
    public func left() {
        isAway = true
        for upload in going { upload.isCutByLeaving = true }
        goOn()
    }

    /// He is back: what leaving cut goes again.
    public func cameBack() {
        (isAway, isPaused) = (false, false)
        goOn()
    }

    private func goOn() {
        while !isPaused, going.count < Self.atOnce, !waiting.isEmpty {
            let upload = waiting.removeFirst()
            going.append(upload)
            go(upload)
        }
        keepUnlocked(!isAway && !going.isEmpty)
        if going.isEmpty || !isAway {
            endAwake?()
            endAwake = nil
        } else if endAwake == nil {
            endAwake = stayAwake()
        }
    }

    private func go(_ upload: Upload) {
        guard let file = upload.file, let plan = upload.plan else { return }
        (upload.share, upload.isCutByLeaving) = (0, isAway)
        upload.tries += 1
        let attempt = upload.tries
        let total = Double(max(upload.byteCount, 1))
        let lastSaid = Mutex(ContinuousClock.now - .seconds(1))
        upload.task = Task { [weak self, weak upload] in
            let outcome: Result<ThreadFile, MCPError>
            do {
                outcome = .success(
                    try await plan.send(file) { bytes in
                        let share = min(1, Double(bytes) / total)
                        let isTime = lastSaid.withLock { last in
                            let now = ContinuousClock.now
                            guard share >= 1 || now - last >= .milliseconds(100) else { return false }
                            last = now
                            return true
                        }
                        guard isTime else { return }
                        Task { @MainActor in
                            guard let upload, upload.tries == attempt, upload.task != nil else { return }
                            upload.share = max(upload.share, share)
                        }
                    })
            } catch { outcome = .failure(MCPError.of(error)) }
            // Removed meanwhile: nothing of it is left to say.
            guard !Task.isCancelled, let self, let upload else { return }
            self.end(upload, outcome)
        }
    }

    private func end(_ upload: Upload, _ outcome: Result<ThreadFile, MCPError>) {
        going.removeAll { $0 === upload }
        upload.task = nil
        switch outcome {
        case .success(let sent):
            if let file = upload.file, let kept = upload.plan?.keptAt?(sent) { Self.move(file, to: kept) }
            upload.deleteFile()
            upload.sent = sent
        case .failure(let error)
        where upload.isCutByLeaving && (error.isTransient || error == .offline || error == .timedOut):
            upload.share = 0
            isPaused = isAway
            waiting.insert(upload, at: 0)
        case .failure(let error):
            upload.failure = error.reason
            failed(error.reason)
        }
        goOn()
    }

    /// The same file sent twice: the newest copy stays.
    private static func move(_ file: URL, to kept: URL) {
        try? FileManager.default.createDirectory(
            at: kept.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: kept)
        try? FileManager.default.moveItem(at: file, to: kept)
    }
}
