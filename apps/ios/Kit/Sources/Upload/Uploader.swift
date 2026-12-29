import BackgroundWork
import AudioPipeline
import CryptoKit
import Foundation
import PendantProtocol
import ServerAPI
import SourceStore
import Timeline

/// Sends the phone's part to the server: speech fragments, then timeline facts with how far the speech went
/// (`sentThrough`). The server decides blocks from them (docs/timeline.md, "Fragments and blocks"); the phone keeps one
/// cursor. The app's driver runs one pass at a time: on each Bluetooth sync that saved audio, on the server's silent
/// push, in the background task and in the foreground.
///
/// One rule decides what goes up: kept speech on every page the server doesn't hold, across the whole archive. Below
/// the cursor (`nextPage`) every page is with the server or has nothing to send. Past it, the server's pages
/// (`GET /sources/{id}/blocks`, read when the cursor moves back or a fragment is refused) are sent around. A page goes in
/// one fragment: the server refuses a page it holds (409 `held`), and the same pages and audio sent again answer the
/// same fragment, so a crash between the upload and the cursor's save sends nothing twice.
///
/// It reads the source store and never writes it: nothing here can feed `PageSink.ackableIndex`. Its state is in
/// `upload.sqlite`: the cursor and the heard-through it last said. `upload/` stays out of iCloud backups, so a restore
/// or a new phone starts over as a reinstall does: from the page holding the server's `sentThrough`, the server's pages
/// sent around (`restore`).
public actor Uploader {
    public struct Configuration: Sendable {
        /// Spans per timeline request.
        public var spansPerRequest = 200
        /// A failed fragment waits this long before the next run may retry it.
        public var retryMillis: Int64 = 30_000
        /// Fragment renders start no new one past this much time in a run, so the edits and the feed never wait long
        /// behind a backlog.
        public var budget: Duration = .seconds(60)

        public init() {}
    }

    var backupInFlight = false
    /// A snapshot that didn't go waits this long: each try writes a whole copy of `source.sqlite` first.
    static let snapshotRetry: Duration = .seconds(3600)
    /// No snapshot is tried before then. In memory: a relaunch tries once more.
    var snapshotDue = ContinuousClock.Instant.now
    let source: SourceStore
    let scanner: TimelineScanner
    /// The currently paired pendant's device ID (`nil` when forgotten); only this source uses live `CaptureStatus`.
    let activeDeviceID: String?
    /// The last paired pendant's device ID, used for raw backups after Forget.
    let backupDeviceID: String?
    private var scanners: [String: TimelineScanner]
    let client: ServerClient
    let db: SQLite
    let prepared: URL
    let configuration: Configuration
    /// In the background a render is followed by a rest as long as it took, so the loop stays near half a core: iOS
    /// kills a background app that holds the CPU (back-to-back Opus encodes did).
    let inBackground: @Sendable () -> Bool
    let canSendSpeech: @Sendable () -> Bool
    let canRunHeavyWork: @Sendable () -> Bool
    let rest: @Sendable (Duration) async throws -> Void
    /// Test seam matching `DerivedAudioWorker.encodesAudio`: `false` skips Opus re-encoding in scheduler tests.
    let rendersAudio: Bool
    /// Hears `upload.sent` for each fragment that goes up.
    let event: AppEvent
    /// This pass's time rendering and putting fragments, for `upload.pass`.
    private var sending = Duration.zero
    /// Packs with raw audio the owner doesn't keep, still here: no backup takes them (`letGo`).
    var withheldPacks: Set<Int64> = []
    /// Until then a "Hey Life" wake is open (`hurry`): fragments go back to back, with no background rest between.
    var hurriedUntil = ContinuousClock.Instant.now
    /// Where a "Hey Life" wake's speech is cut without waiting for heard-through (`noteCut`), until every kept second
    /// before one went. In memory: a restart loses only the hurry, and the normal rules still send the speech.
    var cutInstants: [CaptureInstant] = []
    struct Failure {
        var message: String
        var attempts: Int
        var retryAt: ContinuousClock.Instant
        var cursor: UInt64
        var status: Int?
    }
    struct DeviceState {
        var held: IndexSet?
        var unsent: Duration = .zero
        var saidSentThrough: CaptureInstant?
        var newestStored: CaptureInstant?
        var failure: Failure?
        var runError: String?
        var runErrorStatus: Int?
        var nextRetryAt: ContinuousClock.Instant?
    }
    /// Per-source in-memory upload progress, held-page cache, and errors.
    var deviceState: [String: DeviceState] = [:]
    var failure: Failure? { deviceState[deviceID]?.failure ?? deviceState.values.compactMap(\.failure).first }

    /// - Parameter directory: where `upload.sqlite` and the renders on their way live; kept out of backups.
    public init(
        source: SourceStore, scanner: TimelineScanner, client: ServerClient, directory: URL,
        isActive: Bool = true, backupDeviceID: String? = nil,
        configuration: Configuration = .init(),
        inBackground: @escaping @Sendable () -> Bool = { false },
        canRunHeavyWork: @escaping @Sendable () -> Bool = DerivedAudioWorker.deviceAllowsHeavyWork,
        canSendSpeech: @escaping @Sendable () -> Bool = DerivedAudioWorker.allowsSpeech,
        rest: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        event: @escaping AppEvent = { _, _ in }
    ) throws {
        try self.init(
            source: source, scanner: scanner, client: client, directory: directory, flushes: true, rendersAudio: true,
            isActive: isActive, backupDeviceID: backupDeviceID, configuration: configuration,
            inBackground: inBackground,
            canRunHeavyWork: canRunHeavyWork, canSendSpeech: canSendSpeech, rest: rest, event: event)
    }

    package init(
        source: SourceStore, scanner: TimelineScanner, client: ServerClient, directory: URL,
        flushes: Bool, rendersAudio: Bool = true,
        isActive: Bool = true, backupDeviceID: String? = nil,
        configuration: Configuration = .init(),
        inBackground: @escaping @Sendable () -> Bool = { false },
        canRunHeavyWork: @escaping @Sendable () -> Bool = DerivedAudioWorker.deviceAllowsHeavyWork,
        canSendSpeech: @escaping @Sendable () -> Bool = DerivedAudioWorker.allowsSpeech,
        rest: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        event: @escaping AppEvent = { _, _ in }
    ) throws {
        self.source = source
        self.scanner = scanner
        self.activeDeviceID = isActive ? scanner.deviceID : nil
        self.backupDeviceID = backupDeviceID
        self.scanners = [scanner.deviceID: scanner]
        self.client = client
        self.configuration = configuration
        self.inBackground = inBackground
        self.canSendSpeech = canSendSpeech
        self.canRunHeavyWork = canRunHeavyWork
        self.rest = rest
        self.rendersAudio = rendersAudio
        self.event = event
        // Renders are rebuilt when needed: what a crash left goes.
        prepared = directory.appending(path: "fragments", directoryHint: .isDirectory)
        try? FileManager.default.removeItem(at: prepared)
        try FileManager.default.createDirectory(at: prepared, withIntermediateDirectories: true)
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        db = try SQLite(path: directory.appending(path: "upload.sqlite").path)
        try db.migrate(Self.migrations, tooNew: UploadError.unknownSchemaVersion, flushes: flushes)
        if let prior = DeviceKind(deviceID: scanner.deviceID)?.deviceID, prior != scanner.deviceID {
            try Self.migrateSingleSourceID(db, from: prior, to: scanner.deviceID)
        }
    }

    /// Moves a fixed pendant upload cursor and pending presses to its per-device slot once on upgrade when the
    /// destination slot has no state yet (#4913).
    private static func migrateSingleSourceID(_ db: SQLite, from prior: String, to current: String) throws {
        try db.transaction {
            let hasTarget =
                try db.query("SELECT 1 FROM sources WHERE source_id = ?1 LIMIT 1", [.text(current)]) { _ in 1 }
                .first != nil
            guard !hasTarget else { return }
            try db.run("UPDATE sources SET source_id = ?2 WHERE source_id = ?1", [.text(prior), .text(current)])
            try db.run(
                "UPDATE pending_presses SET source_id = ?2 WHERE source_id = ?1", [.text(prior), .text(current)])
        }
    }

    var deviceID: String { scanner.deviceID }

    private func scannerFor(_ device: String) throws -> TimelineScanner {
        if let existing = scanners[device] { return existing }
        let created = try scanner.scanner(for: device)
        scanners[device] = created
        return created
    }

    // MARK: Runs

    /// One pass across the paired pendant first, then any other stored pendant sources: fragments, then the timeline.
    /// `savedThrough`: all audio the active Pendant captured before it is on the phone (`FactsBuilder.savedThrough`,
    /// read before this pass). `savedPage`: the end of the unbroken run of pages the phone saved (`Backlog.savedPage`),
    /// for while the active Pendant still holds a backlog. A non-network error on one source never stops the others;
    /// the first error is rethrown after the remaining sources run.
    public func run(savedThrough: Date?, savedPage: UInt64? = nil) async throws {
        let stored = try await source.devices().sorted()
        var targets: [String] = []
        if let active = activeDeviceID { targets.append(active) }
        targets.append(contentsOf: stored.filter { $0 != activeDeviceID })
        if targets.isEmpty { targets = [scanner.deviceID] }
        var firstError: (any Error)?
        for target in targets {
            let isActive = target == activeDeviceID
            if !isActive, let retryAt = deviceState[target]?.nextRetryAt, retryAt > .now { continue }
            do {
                let targetScanner = try scannerFor(target)
                try await pass(
                    device: target, scanner: targetScanner,
                    savedThrough: isActive ? savedThrough : nil,
                    savedPage: isActive ? savedPage : nil,
                    isActive: isActive)
                deviceState[target, default: .init()].runError = nil
                deviceState[target, default: .init()].runErrorStatus = nil
                deviceState[target, default: .init()].nextRetryAt = nil
            } catch {
                if error.isOfflineOrCancelled || error as? ServerClient.ClientError == .notPaired {
                    throw error
                }
                let message: String
                let status: Int?
                switch error {
                case ServerClient.ClientError.server(let code, _, let text):
                    (message, status) = (text, code)
                case let error as ServerClient.ClientError:
                    (message, status) = ("\(error)", nil)
                default:
                    (message, status) = (error.localizedDescription, nil)
                }
                deviceState[target, default: .init()].runError = message
                deviceState[target, default: .init()].runErrorStatus = status
                deviceState[target, default: .init()].nextRetryAt = .now + .milliseconds(configuration.retryMillis)
                if isActive || activeDeviceID == nil {
                    if firstError == nil { firstError = error }
                } else {
                    event(
                        "upload.device_failed",
                        ["device": target, "status": status.map(String.init) ?? "", "message": message])
                }
            }
        }
        if let firstError { throw firstError }
    }

    /// A "Hey Life" wake was heard: until `until`, a fragment goes with no background rest after it, so the wake's
    /// words reach the server as soon as speech ends. The window is short, so the CPU rest the background needs
    /// (`inBackground`) waits only a few seconds.
    public func hurry(until: ContinuousClock.Instant) {
        hurriedUntil = max(hurriedUntil, until)
    }

    /// A fragment ends at the first whole page reaching `at` (`SpeechFragment.next` rule 2), with no heard-through
    /// wait: just before a wake's greeting, so speech before it goes on its own while he asks, and at his end of speech
    /// after it, so his ask goes as soon as its page is analyzed.
    public func noteCut(at: CaptureInstant) {
        cutInstants.append(at)
    }

    private func pass(
        device: String, scanner targetScanner: TimelineScanner, savedThrough: Date?, savedPage: UInt64?, isActive: Bool
    ) async throws {
        var state = try state(of: device)
        if state == nil { state = try await restore(device: device, scanner: targetScanner) }
        guard var state else { return }
        // Each part's wall milliseconds, logged as `upload.pass` when the pass is slow, so a slow upload step says
        // where its time went (21 Dec 2026: most of it went outside the fragments' sends).
        let started = ContinuousClock.now
        var lap = started
        var laps: [String] = []
        func done(_ part: String) {
            let now = ContinuousClock.now
            laps.append("\(part) \(lap.duration(to: now).millis)")
            lap = now
        }
        defer {
            if started.duration(to: .now) >= Self.slowPass {
                event(
                    "upload.pass",
                    ["ms": "\(started.duration(to: .now).millis)", "parts": laps.joined(separator: ", ")])
            }
        }
        let timeline = try await targetScanner.scan(cursor: state.nextPage)
        // A page stored below the cursor (a late drain, a held page repaired) is sent too.
        if let stored = timeline.storedFrom {
            if stored < state.nextPage { try rewind(device: device, to: stored, &state) }
            try await targetScanner.storedSeen(from: stored)
        }
        done("scan")
        let newestStored = try await timeline.audioEnd(atOrBefore: CaptureInstant(millis: .max))
        deviceState[device, default: .init()].newestStored = newestStored
        // While the Pendant holds a backlog: what is before the saved run's last page. It sends oldest first, so every
        // page below it is on the phone (stored, a gap, or held, as for `savedThrough`); speech goes as it arrives
        // instead of after the whole backlog (27 Nov 2026). A forgotten or previous pendant has no live drain, so all
        // of its stored pages on this phone are eligible to finish uploading.
        var saved: CaptureInstant?
        if isActive {
            saved = savedThrough.map(CaptureInstant.init)
            if saved == nil, let savedPage {
                saved = try await timeline.start(ofLastRunAtOrBelow: savedPage)?
                    .advanced(by: -FactsBuilder.savedMarginMillis)
            }
        } else {
            saved = newestStored
        }
        var heard = FactsBuilder.heardThrough(
            savedThrough: saved,
            newestStored: newestStored,
            unanalyzedFrom: timeline.unanalyzedFrom, sent: state.heardThrough)
        let pendingPresses: [PendingPress] = try pendingPresses(for: device)
        // Post unposted presses immediately so the voice server requests Mac ordered proof in parallel with upload.
        for press in pendingPresses where !press.posted {
            try await client.postPress(source: device, id: press.id, pressedAt: press.at.date)
            try markPressPosted(device: device, id: press.id)
        }
        done("presses")
        sending = .zero
        let analyzed: CaptureInstant? = try await analyzedEnd(timeline)
        let cuts: [CaptureInstant] = pendingPresses.map(\.at) + (isActive ? cutInstants : [])
        let unsent: CaptureInstant? = try await sendSpeech(
            device: device, scanner: targetScanner, timeline, heardThrough: heard, state: &state, cutInstants: cuts)
        done("speech")
        // The part of `speech` spent rendering and putting fragments; the rest read, analyzed or rested in the background.
        laps.append("of it sending \(sending.millis)")
        // Every kept second before `unsent` (or all analyzed/heard, with none waiting) went: cuts at or before it did their work.
        if isActive, let through = unsent ?? analyzed ?? heard { cutInstants.removeAll { $0 <= through } }
        let pending = try await targetScanner.pendingStart(from: state.nextPage)
        // Once everything of a forgotten or replaced pendant is analyzed and sent, advance heardThrough past its end
        // so the server can close its last conversation.
        if !isActive, unsent == nil, timeline.unanalyzedFrom == nil, pending == nil, let newestStored {
            heard = FactsBuilder.heardThrough(
                savedThrough: newestStored.advanced(by: FactsBuilder.quietAllowanceMillis),
                newestStored: newestStored, unanalyzedFrom: nil, sent: heard)
        }
        var sentThrough: CaptureInstant? = unsent ?? heard
        if let pending, targetScanner.hasOverlappingRecordings {
            sentThrough = sentThrough.map { min($0, pending) }
        }
        try await sendTimeline(
            device: device, scanner: targetScanner, timeline, heard: heard, sentThrough: sentThrough, state: &state)
        done("timeline")
        var provenCoverage: CaptureInstant? = analyzed
        if let unsent {
            let beforeUnsent: CaptureInstant = unsent.advanced(by: -1)
            provenCoverage = provenCoverage.map { min($0, beforeUnsent) }
        }
        if let nextStart = pending {
            let beforeNextPage: CaptureInstant = nextStart.advanced(by: -1)
            provenCoverage = provenCoverage.map { min($0, beforeNextPage) }
        }
        try retireCoveredPresses(device: device, through: provenCoverage)
    }

    /// Persists a live short press so fragment cutting and server notification survive restarts.
    public func notePress(id: String, at: CaptureInstant) throws {
        // BEGIN IMMEDIATE serializes this check and insert with the pairing reset's DELETE.
        try db.transaction {
            guard client.isCurrent() else { throw CancellationError() }
            try db.run(
                "INSERT OR IGNORE INTO pending_presses (source_id, id, pressed_at_ms, posted) VALUES (?1, ?2, ?3, 0)",
                [.text(deviceID), .text(id), .int(at.millis)])
        }
    }

    private struct PendingPress: Equatable {
        let id: String
        let at: CaptureInstant
        let posted: Bool
    }

    private func pendingPresses(for device: String) throws -> [PendingPress] {
        try db.query(
            "SELECT id, pressed_at_ms, posted FROM pending_presses WHERE source_id = ?1 ORDER BY pressed_at_ms ASC",
            [.text(device)]
        ) {
            PendingPress(id: $0.text(0), at: CaptureInstant(millis: $0.int(1)), posted: $0.int(2) != 0)
        }
    }

    private func markPressPosted(device: String, id: String) throws {
        try db.run(
            "UPDATE pending_presses SET posted = 1 WHERE source_id = ?1 AND id = ?2",
            [.text(device), .text(id)])
    }

    private func retireCoveredPresses(device: String, through cutoff: CaptureInstant?) throws {
        guard let cutoff else { return }
        try db.run(
            "DELETE FROM pending_presses WHERE source_id = ?1 AND posted = 1 AND pressed_at_ms <= ?2",
            [.text(device), .int(cutoff.millis)])
    }

    /// Clears upload cursors and backup records belonging to an earlier paired server so a new server starts fresh via
    /// `restore()` without inheriting the old server's checkpoints. Local audio stays intact.
    public func resetServerState() throws {
        try db.transaction {
            try db.run("DELETE FROM sources")
            try db.run("DELETE FROM backup")
            try db.run("DELETE FROM pending_presses")
        }
        deviceState = [:]
    }

    /// Clear the old server’s state even when no uploader is open.
    @concurrent public static func resetServerState(in directory: URL) async throws {
        let path = directory.appending(path: "upload.sqlite").path
        guard FileManager.default.fileExists(atPath: path) else { return }
        let db = try SQLite(path: path)
        // An enqueue may have acquired the writer lock just before the pairing fence advanced.
        try db.execute("PRAGMA busy_timeout = 5000;")
        try db.migrate(Self.migrations, tooNew: UploadError.unknownSchemaVersion)
        try db.transaction {
            try db.run("DELETE FROM sources")
            try db.run("DELETE FROM backup")
            try db.run("DELETE FROM pending_presses")
        }
    }

    /// The speech the server doesn't have yet and why the last fragment failed. `nil` until a cursor is established.
    /// When a pendant is paired, reports only that pendant's own progress and errors so an old pendant never pollutes
    /// "Hey Life" or the paired pendant's status. With no pendant paired (after Forget), aggregates stored sources.
    public func status() throws -> UploadStatus? {
        if let active = activeDeviceID {
            guard let state = try state(of: active) else { return nil }
            let info = deviceState[active]
            return UploadStatus(
                unsent: info?.unsent ?? .zero,
                lastError: info?.failure?.message ?? info?.runError,
                lastErrorStatus: info?.failure == nil ? info?.runErrorStatus : info?.failure?.status,
                sentThrough: info?.saidSentThrough?.date,
                heardThrough: state.heardThrough?.date,
                storedThrough: info?.newestStored?.date)
        }
        let rows = try db.query("SELECT source_id, next_page, heard_through_ms FROM sources") {
            (
                device: $0.text(0),
                state: State(
                    nextPage: UInt64($0.int(1)),
                    heardThrough: $0.isNull(2) ? nil : CaptureInstant(millis: $0.int(2)))
            )
        }
        guard !rows.isEmpty else { return nil }
        let totalUnsent = deviceState.values.reduce(.zero) { $0 + $1.unsent }
        let errorInfo = deviceState.values.first { $0.failure != nil || $0.runError != nil }
        func isBehind(_ row: (device: String, state: State)) -> Bool {
            let info = deviceState[row.device]
            if (info?.unsent ?? .zero) > .zero { return true }
            let sent = info?.saidSentThrough
            let heard = row.state.heardThrough
            let stored = info?.newestStored
            if sent == nil && heard != nil { return true }
            if let sent, let reach = [heard, stored].compactMap({ $0 }).max(), sent < reach { return true }
            return false
        }
        let chosen =
            rows.first(where: isBehind)
            ?? rows.max {
                let lhs = deviceState[$0.device]?.newestStored ?? $0.state.heardThrough ?? CaptureInstant(millis: .min)
                let rhs = deviceState[$1.device]?.newestStored ?? $1.state.heardThrough ?? CaptureInstant(millis: .min)
                return lhs < rhs
            } ?? rows[0]
        return UploadStatus(
            unsent: totalUnsent,
            lastError: errorInfo?.failure?.message ?? errorInfo?.runError,
            lastErrorStatus: errorInfo?.failure == nil ? errorInfo?.runErrorStatus : errorInfo?.failure?.status,
            sentThrough: deviceState[chosen.device]?.saidSentThrough?.date,
            heardThrough: chosen.state.heardThrough?.date,
            storedThrough: deviceState[chosen.device]?.newestStored?.date)
    }

    /// Fragments and queued jobs the server withdrew, by source and first page (the feed's removed jobs: a quiet range
    /// touched one before its block closed): each affected source's cursor moves back to its first withdrawn page, so
    /// its pages go again with the range cut out. No request, so the network dropping after the feed's page can't lose
    /// it.
    public func withdrawn(_ rows: [(sourceId: String, firstPage: UInt64)]) throws {
        for (sourceId, group) in Dictionary(grouping: rows, by: \.sourceId) {
            guard let first = group.map(\.firstPage).min(), var state = try state(of: sourceId) else { continue }
            try rewind(device: sourceId, to: first, &state)
        }
    }

    /// The cursor moves back to `page`; the server's pages past it are read again before the next fragment, even when
    /// the cursor is already below it (a withdrawn fragment's pages are free again).
    private func rewind(device: String, to page: UInt64, _ state: inout State) throws {
        deviceState[device]?.held = nil
        guard page < state.nextPage else { return }
        state.nextPage = page
        try save(state, for: device)
    }

    // MARK: Fragments

    /// Sends kept speech from the cursor on as fragments (`SpeechFragment.next`), through the analyzed audio, around the
    /// server's pages, an hour of capture read at a time. A stretch with nothing to send moves the cursor past it. No
    /// render starts past `budget`, nor while a failure waits its backoff; offline stops the run until the next
    /// trigger. Returns where the first kept second not sent starts (`nil`: none waits), and measures the speech
    /// waiting from there in the window it stopped in.
    private func sendSpeech(
        device: String, scanner targetScanner: TimelineScanner,
        _ timeline: TimelineSnapshot, heardThrough: CaptureInstant?, state: inout State,
        cutInstants: [CaptureInstant]
    )
        async throws -> CaptureInstant?
    {
        guard let end = try await analyzedEnd(timeline) else {
            deviceState[device, default: .init()].unsent = .zero
            return nil
        }
        var meter = BackgroundBudgetMeter(.speech)
        defer { event("background.budget", meter.fields) }
        let deadline = ContinuousClock.now + configuration.budget
        var span = Self.windowMillis
        var refused: UInt64?
        while let run = try await targetScanner.firstRun(from: state.nextPage), run.start < end {
            let from = run.start
            let timeline = timeline.recording(at: run.page)
            try Task.checkCancellation()
            let cursor = state.nextPage
            let held = try await heldPages(for: device, from: cursor)
            let until = min(from.advanced(by: span), end)
            let all = try await timeline.spans(overlapping: from..<until).flatMap(\.runs)
            // Whole pages only: one still playing at the window's end waits for a wider window.
            let open = Set(all.filter { $0.end > until }.map(\.page))
            let complete = all.filter { !open.contains($0.page) }
            let whole = complete.map(\.end).max() ?? from
            // Kept audio a little past the last whole page, so speech going on across its end is seen as such; every
            // held page read, open ones too, is taken out of it.
            let reach = min(whole.advanced(by: 10_000), end)
            let analysis = try await timeline.uploadAnalysis(in: from..<reach, wholeThrough: whole)
            let free = SpeechFragment.unheld(kept: analysis.kept, runs: all) { $0 < cursor || held.contains(Int($0)) }
            let runs = free.runs.filter { !open.contains($0.page) }
            // Where this pass stops: the speech of this window waits.
            func waiting() -> CaptureInstant? {
                deviceState[device, default: .init()].unsent = .milliseconds(free.kept.reduce(0) { $0 + $1.millis })
                return free.kept.first?.lowerBound
            }
            if let fragment = SpeechFragment.next(
                kept: free.kept, runs: runs, speech: analysis.speech, heardThrough: heardThrough,
                cutInstants: cutInstants)
            {
                if !fragment.segments.isEmpty {
                    guard canSendSpeech(), ContinuousClock.now < deadline,
                        (deviceState[device]?.failure?.retryAt ?? .now) <= .now,
                        meter.admit()
                    else { return waiting() }
                    switch try await send(device: device, fragment, cursor: cursor, timeline: timeline) {
                    case .sent: break
                    case .failed: return waiting()
                    case .skipped: break
                    case .held:
                        // Read the server's pages again and render without them; refused twice, it waits.
                        guard refused != cursor else {
                            fail(
                                device: device, fragment, cursor: cursor, status: 409,
                                "the server holds pages it doesn’t list")
                            return waiting()
                        }
                        refused = cursor
                        continue
                    }
                }
                state.nextPage = fragment.last + 1
                try save(state, for: device)
                span = Self.windowMillis
            } else if free.kept.isEmpty,
                // The newest quiet second waits: speech on the next page would keep it (`SpeechPolicy.paddingMillis`),
                // and "Hey" was lost there (29 Dec 2026).
                let last = complete.filter({ $0.end <= end.advanced(by: -SpeechPolicy().paddingMillis) })
                    .map(\.page).max(),
                last + 1 > state.nextPage
            {
                state.nextPage = last + 1
                try save(state, for: device)
                span = Self.windowMillis
            } else if until == end {
                return waiting()
            } else {
                span += Self.windowMillis
            }
        }
        deviceState[device, default: .init()].unsent = .zero
        return nil
    }

    /// How much capture `sendSpeech` reads at once: a backlog of weeks goes in linear time and little memory.
    static let windowMillis: Int64 = 3_600_000

    private enum Outcome {
        case sent, held, failed, skipped
    }

    /// Renders and puts one fragment.
    private func send(
        device: String, _ fragment: SpeechFragment, cursor: UInt64, timeline: TimelineSnapshot
    ) async throws -> Outcome {
        let started = ContinuousClock.now
        let firstPage = fragment.pages.first?.lowerBound ?? fragment.last
        let url = prepared.appending(path: "\(firstPage).ogg")
        defer { try? FileManager.default.removeItem(at: url) }
        do {
            // Ends with this block, before the background rest below: a rest is not a slow link.
            defer { sending += started.duration(to: .now) }
            guard let map = TimeMap(segments: fragment.segments) else { throw UploadError.emptyFragment(firstPage) }
            let range = map.segments[0].lowerBound..<map.segments[map.segments.count - 1].upperBound
            let audio = SourceAudio(
                store: source, deviceID: device, spans: try await timeline.spans(overlapping: range))
            let file: PreparedFile
            if rendersAudio {
                file = try await PreparedAudio.render(map, from: audio, to: url)
            } else {
                let body: Data = Data(
                    map.segments.map { "\($0.lowerBound.millis)-\($0.upperBound.millis)" }.joined(separator: ",").utf8)
                try body.write(to: url)
                let sha: String = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
                file = PreparedFile(url: url, sha256: sha, durationMillis: map.preparedMillis, byteCount: body.count)
            }
            try await client.putSpeech(
                source: device, firstPage: firstPage, audio: url,
                metadata: .init(
                    pages: fragment.pages.map { [$0.lowerBound, $0.upperBound] }, map: .init(segments: map.segments),
                    audioSha256: file.sha256, durationSeconds: Double(file.durationMillis) / 1000))
            deviceState[device]?.failure = nil
            // The latency `bun run events upload` reads: from the fragment's last kept second to the server.
            event(
                "upload.sent",
                [
                    "firstPage": "\(firstPage)", "pages": "\(fragment.pages.reduce(0) { $0 + $1.count })",
                    "audioMs": "\(file.durationMillis)", "ms": "\(started.duration(to: .now).millis)",
                    "sinceLastKeptMs": "\(CaptureInstant(Date.now).millis - range.upperBound.millis)",
                ])
        } catch ServerClient.ClientError.server(409, "held"?, _) {
            deviceState[device]?.held = nil
            return .held
        } catch let error as URLError where error.isTransient {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            // A refusal of this fragment itself (`ServerClient.refuses`), or content that can never render, is skipped
            // after three tries so the speech after it goes; an outage (5xx), the token, the network or the phone's own
            // disk or store (full, busy) blocks until it heals: skipping those would lose the speech for good.
            let status: Int?
            let skippable: Bool
            var message = "\(error)"
            switch error {
            case ServerClient.ClientError.server(let code, _, let text):
                (status, message) = (code, text)
                skippable = ServerClient.refuses(code)
            case UploadError.emptyFragment, SourceStoreError.checksumMismatch, is DecodeGap.Reason:
                (status, skippable) = (nil, true)
            default:
                (status, skippable) = (nil, false)
            }
            fail(device: device, fragment, cursor: cursor, status: status, message)
            guard skippable, let failure = deviceState[device]?.failure, failure.attempts >= Self.attemptsBeforeSkip
            else {
                return .failed
            }
            deviceState[device]?.failure = nil
            event(
                "upload.skipped",
                ["firstPage": "\(firstPage)", "last": "\(fragment.last)", "pages": "\(fragment.pages)", "why": message])
            return .skipped
        }
        if inBackground(), ContinuousClock.now >= hurriedUntil { try await rest(started.duration(to: .now)) }
        return .sent
    }

    /// A pass this long logs its parts (`upload.pass`).
    static let slowPass: Duration = .seconds(3)

    /// Tries of one fragment the server refuses for itself before it is skipped.
    static let attemptsBeforeSkip = 3

    /// A failed fragment waits the same interval each time, so a recovered connection can drain its backlog promptly.
    private func fail(device: String, _ fragment: SpeechFragment, cursor: UInt64, status: Int?, _ message: String) {
        let previous = deviceState[device]?.failure
        let attempts = previous?.cursor == cursor ? (previous?.attempts ?? 0) + 1 : 1
        deviceState[device, default: .init()].failure = Failure(
            message: message, attempts: attempts, retryAt: .now + .milliseconds(configuration.retryMillis),
            cursor: cursor, status: status)
        event(
            "upload.failed",
            [
                "firstPage": "\(fragment.pages.first?.lowerBound ?? fragment.last)", "last": "\(fragment.last)",
                "status": status.map(String.init) ?? "", "message": message,
            ])
    }

    /// The pages the server holds, read once until the cursor moves back or a fragment is refused.
    private func heldPages(for device: String, from: UInt64) async throws -> IndexSet {
        if let held = deviceState[device]?.held { return held }
        return try await take(client.blocks(source: device, from: from), for: device)
    }

    /// Keeps the server's pages as `held`, and those the phone let go of: neither is sent.
    @discardableResult
    private func take(_ server: ServerClient.SourceBlocks, for device: String) async throws -> IndexSet {
        var pages = try await source.releasedPages(deviceID: device)
        for range in server.blocks.flatMap(\.ranges) {
            pages.insert(integersIn: Int(range.lowerBound)...Int(range.upperBound))
        }
        deviceState[device, default: .init()].held = pages
        return pages
    }

    /// Where the stored audio the analyzers reached ends.
    private func analyzedEnd(_ timeline: TimelineSnapshot) async throws -> CaptureInstant? {
        guard let end = try await timeline.audioEnd(atOrBefore: CaptureInstant(millis: .max)) else { return nil }
        return min(end, timeline.unanalyzedFrom ?? end)
    }

    // MARK: Timeline

    /// Page by (start, first page). Overlapping recordings can share a start or end in reverse order.
    /// Keep facts owed until the last batch succeeds. Retried facts upsert by first page.
    private func sendTimeline(
        device: String, scanner targetScanner: TimelineScanner,
        _ timeline: TimelineSnapshot, heard: CaptureInstant?, sentThrough: CaptureInstant?, state: inout State
    ) async throws {
        guard let heard else { return }
        var from = timeline.factsFrom
        var previous: CaptureSpan?
        var moved = heard != state.heardThrough || sentThrough != deviceState[device]?.saidSentThrough
        let pauses = TimelineScanner.pauses(try await source.recordingChanges(deviceID: device))
        while moved || from != nil {
            var spans: [CaptureSpan] = []
            if let from {
                spans = try await timeline.spans(
                    overlapping: from..<CaptureInstant(millis: .max), limit: configuration.spansPerRequest,
                    after: previous)
            }
            var facts: [TimelineFacts.Span] = []
            var remaining = spans[...]
            var after = previous?.interval.upperBound
            if after == nil, let first = spans.first {
                after = try await timeline.audioEnd(atOrBefore: first.interval.lowerBound)
            }
            while let first = remaining.first {
                let recording = timeline.recording(at: first.pages.lowerBound)
                let group = remaining.prefix { recording.band?.contains($0.pages.lowerBound) ?? true }
                let windows = try await recording.windows(overlapping: group.map(\.interval))
                facts += FactsBuilder.spans(Array(group), windows: windows, pauses: pauses, after: after)
                after = group.last?.interval.upperBound
                remaining = remaining.dropFirst(group.count)
            }
            try await client.putTimeline(
                source: device, TimelineFacts(heardThrough: heard.date, sentThrough: sentThrough?.date, spans: facts))
            state.heardThrough = heard
            try save(state, for: device)
            deviceState[device, default: .init()].saidSentThrough = sentThrough
            moved = false
            if let start = from {
                if spans.count == configuration.spansPerRequest, let last = spans.last {
                    previous = last
                } else {
                    try await targetScanner.factsSent(from: start, through: nil)
                    from = nil
                }
            }
        }
    }

    /// Where the uploader starts on first use, reinstall or restore. The
    /// cursor and the timeline start at the page holding the server's `sentThrough`, the last install's word: before
    /// it everything was sent or decided, so its derived files (kept out of backups, lost with the old phone) are never
    /// read. Without one, from the first page, the server's pages sent around.
    private func restore(device: String, scanner targetScanner: TimelineScanner) async throws -> State? {
        let server = try await client.blocks(source: device, from: 0)
        // A new source never went through the historical handover. Its held pages and cursor still apply.
        try await take(server, for: device)
        let timeline = try await targetScanner.scan()
        let sent = server.sentThrough.map(CaptureInstant.init) ?? CaptureInstant(millis: .min)
        let spans = try await timeline.spans(overlapping: sent..<CaptureInstant(millis: .max))
        let first = spans.compactMap { $0.runs.first { $0.end > sent } }.min { $0.page < $1.page }
        // Nothing stored here reaches it yet: wait, rather than start below it.
        if first == nil, server.sentThrough != nil { return nil }
        // A page stored late below it was the last install's to send: the marker would rewind the cursor to it.
        if let stored = timeline.storedFrom { try await targetScanner.storedSeen(from: stored) }
        // The facts of a span begun before it are the last install's: sent again, they would read its lost files.
        try await targetScanner.startFacts(from: spans.first { $0.interval.lowerBound >= sent }?.interval.lowerBound)
        let state = State(nextPage: first?.page ?? 0)
        try save(state, for: device)
        return state
    }

    // MARK: State

    /// Where one source stands. Below `nextPage` every page is with the server or has nothing to send.
    struct State: Equatable {
        var nextPage: UInt64
        var heardThrough: CaptureInstant?
    }

    func state(of device: String? = nil) throws -> State? {
        try db.query(
            "SELECT next_page, heard_through_ms FROM sources WHERE source_id = ?1", [.text(device ?? deviceID)]
        ) {
            State(nextPage: UInt64($0.int(0)), heardThrough: $0.isNull(1) ? nil : CaptureInstant(millis: $0.int(1)))
        }.first
    }

    private func save(_ state: State, for device: String) throws {
        try db.run(
            "INSERT OR REPLACE INTO sources (source_id, next_page, heard_through_ms) VALUES (?1, ?2, ?3)",
            [.text(device), .int(Int64(state.nextPage)), state.heardThrough.map { .int($0.millis) } ?? .null])
    }

    /// Forward-only. Append a new entry for every schema change; never edit a shipped one. Versions 2 to 4 were steps
    /// a fresh install never needs: their slots stay as no-ops so a file past them runs nothing again.
    static let migrations = [
        // `backup`: what the raw backup sent, by kind (`pack`, `snapshot`) and name (`Uploader+Backup.swift`).
        """
        CREATE TABLE sources (
            source_id TEXT PRIMARY KEY,
            next_page INTEGER NOT NULL,
            heard_through_ms INTEGER
        ) WITHOUT ROWID;
        CREATE TABLE backup (
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            bytes INTEGER NOT NULL,
            sha256 TEXT,
            outcome TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            PRIMARY KEY (kind, name)
        ) WITHOUT ROWID;
        """,
        "", "", "",
        // Live short presses waiting for accelerated upload and server notification.
        """
        CREATE TABLE pending_presses (
            source_id TEXT NOT NULL,
            id TEXT NOT NULL,
            pressed_at_ms INTEGER NOT NULL,
            posted INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (source_id, id)
        ) WITHOUT ROWID;
        """,
    ]
}

