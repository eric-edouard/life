import Foundation
import ServerAPI

extension Dictation {
    /// Hands `listenAhead` the recording so far every `aheadEvery`, one at a time, until he stops.
    func listenAheadWhileListening(_ activeRun: DictationRun, current: Int) {
        guard let listenAhead, let audio = activeRun.audioSoFar else { return }
        let interval: Duration = aheadEvery
        listeningAhead = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: interval) } catch { return }
                guard self?.run == current, self?.phase == .listening else { return }
                do { if let heard = try audio() { await listenAhead(heard) } } catch { /* the next one may read */  }
            }
        }
    }

    /// One bar, 0 to 1, from a moment's loudness (root mean square) on a log scale: the microphone is unprocessed
    /// (`.measurement`, no gain control), so a quiet room sits near -60 dB and speech close to the phone near -20.
    /// A bar rises at once and falls by half a bar at most: each syllable a peak, a pause a short slope to the dots.
    // ponytail: -60 and -20 are set from the session's mode, not measured on his iPhone; move them if bars sit low.
    nonisolated public static func bar(_ level: Float, after last: Double) -> Double {
        let heard: Double = min(max((20 * log10(max(Double(level), 1e-6)) + 60) / 40, 0), 1)
        return max(heard, last / 2)
    }

    /// Bounds waveform bar count for `Canvas` so a non-finite or huge layout width can never trap or stall the main thread.
    nonisolated public static func streamBarCount(forWidth width: Double, pitch: Double = 5, maxBars: Int = 512) -> Int
    {
        guard width.isFinite, pitch.isFinite, width > 0, pitch > 0, maxBars > 0 else { return 0 }
        let raw = width / pitch
        guard raw.isFinite, raw < Double(maxBars) else { return maxBars }
        return min(Int(raw) + 1, maxBars)
    }

    /// Clamps sub-sample waveform drift to `0...pitch` so clock skew never shifts bars backwards.
    nonisolated public static func streamDrift(elapsed: TimeInterval, pitch: Double = 5) -> Double {
        let step = Double(Self.sampleEvery.components.seconds) + Double(Self.sampleEvery.components.attoseconds) / 1e18
        guard elapsed.isFinite, step > 0, pitch > 0 else { return 0 }
        return min(max(elapsed / step, 0), 1) * pitch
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
            begin: { _ in throw StartFailure.notStarted }, words: { _ in .init(text: "") }, refused: { false })
        sample.phase = phase
        sample.isSending = sends
        sample.levels = [0.15, 0.4, 0.65, 0.8, 0.5, 0.3, 0.6, 0.2]
        return sample
    }
}
