import Foundation
import Observation
import ServerAPI

/// One microphone run. Closing it returns the complete PCM or Ogg Opus recording.
public struct DictationRun: Sendable {
    public let level: @MainActor () -> Float
    public let finish: @MainActor () async throws -> Data
    public let previewAudio: (@MainActor () throws -> Data?)?
    public let recoveryID: UUID?

    public init(
        level: @escaping @MainActor () -> Float,
        previewAudio: (@MainActor () throws -> Data?)? = nil,
        recoveryID: UUID? = nil,
        finish: @escaping @MainActor () async throws -> Data
    ) {
        (self.level, self.finish, self.previewAudio, self.recoveryID) = (
            level, finish, previewAudio, recoveryID
        )
    }
}

/// One recording per run. Composer previews stay separate from the complete transcript at pause.
/// Recovery audio stays on disk until `confirmLanded(_:)` confirms insertion into the destination draft or the user
/// explicitly cancels/discards.
@MainActor @Observable
public final class Dictation {
    public enum Phase: Equatable { case rest, starting, listening, writing }

    /// Words that came back, once each: the field puts them at its caret, then sends when the run was paused by a
    /// Send (the field's Send, or a hold slid up from its microphone).
    public struct Landed: Equatable {
        public let id = UUID()
        public let words: String
        public let recoveryID: UUID?
        internal let sends: Bool

        internal init(words: String, sends: Bool, recoveryID: UUID?) {
            (self.words, self.recoveryID, self.sends) = (words, recoveryID, sends)
        }

        /// Empty composer dictation must never submit an existing draft.
        public func shouldSend(to target: ServerClient.DictationTarget) -> Bool {
            sends && (target == .field || !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    /// Opens one microphone run and reports interruptions through its callback.
    public typealias Begin = @MainActor (_ ended: @escaping @MainActor () -> Void) async throws -> DictationRun

    /// The stream draws one bar per sample.
    public static let sampleEvery: Duration = .milliseconds(60)
    /// How long the spinner may last: the Mac's answer, or the recording's close, past this is a failure (`notReached`
    /// for the answer, its recording kept for Try again). Under the request's 300 s, over a normal hearing.
    var waitForAnswerTimeout: @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(120)) }
    static let samplesKept: Int = 120
    /// A run he stops sooner than this holds no word: it closes at once, with nothing to transcribe.
    static let shortest: TimeInterval = 0.5

    /// Current microphone or transcription state.
    public internal(set) var phase: Phase = .rest
    /// Recoverable error for this field, cleared on explicit cancel/discard.
    public private(set) var problem: Problem?
    /// Last completed result, identified separately even when words repeat.
    public private(set) var landed: Landed?
    /// Display only. The draft, selection, typing indicators and Send never read provisional words.
    public internal(set) var preview = ""
    /// Whether the active dictation mode and target provide live streaming preview text.
    public var hasLivePreview: Bool = false
    var previewEvery: Duration = .milliseconds(450)
    var previewing: Task<Void, Never>?
    var hearingPreview: Bool = false
    var target = ServerClient.DictationTarget.field
    /// The run's loudness, 0 to 1, one per `sampleEvery`, newest last; `sampledAt` is the newest's time.
    public internal(set) var levels: [Double] = []
    /// Time of the last microphone sample.
    public internal(set) var sampledAt = Date.now
    /// Time of the most recent start request.
    public private(set) var runStarted = Date.now
    /// Whether recording permission was denied.
    public private(set) var isRefused: Bool
    /// Whether this run sends once its words land (stopped by Send, or a slide up from the microphone).
    public internal(set) var isSending = false
    /// Active or pending on-disk recovery ID, retained until confirmed insertion or explicit discard.
    public private(set) var activeRecoveryID: UUID?

    /// Opens the microphone, asking for it the first time; the field sets it once its environment is known.
    public var begin: Begin
    /// Transcribes a completed run's audio into final text; the field sets it with `begin`.
    public var words: @Sendable (Data) async throws -> String
    /// Transcribes streaming preview windows/chunks; defaults to `words`.
    public var previewWords: (@Sendable (Data) async throws -> String)?
    /// True when `words` runs on-device Apple Speech first (its host fallback reports as `AppleThenHost.HostFailure`).
    public var isLocal: Bool = false
    /// Optional crash-safe on-disk recovery store; called only on confirmed insertion or explicit discard.
    public var recoveryStore: DictationRecoveryStore?
    /// Destination key, mode, and pairing scope so explicit discard/completion clears only matching ghosts.
    public var recoveryTarget: String?
    public var recoveryMode: PhoneDictationMode?
    public var recoveryPairingScope: String?
    /// Converts raw 16 kHz mono PCM from a recovered journal into the current destination's audio bytes.
    public var prepareRecoveredAudio: (@Sendable (Data) throws -> Data)?
    private let refused: @MainActor () -> Bool
    /// The current run; a task of any other changes nothing.
    var run: Int = 0
    private var starting: Task<Void, Never>?
    /// The current run's open microphone, held here alone until its pause or cancel takes it to close it.
    var opened: DictationRun?
    var sampling: Task<Void, Never>?
    private var writing: Task<Void, Never>?

