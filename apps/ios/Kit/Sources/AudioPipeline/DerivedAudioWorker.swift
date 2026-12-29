import BackgroundWork
import AVFoundation
import Foundation
import PendantProtocol
import SourceStore
import Timeline

/// Consumes the source store's derived job queue: decodes each job's pages, writes playback files and labels activity.
///
/// It only reads the source store and only writes the job queue and the derived directory, so a failure here can never
/// touch ACK or capture: the job goes back to the queue with backoff (`SourceStore.failJob`). Each finished playback
/// file has a sidecar written last, which is the checkpoint: a retried job skips finished files.
public actor DerivedAudioWorker {
    private var idleDetector: SileroDetector?
    private var backgroundMeter: BackgroundBudgetMeter?
    private let event: @Sendable (String, [String: String]) -> Void
    private let store: SourceStore
    private let output: DerivedAudioDirectory
    private let canRunHeavyWork: @Sendable () -> Bool
    private let wall: @Sendable () -> Double
    /// Decoded audio held at once: 30 s.
    static let chunkMillis: Int64 = 30_000
    /// Playback files are kept this long after their audio ends: a week.
    static let keepSeconds: TimeInterval = 7 * 86_400
    /// A file written this recently is never evicted (just rebuilt, perhaps playing): a day.
    static let graceSeconds: TimeInterval = 86_400
    private let encodesAudio: Bool

    public init(
        store: SourceStore, output: DerivedAudioDirectory,
        canRunHeavyWork: @escaping @Sendable () -> Bool = DerivedAudioWorker.deviceAllowsHeavyWork,
        event: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in },
        wall: @escaping @Sendable () -> Double = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.init(
            store: store, output: output, canRunHeavyWork: canRunHeavyWork, event: event, wall: wall,
            encodesAudio: true)
    }

    internal init(
        store: SourceStore, output: DerivedAudioDirectory,
        canRunHeavyWork: @escaping @Sendable () -> Bool,
        event: @escaping @Sendable (String, [String: String]) -> Void,
        wall: @escaping @Sendable () -> Double,
        encodesAudio: Bool
    ) {
        self.event = event
        self.wall = wall
        self.store = store
        self.output = output
        self.canRunHeavyWork = canRunHeavyWork
        self.encodesAudio = encodesAudio
    }

    /// Speech stays available in Low Power Mode and on a hot phone: only critical heat stops it. A "Hey Life" the live
    /// check missed waits for this upload. Backups can wait.
    public static func allowsSpeech() -> Bool { allowsSpeech(at: ProcessInfo.processInfo.thermalState) }

    static func allowsSpeech(at heat: ProcessInfo.ThermalState) -> Bool { heat != .critical }

    public static func deviceAllowsHeavyWork() -> Bool {
        allowsHeavyWork(
            at: ProcessInfo.processInfo.thermalState, isLowPower: ProcessInfo.processInfo.isLowPowerModeEnabled)
    }

    static func allowsHeavyWork(at heat: ProcessInfo.ThermalState, isLowPower: Bool) -> Bool {
        ![.serious, .critical].contains(heat) && !isLowPower
    }

    /// Runs due jobs until the queue is empty, the task is cancelled or the device should rest. Returns how many
    /// jobs completed. Checked between jobs and chunks; a job interrupted by cancellation is retried later.
    /// `finished` is handed each playback file's sidecar of a job, written now or before, ahead of the job's completion:
    /// a crash in between leaves the job to run again, and it hands them again.
    @discardableResult
    public func run(finished: @Sendable (PlaybackSegment) async throws -> Void) async -> Int {
        guard backgroundMeter == nil else { return 0 }
        backgroundMeter = BackgroundBudgetMeter(.derivedAudio, wall: wall)
        defer {
            if let meter = backgroundMeter { event("background.budget", meter.fields) }
            backgroundMeter = nil
        }
        var completed = 0
        while !Task.isCancelled, canRunHeavyWork(), backgroundMeter?.admit() == true,
            let job = await nextJob()
        {
            do {
                try await process(job, finished: finished)
                try await store.completeJob(job.id)
                completed += 1
            } catch {
                // Cancellation (capture needs the phone, the background task expired) is not the job's fault.
                if Task.isCancelled || error is CancellationError {
                    try? await store.releaseJob(job.id)
                } else {
                    try? await store.failJob(job.id, error: String(describing: error))
                }
            }
        }
        return completed
    }

    /// The next due job, `nil` too when the queue can't be read: the next run asks again. Pages of an unknown device
    /// wait for a build that reads them.
    private func nextJob() async -> DerivedJob? {
        do {
            return try await store.claimJob(matching: { DeviceKind(deviceID: $0) != nil })
        } catch {
            event("derived.claim_failed", ["error": String(describing: error)])
            return nil
        }
    }

    /// Playback files analyzed before Silero ran on the phone are rebuilt: their audio is removed, so the job skips no
    /// piece, and `encode` rewrites the sidecar. A hidden marker (not in backups) makes later calls one file read.
    public func requeueStaleAnalysis() async throws {
        let marker = output.url.appending(path: ".analysis")
        guard (try? String(contentsOf: marker, encoding: .utf8)) != SileroDetector.analyzer else { return }
        for (device, pages) in try output.staleAnalysis() {
            // An evicted file is skipped by jobs: unmark it so this one re-encodes and gains Silero's windows.
            if var segment = output.segment(device, pages: pages), segment.evicted == true {
                segment.evicted = nil
                try output.write(segment)
            }
            try? FileManager.default.removeItem(at: output.audioURL(device, pages: pages))
            try await store.requeueJob(deviceID: device, indices: pages)
        }
        try Data(SileroDetector.analyzer.utf8).write(to: marker, options: .atomic)
    }

    func process(_ job: DerivedJob, finished: @Sendable (PlaybackSegment) async throws -> Void) async throws {
        let scan = try await PageScan.scan(store, deviceID: job.deviceID, indices: job.indices)
        try FileManager.default.createDirectory(at: output.directory(job.deviceID), withIntermediateDirectories: true)
        if !scan.gaps.isEmpty { try output.write(pageGaps: scan.gaps, deviceID: job.deviceID, job: job.indices) }
        let clock = try await ClockModel.load(store, deviceID: job.deviceID, from: job.indices.lowerBound)
        let source = SourceAudio(store: store, deviceID: job.deviceID, pages: scan.pages, clock: clock)
        // A sidecar without its audio (restored from a backup) is rebuilt, not skipped. An evicted one is finished.
        let done = { [output] (pages: ClosedRange<UInt64>) -> PlaybackSegment? in
            guard let segment = output.segment(job.deviceID, pages: pages),
                segment.evicted == true
                    || FileManager.default.fileExists(atPath: output.audioURL(job.deviceID, pages: pages).path)
            else { return nil }
            return segment
        }
        for span in source.spans {
            for piece in Self.pieces(span) {
                let segment = if let done = done(piece.pages) { done } else { try await encode(piece, from: source) }
                try await finished(segment)
            }
        }
    }

    /// Cuts a span into playback files at page boundaries, each at most about `PlaybackSegment.maxMillis` long.
    /// The pieces tile the span; a short silence before a cut stays in the earlier file.
    static func pieces(_ span: CaptureSpan) -> [(pages: ClosedRange<UInt64>, interval: Range<CaptureInstant>)] {
        var pieces: [(pages: ClosedRange<UInt64>, interval: Range<CaptureInstant>)] = []
        for run in span.runs {
            if let last = pieces.last,
                last.pages.upperBound == run.page
                    || last.interval.lowerBound.distance(to: run.end) <= PlaybackSegment.maxMillis
            {
                pieces[pieces.count - 1] = (last.pages.lowerBound...run.page, last.interval.lowerBound..<run.end)
            } else {
                if let last = pieces.last {
                    pieces[pieces.count - 1].interval = last.interval.lowerBound..<run.start
                }
                pieces.append((run.page...run.page, run.start..<run.end))
            }
        }
        return pieces
    }

    private func encode(
        _ piece: (pages: ClosedRange<UInt64>, interval: Range<CaptureInstant>), from source: SourceAudio
    ) async throws -> PlaybackSegment {
        guard encodesAudio else {
            let final: URL = output.audioURL(source.deviceID, pages: piece.pages)
            try Data().write(to: final, options: .atomic)
            let segment: PlaybackSegment = .init(
                deviceID: source.deviceID, file: final.lastPathComponent, pages: piece.pages,
                interval: piece.interval, decodeGaps: [], windows: [])
            try output.write(segment)
            return segment
        }
        var energy: [ActivityWindow] = []
        // Take it out before suspending. A failed or interrupted file leaves no state for the next one.
        let silero = try idleDetector ?? SileroDetector()
        idleDetector = nil
        var gaps: [DecodeGap] = []
        let final = try await writeAudio(piece.pages, piece.interval, from: source) { chunk, start in
            energy += EnergyDetector.windows(chunk.samples, start: start)
            try silero.append(chunk.samples)
            gaps += chunk.gaps
        }
        let classified = try SoundClassifier.windows(file: final, start: piece.interval.lowerBound)
        let segment = try PlaybackSegment(
            deviceID: source.deviceID, file: final.lastPathComponent, pages: piece.pages,
            interval: piece.interval, decodeGaps: gaps,
            windows: (energy + classified
                + silero.windows(start: piece.interval.lowerBound, millis: piece.interval.millis))
                .map(StoredWindow.init))
        try output.write(segment)
        do {
            try silero.reset()
            idleDetector = silero
        } catch {
            // Leave idleDetector nil so the next piece opens a fresh detector.
        }
        return segment
    }

    /// Encodes `interval` as the playback file of `pages`: written beside it, moved into place once whole. `analyze`
    /// sees each chunk and where it starts.
    private func writeAudio(
        _ pages: ClosedRange<UInt64>, _ interval: Range<CaptureInstant>, from source: SourceAudio,
        analyze: (_ chunk: (samples: [Float], gaps: [DecodeGap]), _ start: CaptureInstant) throws -> Void = { _, _ in }
    ) async throws -> URL {
        let final = output.audioURL(source.deviceID, pages: pages)
        let partial = final.deletingPathExtension().appendingPathExtension("partial.m4a")
        let file = try AVAudioFile(
            forWriting: partial, settings: PlaybackEncoding.settings, commonFormat: .pcmFormatFloat32,
            interleaved: false)
        for start in stride(from: interval.lowerBound, to: interval.upperBound, by: Self.chunkMillis) {
            try Task.checkCancellation()
            guard canRunHeavyWork(), backgroundMeter?.admit() != false else { throw CancellationError() }
            let chunk = try await source.samples(start..<min(start.advanced(by: Self.chunkMillis), interval.upperBound))
            try file.write(from: PendantAudio.buffer(chunk.samples))
            try analyze(chunk, start)
            await Task.yield()
        }
        file.close()
        try? FileManager.default.removeItem(at: final)
        try FileManager.default.moveItem(at: partial, to: final)
        return final
    }

    // MARK: Eviction

    /// Deletes the playback files of every device whose audio ended over a week before `now`, to save space: they are
    /// about twice the size of the source packs. Each sidecar stays, analysis windows and decode gaps included, marked
    /// evicted. A file written in the last day stays. Returns how many files were deleted.
    ///
    /// Only the playback files still on disk are looked at, and a sidecar is decoded only once its file is past the
    /// grace day: decoding every sidecar ever written (the archive's thousands, evicted ones included) took the phone
    /// 84 s of a sync run while a "Hey Life" ask waited behind it (21 Dec 2026). A cancelled run stops between files.
    @discardableResult
    public func evictPlayback(now: Date = .now) throws -> Int {
        let ended = CaptureInstant(now.addingTimeInterval(-Self.keepSeconds))
        let written = now.addingTimeInterval(-Self.graceSeconds)
        var count = 0
        for device in try output.devices() {
            for (pages, modified) in try output.playbackFiles(deviceID: device) where modified < written {
                try Task.checkCancellation()
                guard let segment = output.segment(device, pages: pages), segment.interval.upperBound < ended
                else { continue }
                try output.evict(device, pages: pages)
                count += 1
            }
        }
        return count
    }
}
