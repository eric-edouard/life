import FieldDictation
import Foundation
import LifeUI
import ServerAPI

/// One sample of his voice from this phone's microphone (`RecordVoiceSheet`): heard, played back, then kept by his
/// computer only on his "Only my voice, save it". The clip stays in memory and goes when he leaves.
@Observable final class VoiceSampleRecorder {
    enum Phase: Equatable {
        case idle, opening, listening(since: Date), closing, review(Data), saving(Data), refused
        /// His computer couldn't use it, and kept nothing.
        case unclear
        /// His computer learned from it: what it says of his voice now.
        case kept(OwnerVoiceStatus)
        /// This app is proven too old for its computer's answer, and why.
        case needsUpdate(String)

        /// The stage's name in usage reports, the ones Your voice uses; nil has none.
        var reportName: String? {
            switch self {
            case .idle, .unclear, .kept, .needsUpdate: nil
            case .opening: "starting"
            case .listening: "recording"
            case .closing: "stopping"
            case .review: "review"
            case .saving: "saving"
            case .refused: "mic_denied"
            }
        }
    }

    private(set) var phase: Phase
    /// Why the last one didn't work, until the next.
    private(set) var note: String?
    /// What the microphone heard so far, then the sample's own loudness while it plays back. Read each frame, so a
    /// sample never redraws the page.
    @ObservationIgnored private(set) var trace = SoundTrace()
    /// This run's sample in the player.
    @ObservationIgnored private(set) var playbackID = UUID().uuidString
    @ObservationIgnored private var capture: DictationCapture?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var sampling: Task<Void, Never>?

    init(phase: Phase = .idle, note: String? = nil, trace: SoundTrace = SoundTrace()) {
        (self.phase, self.note, self.trace) = (phase, note, trace)
    }

    /// The microphone is his: nothing else may play.
    var isRecording: Bool {
        switch phase {
        case .opening, .listening, .closing: true
        case .idle, .review, .saving, .refused, .unclear, .kept, .needsUpdate: false
        }
    }

    func start(_ sync: SyncStore) {
        discard()
        (trace, playbackID) = (SoundTrace(), UUID().uuidString)
        go(.opening)
        // The recording holds these: weak, so a page that went away isn't kept by its microphone.
        let atLimit: @MainActor @Sendable () -> Void = { [weak self] in self?.stop() }
        let ended: @MainActor @Sendable () -> Void = { [weak self] in self?.interrupted() }
        work = Task {
            do {
                let run = try await DictationCapture.begin(
                    sync: sync, encoding: .oggOpus,
                    capMillis: Int64(VoiceSampleLength.most * 1000), preflight: nil,
                    atLimit: atLimit, ended: ended)
                guard !Task.isCancelled else {
                    await Self.drop(run)
                    return
                }
                capture = run
                let start = Date.now
                sample(run, from: start)
                go(.listening(since: start))
            } catch DictationCapture.Failure.denied {
                if !Task.isCancelled { go(.refused) }
            } catch {
                if !Task.isCancelled { interrupted() }
            }
        }
    }

    /// Too short for his computer is a cancel, never a sample it would turn down.
    func stopOrCancel() {
        guard case .listening(let start) = phase, VoiceSampleLength.isEnough(Date.now.timeIntervalSince(start)) else {
            discard()
            return
        }
        stop()
    }

    private func stop() {
        guard let run = capture else { return }
        capture = nil
        sampling?.cancel()
        go(.closing)
        work = Task {
            let sample: Data?
            do { sample = try await run.finish() } catch { sample = nil }
            guard !Task.isCancelled else { return }
            guard let sample, !sample.isEmpty, sample.count <= 1_048_576 else {
                interrupted()
                return
            }
            go(.review(sample))
        }
    }

    /// `keep` sends it, and what his computer says decides where it goes from here.
    func save(_ sample: Data, keep: @escaping (Data) async throws -> OwnerVoiceStatus) {
        go(.saving(sample))
        work = Task {
            let status: OwnerVoiceStatus
            do { status = try await keep(sample) } catch {
                if !Task.isCancelled {
                    go(.review(sample), note: "Your computer didn’t confirm it. Your recording is still here.")
                }
                return
            }
            guard !Task.isCancelled else { return }
            switch status.state {
            case .ready: go(.kept(status))
            case .busy, .unavailable: go(.review(sample), note: status.unknownLine)
            case .needed, .retry: go(.unclear)
            case .unknown: go(.needsUpdate(status.unknownLine ?? ""))
            }
        }
    }

    /// The microphone closes, and the clip is forgotten.
    func discard() {
        work?.cancel()
        sampling?.cancel()
        (work, sampling) = (nil, nil)
        if let run = capture {
            capture = nil
            Task { await Self.drop(run) }
        }
        go(.idle)
    }

    func interrupted() {
        discard()
        go(.idle, note: "Recording stopped unexpectedly. Find a quiet spot and try again.")
    }

    func couldNotPlay() { note = "Couldn’t play it. Try recording again." }

    private func go(_ next: Phase, note: String? = nil) {
        Motion.animate { (phase, self.note) = (next, note) }
    }

    private func sample(_ run: DictationCapture, from start: Date) {
        sampling = Task { [weak self] in
            var last = 0.0
            while !Task.isCancelled {
                last = Dictation.bar(run.level(), after: last)
                self?.trace.hear(last, at: Date.now.timeIntervalSince(start))
                do { try await Task.sleep(for: Dictation.sampleEvery) } catch { return }
            }
        }
    }

    private static func drop(_ run: DictationCapture) async {
        do { _ = try await run.finish() } catch { /* he left this sample: a failed close changes nothing shown */  }
    }
}