    /// `words` uses the selected transcriber; `refused` reads whether the microphone was refused.
    public init(
        begin: @escaping Begin, words: @escaping @Sendable (Data) async throws -> String,
        refused: @escaping @MainActor () -> Bool
    ) {
        (self.begin, self.words, self.refused) = (begin, words, refused)
        isRefused = refused()
    }

    /// A tap: starts a run at rest, pauses the one under way; nothing while its words are written.
    public func tap() {
        switch phase {
        case .rest: start()
        case .starting, .listening: pause()
        case .writing: break
        }
    }

    /// Begin recording if the field is idle and recording is permitted.
    public func start() {
        guard phase == .rest else { return }
        run += 1
        let current = run
        (problem, levels, runStarted, sampledAt, isRefused, isSending) = (nil, [], .now, .now, refused(), false)
        preview = ""
        guard !isRefused else {
            problem = .refused
            return
        }
        hearingPreview = false
        phase = .starting
        // The recording holds this: weak, so a field that went away isn't kept by its microphone.
        let ended: @MainActor () -> Void = { [weak self] in
            if self?.run == current { self?.pause() }
        }
        let begin = begin
        starting = Task {
            do {
                let run = try await begin(ended)
                guard self.run == current else {
                    do { _ = try await run.finish() } catch { /* ignore canceled run close */  }
                    // Opened only after it was dropped: nothing in it to try again.
                    if let id = run.recoveryID { recoveryStore?.delete(id: id) }
                    return
                }
                opened = run
                activeRecoveryID = run.recoveryID
                if phase == .starting {
                    phase = .listening
                    sample()
                    startPreviewIfEnabled(run, current: current)
                }
            } catch {
                guard run == current else { return }
                isRefused = refused()
                (problem, phase, isSending) = ((error as? StartFailure).map(Problem.init) ?? .notStarted, .rest, false)
            }
        }
    }

    /// He stops the run: its words are asked, or it is dropped when it was too short to hold any.
    public func stop(at now: Date = .now) {
        guard phase == .starting || phase == .listening, now.timeIntervalSince(runStarted) < Self.shortest else {
            pause()
            return
        }
        // Only this run's recording: before the microphone opened, the id is still an earlier one's.
        if opened != nil, let id = activeRecoveryID {
            recoveryStore?.delete(id: id)
            activeRecoveryID = nil
        }
        stopTasks()
    }

    /// Ends the run (also before the microphone opened: it closes as soon as it does): its words are asked once.
    public func pause() {
        guard phase == .starting || phase == .listening else { return }
        let current = run
        phase = .writing
        // Stop capture immediately; let an already submitted non-local preview finish before sending the final.
        if isLocal || !hearingPreview { previewing?.cancel(); previewing = nil }
        sampling?.cancel()
        let starting = starting
        writing = Task {
            await starting?.value
            guard let audio = await closed(current) else { return }
            if run == current { await write(audio, current) }
        }
    }

    /// Closes the microphone and returns the complete recording, or nil when
    /// the run is no longer current or its recording has a hole (never sent). Nothing keeps the run once this returns.
    private func closed(_ current: Int) async -> Data? {
        guard run == current, let run = opened else { return nil }
        opened = nil
        do {
            let audio = try await bounded { try await run.finish() }
            return self.run == current ? audio : nil
        } catch {
            if self.run == current {
                // If the progressive PCM journal captured audio before close failed, keep it for Try again.
                if let pcm: Data = loadActiveRecoveryPCM() {
                    fail(.notWrittenRetry(pcm))
                } else {
                    fail(.notWritten)
                }
            }
            return nil
        }
    }

    /// Send while a run is under way (the field's Send, or a slide up from the microphone): stop, and its words land
    /// with `sends`.
    public func send() {
        guard phase == .starting || phase == .listening else { return }
        isSending = true
        pause()
    }

