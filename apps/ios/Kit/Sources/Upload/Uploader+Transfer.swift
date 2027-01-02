import AudioPipeline
import BackgroundWork
import CryptoKit
import Foundation
import PendantProtocol
import ServerAPI
import SourceStore
import Timeline

extension Uploader {
    // MARK: Fragments

    /// Sends kept speech from the cursor on as fragments (`SpeechFragment.next`), through the analyzed audio, around the
    /// server's pages, an hour of capture read at a time. A stretch with nothing to send moves the cursor past it. No
    /// render starts past `budget`, nor while a failure waits its backoff; offline stops the run until the next
    /// trigger. Returns where the first kept second not sent starts (`nil`: none waits), and measures the speech
    /// waiting from there in the window it stopped in.
    func sendSpeech(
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
    func analyzedEnd(_ timeline: TimelineSnapshot) async throws -> CaptureInstant? {
        guard let end = try await timeline.audioEnd(atOrBefore: CaptureInstant(millis: .max)) else { return nil }
        return min(end, timeline.unanalyzedFrom ?? end)
    }

    // MARK: Timeline

    /// Page by (start, first page). Overlapping recordings can share a start or end in reverse order.
    /// Keep facts owed until the last batch succeeds. Retried facts upsert by first page.
    func sendTimeline(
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
    func restore(device: String, scanner targetScanner: TimelineScanner) async throws -> State? {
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
}
