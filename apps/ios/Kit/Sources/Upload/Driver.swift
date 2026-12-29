import BackgroundWork
import CaptureTypes
import AudioPipeline
import Capture
import Foundation
import Library
import ServerAPI

/// An event for the app's log (`bun run events`): a name and its fields, ids, counts and times only, never content.
public typealias AppEvent = @Sendable (String, [String: String]) -> Void

extension Duration {
    var millis: Int64 { Int64(self / .milliseconds(1)) }
}

/// The process's CPU time so far, every thread's, in milliseconds.
var cpuMillis: Int64 { Int64(clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) / 1_000_000) }

/// The phone's one run (docs/sync.md). Its steps, in order:
///
/// 1. **The outbox**: the owner's edits, in the order made, before anything else, so an edit never waits behind
///    derived audio or a backlog.
/// 2. **The push token**, until the paired server has it (`PushToken`): the server wakes the phone only with it, so
///    it never waits on the feed.
/// 3. **Derived audio**: playback files and speech labels for new pages.
/// 4. **The feed**, pulled into the cache: the newest quiet ranges, so fragments leave them out, and
///    the fragments the server withdrew, whose pages go again.
/// 5. **The uploader**: speech fragments, then timeline facts.
/// 6. **Eviction**, once a day: playback files whose audio ended over a week ago go (playing one rebuilds it). After
///    the uploader, so new speech never waits for it.
/// 7. **The location history**.
///
/// The raw backup is no step: one item can take minutes, so it goes in a lane of its own beside the runs
/// (`Uploader.backUp`, which the app starts), and new speech never waits for it. A step that can't reach the server
/// throws and the run stops there (after derived audio, which needs no server): the next one starts again from the top,
/// and nothing is lost or sent twice. Without a capture half (a simulated Pendant in the simulator) only the outbox and
/// the feed run. Each run ends with a `run.done` event: its milliseconds and the process's CPU milliseconds (`cpuMs`),
/// and each step it finished with its own (`audio 1200/950`: wall/CPU).
public struct Driver: Sendable {
    /// What a run does with the phone's own audio.
    public struct Capture: Sendable {
        let worker: DerivedAudioWorker
        let uploader: Uploader

        public init(worker: DerivedAudioWorker, uploader: Uploader) {
            self.worker = worker
            self.uploader = uploader
        }
    }

    let library: LibraryStore
    let client: ServerClient
    let capture: Capture?
    let event: AppEvent
    /// The defaults suite the push token is kept in (`PushToken`): a test's own; nil is the app's standard one.
    let tokenSuite: String?
    /// Invoked when the server reports `pushTokenRegistered == false` so the phone re-registers with APNs.
    let onPushTokenNeeded: (@Sendable () -> Void)?
    private let wall: @Sendable () -> Double

    public init(
        library: LibraryStore, client: ServerClient, capture: Capture?, event: @escaping AppEvent = { _, _ in },
        tokenSuite: String? = nil,
        onPushTokenNeeded: (@Sendable () -> Void)? = nil,
        wall: @escaping @Sendable () -> Double = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.library = library
        self.client = client
        self.capture = capture
        self.event = event
        self.tokenSuite = tokenSuite
        self.onPushTokenNeeded = onPushTokenNeeded
        self.wall = wall
    }

    public var uploader: Uploader? { capture?.uploader }

