import Foundation
import ServerAPI

/// Append-only stabilizer for accumulated dictation previews (LocalAgreement-2):
/// words are only committed once two consecutive hypotheses agree on them, and once
/// committed they never mutate or retract so displayed preview text never jumps.
public struct StablePreview: Equatable, Sendable {
    private static let trailingPausePunctuation = CharacterSet(charactersIn: ".,;:")

    public private(set) var committed: [String] = []
    private var previous: [String] = []
    /// Index in `previous` right after the last committed word; tracks hypothesis merges/splits without drifting.
    private var consumed: Int = 0

    public init() {}

    public var text: String { committed.joined(separator: " ") }

    /// Unconfirmed words from the latest hypothesis after the last committed word.
    public var tentative: String {
        previous.dropFirst(min(consumed, previous.count)).joined(separator: " ")
    }

    /// Feeds the next accumulated hypothesis and returns the committed preview text.
    @discardableResult
    public mutating func ingest(_ hypothesis: String) -> String {
        let current: [String] = hypothesis.split(whereSeparator: \.isWhitespace).map(String.init)
        guard !current.isEmpty else { return text }
        guard !previous.isEmpty else {
            previous = current
            return text
        }

        let prevStart: Int = consumed
        let currStart: Int = alignedStart(in: current)
        guard currStart < current.count else {
            // Keep `previous` and `consumed` intact on retractions shorter than our anchor;
            // only advance if `current` actually ends on the last committed anchor word.
            if currStart == current.count, let anchor: String = committed.last,
                let last: String = current.last, Self.spelling(last) == Self.spelling(anchor)
            {
                previous = current
                consumed = currStart
            }
            return text
        }
        guard prevStart < previous.count else {
            previous = current
            consumed = currStart
            return text
        }

        var matched: Int = 0
        while prevStart + matched < previous.count,
            currStart + matched < current.count,
            Self.spelling(previous[prevStart + matched]) == Self.spelling(current[currStart + matched])
        {
            matched += 1
        }
        if matched > 0 {
            var batch: [String] = Array(current[currStart..<(currStart + matched)])
            // A thinking pause can make the recognizer append a tentative period to the final word;
            // strip pause punctuation at the hypothesis tail so resumed speech never reads "word. next".
            if currStart + matched == current.count, let last = batch.last {
                let cleaned: String = Self.stripTrailingPausePunctuation(last)
                if !cleaned.isEmpty { batch[batch.count - 1] = cleaned }
            }
            committed.append(contentsOf: batch)
        }
        previous = current
        consumed = currStart + matched
        return text
    }

    private func alignedStart(in tokens: [String]) -> Int {
        guard let anchor: String = committed.last, consumed > 0 else { return 0 }
        let expected: Int = consumed - 1
        let target: String = Self.spelling(anchor)
        if expected < tokens.count, Self.spelling(tokens[expected]) == target {
            return expected + 1
        }
        let low: Int = max(0, expected - 2)
        let high: Int = min(tokens.count - 1, expected + 2)
        if low <= high {
            for offset in 1...2 {
                let forward: Int = expected + offset
                if forward >= low, forward <= high, Self.spelling(tokens[forward]) == target {
                    return forward + 1
                }
                let backward: Int = expected - offset
                if backward >= low, backward <= high, Self.spelling(tokens[backward]) == target {
                    return backward + 1
                }
            }
        }
        return min(consumed, tokens.count)
    }

    private static func stripTrailingPausePunctuation(_ word: String) -> String {
        var scalars: Substring.UnicodeScalarView = word[...].unicodeScalars
        while let last = scalars.last, trailingPausePunctuation.contains(last) {
            scalars = scalars.dropLast()
        }
        return String(scalars)
    }

    private static func spelling(_ word: String) -> String {
        let stripped: String = word.trimmingCharacters(in: .punctuationCharacters).lowercased()
        return stripped.isEmpty ? word : stripped
    }
}

extension Dictation {
    func startPreviewIfEnabled(_ activeRun: DictationRun, current: Int) {
        guard hasLivePreview, let audio: @MainActor () throws -> Data? = activeRun.previewAudio else { return }
        previewWhileListening(audio, current: current)
    }