/// Where uploads stand (`Uploader.status`).
public struct UploadStatus: Sendable, Equatable {
    /// Since when uploads have failed, read now, the last read's answer being `was`: kept while they fail, nil once one
    /// goes through. A "Hey Life" ask waits `HeyLifeEnd.holds` of it before saying so.
    public func failingSince(was: Date?, now: Date) -> Date? { lastError == nil ? nil : was ?? now }

    /// Kept speech stored here the server doesn't have yet.
    public var unsent: Duration
    /// Why speech isn't going, other than the network: the last fragment's failure, or what stopped the last run. The
    /// next run tries again.
    public var lastError: String?
    /// The server's HTTP status for `lastError`; `nil` when the phone itself failed (its disk, its store) or none.
    public var lastErrorStatus: Int?
    /// Where the Mac's copy reaches, as last told to the server (`saidSentThrough`): everything before it was sent or
    /// decided. `nil` until a pass said so.
    public var sentThrough: Date?
    /// How far the phone has heard: its stored audio, analyzed (`FactsBuilder.heardThrough`). Stops where the phone's
    /// analysis stops, so audio stored past it is not counted here.
    public var heardThrough: Date?
    /// Where the newest stored audio ends, analyzed or not: past `heardThrough` when the analysis is behind.
    public var storedThrough: Date?

    public init(
        unsent: Duration = .zero, lastError: String? = nil, lastErrorStatus: Int? = nil, sentThrough: Date? = nil,
        heardThrough: Date? = nil, storedThrough: Date? = nil
    ) {
        self.unsent = unsent
        self.lastError = lastError
        self.lastErrorStatus = lastErrorStatus
        self.sentThrough = sentThrough
        self.heardThrough = heardThrough
        self.storedThrough = storedThrough
    }
}

public enum UploadError: Error, Equatable {
    /// `upload.sqlite` was written by a newer app. Fail closed.
    case unknownSchemaVersion(Int)
    /// A fragment with no audio to render: never cut that way.
    case emptyFragment(UInt64)
}