    /// One run, steps in order. `status`: the Pendant's as the run starts, what it vouches is saved
    /// (`FactsBuilder.savedThrough`). Returns whether it changed the server's data screens show: an edit settled, or
    /// the feed brought something. New audio alone doesn't count: it moves every run while the Pendant records, and the
    /// feed follows within minutes.
    @discardableResult
    public func run(_ status: CaptureStatus) async throws -> Bool {
        let start = (wall: ContinuousClock.now, cpu: cpuMillis)
        var lap = start
        var steps: [String] = []
        func done(_ step: String) {
            let now = (wall: ContinuousClock.now, cpu: cpuMillis)
            steps.append("\(step) \(lap.wall.duration(to: now.wall).millis)/\(now.cpu - lap.cpu)")
            lap = now
        }
        defer {
            event(
                "run.done",
                [
                    "ms": "\(start.wall.duration(to: .now).millis)", "cpuMs": "\(cpuMillis - start.cpu)",
                    "steps": steps.joined(separator: ", "),
                ])
        }
        // The edits first; if they can't go, the phone's own derived audio still runs before the run stops.
        var unsent: (any Error)?
        var changed = false
        do {
            changed = try await Outbox.replay(library, client: client)
        } catch {
            unsent = error
        }
        done("outbox")
        // Never behind the feed: a pull that keeps failing would keep the owner's notifications on a token Apple refuses.
        let defaults: UserDefaults = tokenSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
        if let fields = await PushToken.send(with: client, in: defaults) {
            event("push.device_token", fields)
        }
        // Read before the store is scanned: what the status vouches for is already saved.
        let savedThrough = FactsBuilder.savedThrough(status)
        if let capture {
            try? await capture.worker.requeueStaleAnalysis()
            await capture.worker.run { try await capture.uploader.scanner.index($0) }
            done("audio")
        }
        if let unsent { throw unsent }
        var meter = BackgroundBudgetMeter(.sync, wall: wall)
        defer { event("background.budget", meter.fields) }
        // A failed pull doesn't hold the speech back once one whole pull brought the quiet ranges; before that (a
        // restored phone), the server may hold ranges of this phone's dictation it lacks, so no speech goes.
        var unpulled: (any Error)?
        do {
            changed = try await pull(wait: 0, meter: &meter) || changed
            done("feed")
        } catch {
            unpulled = error
        }
        let mayUpload = try await library.hasPulledWholeFeed()
        if let capture, mayUpload {
            try await capture.uploader.run(savedThrough: savedThrough, savedPage: status.backlog?.value.savedPage)
            done("upload")
        }
        // The day's eviction comes after the speech went, so a "Hey Life" ask never waits behind it (21 Dec 2026).
        if let capture {
            let evicted = defaults.object(forKey: Self.evictedKey) as? Date ?? .distantPast
            if Date.now.timeIntervalSince(evicted) > 86_400 {
                // A failed pass waits for tomorrow too: tried again at every run, it kept the phone hot for three days
                // (29 Dec 2026). Only a cancelled one is still due.
                do {
                    try await capture.worker.evictPlayback()
                    defaults.set(Date.now, forKey: Self.evictedKey)
                } catch is CancellationError {
                } catch {
                    defaults.set(Date.now, forKey: Self.evictedKey)
                    event("playback.evict_failed", ["error": "\(error)"])
                }
                done("evict")
            }
        }
        if let unpulled { throw unpulled }
        guard capture != nil else { return changed }
        try await sendLocations(meter: &meter)
        done("locations")
        return changed
    }

    private static let evictedKey = "playbackEvictedAt"

    /// The feed from the cache's cursor, page after page; `wait` holds the first request while nothing is newer.
    /// Returns whether it brought anything (the cursor moved).
    @discardableResult
    public func pull(wait: Int = 0) async throws -> Bool {
        var meter = BackgroundBudgetMeter(.sync, wall: wall)
        defer { event("background.budget", meter.fields) }
        return try await pull(wait: wait, meter: &meter)
    }

    private func pull(wait: Int, meter: inout BackgroundBudgetMeter) async throws -> Bool {
        let start: String? = try await library.feedCursor()
        var cursor: String? = start
        var more: Bool = true
        var hold: Int = wait
        while more, meter.admit() {
            let data: Data = try await client.feed(since: cursor, wait: hold)
            // A fragment the server withdrew (a quiet range touched it) moves the uploader's cursor back.
            let page: (cursor: String, more: Bool) = try await library.apply(feed: data) {
                try await uploader?.withdrawn($0)
            }
            (cursor, more, hold) = (page.cursor, page.more, 0)
        }
        if !more, try await !library.feed().pushTokenRegistered {
            let defaults: UserDefaults = tokenSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
            PushToken.markUnsent(in: defaults)
            onPushTokenNeeded?()
        }
        return cursor != start
    }

    /// Fixes and visits the server's location history doesn't have yet, a batch at a time.
    private func sendLocations(meter: inout BackgroundBudgetMeter) async throws {
        while !Task.isCancelled, meter.admit() {
            let (fixes, visits) = try await library.unsentLocations(limit: 500)
            if fixes.isEmpty && visits.isEmpty { return }
            try await client.addLocationHistory(fixes: fixes, visits: visits)
            try await library.markSent(fixes: fixes, visits: visits)
        }
    }
}
