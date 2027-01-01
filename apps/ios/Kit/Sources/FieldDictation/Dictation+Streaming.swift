import Foundation
import ServerAPI

extension Dictation {
    /// While his line says Life keeps trying, it does: the same recording goes again, less and less often, and its words
    /// land without a Send. Leaving the field, a new recording, Try again or Discard ends it, or `ownTries` without
    /// words: the recording then waits for Try again.
    func keepTrying(_ problem: Problem, _ current: Int) {
        guard problem.passesByItself, let audio = problem.savedAudio else { return }
        let (words, waitForRetry, settled) = (words, waitForRetry, settled)
        retrying = Task { [weak self] in
            for attempt in 0..<Self.ownTries {
                do { try await waitForRetry(attempt) } catch { return }
                guard let self, self.isStillTrying(problem, current) else { return }
                do {
                    let written = try await self.bounded { try await words(audio) }
                    guard self.isStillTrying(problem, current) else { return }
                    self.land(written, audio: audio, isRetry: true)
                    settled?(self.problem == nil ? .recoveredByItself : .retryFailed)
                    return
                } catch {
                    guard self.isStillTrying(problem, current) else { return }
                    let next = Problem.forFailure(error, audio: audio)
                    guard next.passesByItself else {
                        self.fail(next)
                        settled?(.retryFailed)
                        return
                    }
                }
            }
            guard let self, self.isStillTrying(problem, current) else { return }
            self.fail(.notWrittenRetry(audio))
            settled?(.retryFailed)
        }
    }

    private func isStillTrying(_ problem: Problem, _ current: Int) -> Bool {
        !Task.isCancelled && run == current && phase == .rest && self.problem == problem
    }

    /// Hands `listenAhead` the recording so far every `aheadEvery`, one at a time, until he stops; every `previewEvery`
    /// once his computer hears it, whose words then show as he speaks.
    func listenAheadWhileListening(_ activeRun: DictationRun, current: Int) {
        guard let listenAhead, let audio = activeRun.audioSoFar else { return }
        var interval: Duration = aheadEvery
        listeningAhead = Task { [weak self] in
            var stable = StablePreview()
            var took: Duration = .zero
            while !Task.isCancelled {
                // A long recording takes longer to encode and hear: never busier than half the time.
                do { try await Task.sleep(for: max(interval, took)) } catch { return }
                guard self?.run == current, self?.phase == .listening else { return }
                let pcm: Data
                do {
                    guard let soFar = try audio() else { continue }
                    pcm = soFar
                } catch { continue /* the next one may read */ }
                let asked = ContinuousClock.now
                let heard = await listenAhead(pcm)
                // A computer that was asleep is asked again as soon as it may be awake.
                took = heard == nil ? .zero : .now - asked
                guard let self, self.run == current, self.phase == .listening else { return }
                guard let heard, !heard.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                if heard.isFromHost {
                    interval = self.previewEvery
                    stable.ingest(heard.text)
                    self.preview = stable.shown
                }
                self.heardSoFar =
                    heard.isFromHost ? self.preview : heard.text.trimmingCharacters(in: .whitespacesAndNewlines)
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