    /// Explicit user cancel or discard: closes any active microphone, clears the problem, and deletes all pending
    /// recovery files for this target from disk.
    public func cancel() {
        if let id = activeRecoveryID {
            recoveryStore?.delete(id: id)
            activeRecoveryID = nil
        }
        if let recoveryTarget {
            recoveryStore?.deleteAll(
                forTarget: recoveryTarget, matchingMode: recoveryMode, pairingScope: recoveryPairingScope)
        }
        problem = nil
        stopTasks()
    }

    /// Suspends active recording/tasks on navigation or routing change WITHOUT deleting unlanded recovery audio on disk.
    public func suspend(clearProblem: Bool = false) {
        if clearProblem {
            problem = nil
            activeRecoveryID = nil
        }
        stopTasks()
    }

    private func stopTasks() {
        previewing?.cancel()
        previewing = nil
        hearingPreview = false
        preview = ""
        guard phase != .rest else { return }
        run += 1
        sampling?.cancel()
        writing?.cancel()
        starting?.cancel()
        if let opened {
            Task { do { _ = try await opened.finish() } catch { /* ignore suspended close */  } }
        }
        (starting, opened, phase, isSending) = (nil, nil, .rest, false)
    }

    /// Called by the field ONLY after `landed.words` has actually been inserted into the destination draft.
    public func confirmLanded(_ recoveryID: UUID?) {
        guard let recoveryID else { return }
        recoveryStore?.delete(id: recoveryID)
        if activeRecoveryID == recoveryID {
            activeRecoveryID = nil
        }
    }

    /// Surfaces an unlanded on-disk recovery recording (e.g. after app relaunch) with Try again and Discard, without
    /// ever auto-uploading it.
    public func restorePendingRecovery(id: UUID, pcm: Data) {
        guard phase == .rest, problem == nil, !pcm.isEmpty else { return }
        activeRecoveryID = id
        problem = .notWrittenRetry(pcm)
    }

    /// The problem line's link.
    public func fix(openSettings: () -> Void) {
        switch problem {
        case .notReached(let audio), .hostFailed(_, let audio), .localUnavailable(let audio),
            .notWrittenRetry(let audio):
            guard phase == .rest else { return }
            run += 1
            let current = run
            (problem, phase) = (nil, .writing)
            writing = Task {
                let payload: Data = preparedRecoveryAudio() ?? audio
                await write(payload, current, isRetry: true)
            }
        case .notWritten: start()
        case .refused: openSettings()
        case .busy, .notStarted, .unsupportedDevice, .unsupportedLanguage, nil: break
        }
    }

    private func write(_ audio: Data, _ current: Int, isRetry: Bool = false) async {
        guard run == current, !Task.isCancelled else { return }
        let words = words
        let localRun: Bool = isLocal
        let pending = previewing
        do {
            let text = try await bounded {
                if let pending {
                    await withTaskCancellationHandler {
                        await pending.value
                    } onCancel: {
                        pending.cancel()
                    }
                }
                try Task.checkCancellation()
                return try await words(audio)
            }
            guard run == current, !Task.isCancelled else { return }
            land(text, audio: audio, isLocal: localRun, isRetry: isRetry)
        } catch {
            guard run == current, !Task.isCancelled else { return }
            fail(Problem.forFailure(error, audio: audio, isLocal: localRun))
        }
    }

    func land(_ words: String, audio: Data, isLocal: Bool = false, isRetry: Bool = false) {
        let isComposer: Bool = target == .composer || target == .composerRemote
        guard !isComposer || !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            let minBytes: Int = isLocal ? 16_000 : 2_000
            if !isRetry, audio.count < minBytes, preview.isEmpty {
                // Accidental quick stop with nothing heard: quietly return to rest instead of alarming.
                if let recoveryID = activeRecoveryID {
                    recoveryStore?.delete(id: recoveryID)
                    activeRecoveryID = nil
                }
                preview = ""
                (phase, isSending) = (.rest, false)
                return
            }
            fail(audio.isEmpty ? .notWritten : .notWrittenRetry(audio))
            return
        }
        preview = ""
        let recoveryID: UUID? = activeRecoveryID
        (phase, landed, isSending) = (
            .rest, Landed(words: words, sends: isSending, recoveryID: recoveryID), false
        )
    }

    func fail(_ problem: Problem) {
        preview = ""
        (self.problem, phase, isSending) = (problem, .rest, false)
    }
}