    /// One preview at a time. Sample again only after the previous answer. Superseded recordings
    /// and late replies after Stop can never paint the next run or become its final words.
    func previewWhileListening(
        _ audio: @escaping @MainActor () throws -> Data?, current: Int
    ) {
        let hear: @Sendable (Data) async throws -> String = previewWords ?? words
        let interval: Duration = previewEvery
        previewing = Task { [weak self] in
            var stabilizer = StablePreview()
            while !Task.isCancelled {
                let next: ContinuousClock.Instant = ContinuousClock.now.advanced(by: interval)
                do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
                guard self?.run == current, self?.phase == .listening else { return }
                let window: Data?
                do { window = try audio() } catch { window = nil }
                guard let window else { continue }
                self?.hearingPreview = true
                let text: String?
                do { text = try await hear(window) } catch { text = nil }
                guard self?.run == current else { return }
                self?.hearingPreview = false
                guard !Task.isCancelled, self?.phase == .listening else { return }
                let heard: String = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !heard.isEmpty, let self else { continue }
                let committed: String = stabilizer.ingest(heard)
                if !committed.isEmpty, committed != preview {
                    preview = committed
                }
                let nextTentative: String = stabilizer.tentative
                if nextTentative != tentative {
                    tentative = nextTentative
                }
            }
        }
    }

    /// One bar, 0 to 1, from a moment's loudness (root mean square) on a log scale: the microphone is unprocessed
    /// (`.measurement`, no gain control), so a quiet room sits near -60 dB and speech close to the phone near -20.
    /// A bar rises at once and falls by half a bar at most: each syllable a peak, a pause a short slope to the dots.
    // ponytail: -60 and -20 are set from the session's mode, not measured on his iPhone; move them if bars sit low.
    nonisolated static func bar(_ level: Float, after last: Double) -> Double {
        let heard: Double = min(max((20 * log10(max(Double(level), 1e-6)) + 60) / 40, 0), 1)
        return max(heard, last / 2)
    }

    /// The run's loudness every 60 ms, one bar each (`bar`).
    func sample() {
        sampling = Task {
            var last: Double = 0.0
            while !Task.isCancelled, let level: Float = opened?.level() {
                last = Self.bar(level, after: last)
                levels.append(last)
                if levels.count > Self.samplesKept { levels.removeFirst(levels.count - Self.samplesKept) }
                sampledAt = .now
                do { try await Task.sleep(for: Self.sampleEvery) } catch { return }
            }
        }
    }

    func loadActiveRecoveryPCM() -> Data? {
        guard let id: UUID = activeRecoveryID, let store: DictationRecoveryStore = recoveryStore else { return nil }
        do {
            let pcm: Data = try store.loadPCM(id: id)
            return pcm.isEmpty ? nil : pcm
        } catch {
            return nil
        }
    }

    func preparedRecoveryAudio() -> Data? {
        guard let pcm: Data = loadActiveRecoveryPCM(), let prepare = prepareRecoveredAudio else { return nil }
        do {
            let prepared: Data = try prepare(pcm)
            return prepared.isEmpty ? nil : prepared
        } catch {
            return nil
        }
    }

    /// `work`'s result, or a timeout once the deadline has passed (the work is cancelled).
    func bounded<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let waitForAnswerTimeout: @Sendable () async throws -> Void = waitForAnswerTimeout
        return try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await waitForAnswerTimeout()
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            guard let first: T = try await group.next() else { throw URLError(.timedOut) }
            return first
        }
    }
}

extension Dictation {
    /// Inert runs for the component catalog's listening and progress controls.
    public static func catalogSample(_ phase: Phase, sends: Bool = false) -> Dictation {
        let sample = Dictation(
            begin: { _ in throw StartFailure.notStarted }, words: { _ in "" }, refused: { false })
        sample.phase = phase
        sample.isSending = sends
        sample.levels = [0.15, 0.4, 0.65, 0.8, 0.5, 0.3, 0.6, 0.2]
        return sample
    }
}
