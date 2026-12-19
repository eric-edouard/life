import Foundation
import ServerAPI

extension Dictation {
    var resolvedPreviewStrategy: PreviewStrategy {
        if let previewStrategy { return previewStrategy }
        guard !isLocal else { return .none }
        switch target {
        case .composer: return .accumulated
        case .composerRemote: return .incremental
        case .field: return .none
        }
    }

    func startPreviewIfEnabled(_ activeRun: DictationRun, current: Int) {
        guard target == .composer || target == .composerRemote else { return }
        switch resolvedPreviewStrategy {
        case .none:
            return
        case .accumulated:
            guard let audio: @MainActor () throws -> Data? = activeRun.previewAudio else { return }
            previewWhileListening(audio, incremental: false, current: current)
        case .incremental:
            guard let audio: @MainActor () throws -> Data? = activeRun.incrementalPreviewAudio ?? activeRun.previewAudio
            else { return }
            previewWhileListening(audio, incremental: true, current: current)
        }
    }

    /// One preview at a time. Sample again only after the previous answer. Superseded recordings
    /// and late replies after Stop can never paint the next run or become its final words.
    func previewWhileListening(
        _ audio: @escaping @MainActor () throws -> Data?, incremental: Bool, current: Int
    ) {
        let hear: @Sendable (Data) async throws -> String = previewWords ?? words
        let interval: Duration = previewEvery
        let maxChunks: Int = Self.maxIncrementalPreviews
        previewing = Task { [weak self] in
            var sentCount: Int = 0
            while !Task.isCancelled {
                if incremental, sentCount >= maxChunks { return }
                let next: ContinuousClock.Instant = ContinuousClock.now.advanced(by: interval)
                do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
                guard self?.run == current, self?.phase == .listening else { return }
                let window: Data?
                do { window = try audio() } catch { window = nil }
                guard let window else { continue }
                self?.hearingPreview = true
                sentCount += 1
                let text: String?
                do { text = try await hear(window) } catch { text = nil }
                guard self?.run == current else { return }
                self?.hearingPreview = false
                guard !Task.isCancelled, self?.phase == .listening else { return }
                let heard: String = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !heard.isEmpty, let self else { continue }
                let now: Date = sampledAt
                if incremental {
                    liveWords = LiveWord.appended(liveWords, chunk: heard, at: now)
                    preview = liveWords.map(\.text).joined(separator: " ")
                } else {
                    liveWords = LiveWord.merged(liveWords, with: heard, at: now)
                    preview = heard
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
                levels = Array((levels + [last]).suffix(Self.samplesKept))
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
