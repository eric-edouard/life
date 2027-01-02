import Foundation
import Observation
import ServerAPI

/// One microphone run. Closing it returns the complete recording: 16 kHz mono Int16 PCM.
public struct DictationRun: Sendable {
    public let level: @MainActor () -> Float
    public let finish: @MainActor () async throws -> Data
    public let audioSoFar: (@MainActor () throws -> Data?)?
    public let recoveryID: UUID?

    public init(
        level: @escaping @MainActor () -> Float,
        audioSoFar: (@MainActor () throws -> Data?)? = nil,
        recoveryID: UUID? = nil,
        finish: @escaping @MainActor () async throws -> Data
    ) {
        (self.level, self.finish, self.audioSoFar, self.recoveryID) = (
            level, finish, audioSoFar, recoveryID
        )
    }
}

/// One recording per run. Its words come once, at pause; what shows before is `preview` alone.
/// Recovery audio stays on disk until `confirmLanded(_:)` confirms insertion into the destination draft or the user
/// explicitly cancels/discards.
@MainActor @Observable
public final class Dictation {
    public enum Phase: Equatable { case rest, starting, listening, writing }

    /// Which field it is in: both message fields and ordinary `.field` inputs keep non-sending empty/failed
    /// recordings for Retry, while only `.field` allows an armed empty Send.
    public enum Target: Sendable { case composer, field }

    /// What a recording says, and who heard it.
    public struct Written: Equatable, Sendable {
        public let text: String
        public let isUnsure: Bool
        public let isFromHost: Bool

        public init(text: String, isUnsure: Bool = false, isFromHost: Bool = false) {
            (self.text, self.isUnsure, self.isFromHost) = (text, isUnsure, isFromHost)
        }
    }

    /// Transcribes a finished recording into final text.
    public typealias Words = @Sendable (Data) async throws -> Written

    /// Words that came back, once each: the field puts them at its caret, then sends when the run was paused by
    /// Send.
    public struct Landed: Equatable {
        public let id = UUID()
        public let words: String
        /// They may be another language's sound-alikes: they fill the field and never send by themselves.
        public let isUnsure: Bool
        public let recoveryID: UUID?
        /// Destination that armed Send; nil when the field has a single fixed destination.
        public let sendDestination: String?
        internal let sends: Bool
        /// He tapped Send; unsure words wait for him all the same.
        public let isSendAsked: Bool

        internal init(_ written: Written, sends: Bool, sendDestination: String? = nil, recoveryID: UUID?) {
            (words, isUnsure, isSendAsked) = (written.text, written.isUnsure, sends)
            let armed = sends && !written.isUnsure
            (self.recoveryID, self.sends, self.sendDestination) = (recoveryID, armed, armed ? sendDestination : nil)
        }

        /// Empty composer dictation must never submit an existing draft, and a send armed for one destination never
        /// auto-sends once the live destination has changed.
        public func shouldSend(to target: Target, currentDestination: String? = nil) -> Bool {
            guard sends else { return false }
            guard target == .field || !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return false
            }
            if let sendDestination {
                return currentDestination == sendDestination
            }
            return true
        }
    }

    public enum Settled: String, Sendable {
        case failed, recoveredByItself = "recovered_by_itself", recoveredByRetry = "recovered_by_retry"
        case retryFailed = "retry_failed"
    }

    /// Opens one microphone run and reports interruptions through its callback.
    public typealias Begin = @MainActor (_ ended: @escaping @MainActor () -> Void) async throws -> DictationRun

    /// The stream draws one bar per sample.
    nonisolated public static let sampleEvery: Duration = .milliseconds(60)
    /// How long the spinner may last: the Mac's answer, or the recording's close, past this is a failure (`notReached`
    /// for the answer, its recording kept for Try again). Under the request's 300 s, over a normal hearing.
    var waitForAnswerTimeout: @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(120)) }
    /// Between a saved recording's own tries: 5 s, then twice as long each time, a minute at most.
    var waitForRetry: @Sendable (Int) async throws -> Void = { attempt in
        try await Task.sleep(for: .seconds(min(5 << min(attempt, 4), 60)))
    }
    /// How many times a saved recording goes again by itself: about 17 minutes of them.
    static let ownTries: Int = 20
    static let samplesKept: Int = 120
    /// A run he stops sooner than this holds no word: it closes at once, with nothing to transcribe.
    static let shortest: TimeInterval = 0.5
    /// A composer's recording under this with no word in it (half a second of PCM) ends without an alarm.
    private static let quietlyDroppedBytes: Int = 16_000

    /// Current microphone or transcription state.
    public internal(set) var phase: Phase = .rest
    /// It records, writes, or tries a saved recording again by itself: leaving its field must not end it.
    public var isUnfinished: Bool { phase != .rest || problem?.passesByItself == true }
    /// Recoverable error for this field, cleared on explicit cancel/discard.
    public private(set) var problem: Problem?
    /// Last completed result, identified separately even when words repeat.
    public private(set) var landed: Landed?
    var aheadEvery: Duration = .seconds(1)
    var previewEvery: Duration = .milliseconds(450)
    var listeningAhead: Task<Void, Never>?
    public private(set) var target = Target.field
    /// The run's loudness, 0 to 1, one per `sampleEvery`, newest last; `sampledAt` is the newest's time.
    public internal(set) var levels: [Double] = []
    /// Time of the last microphone sample.
    public internal(set) var sampledAt = Date.now
    /// Time of the most recent start request.
    public private(set) var runStarted = Date.now
    /// Whether recording permission was denied.
    public private(set) var isRefused: Bool
    /// Whether this run sends once its words land (stopped by explicit Send).
    public internal(set) var isSending = false
    /// Active or pending on-disk recovery ID, retained until confirmed insertion or explicit discard.
    public private(set) var activeRecoveryID: UUID?

    /// Opens the microphone, asking for it the first time; the field sets it once its environment is known.
    public private(set) var begin: Begin
    /// Transcribes a completed run's audio into final text; the field sets it with `begin`.
    public private(set) var words: Words
    /// Told the recording so far while he speaks, to have a doubtful one nearly written when he stops; gives the last
    /// words it heard.
    public private(set) var listenAhead: (@Sendable (Data) async -> Written?)?
    /// This run's last words heard while he speaks, only to show it hears him: the final ones may differ.
    public internal(set) var heardSoFar: String?
    /// The whole of it as his computer hears it while he speaks, empty while the phone alone does. Display only: the
    /// draft and Send never read it, and it stays until the final words are in.
    public internal(set) var preview = ""
    /// Optional crash-safe on-disk recovery store; called only on confirmed insertion or explicit discard.
    public var recoveryStore: DictationRecoveryStore?
    /// Destination key, so an explicit discard clears only its own ghosts.
    public var recoveryTarget: String?
    /// The key a target had before a calendar's choice changed its card: what was recorded there is this field's too.
    public var earlierRecoveryTarget: (@MainActor (String) -> String?)?
    /// Every key this field's saved recordings may be under, its own first.
    public var recoveryTargets: [String] {
        recoveryTarget.map { [$0] + [earlierRecoveryTarget?($0)].compactMap(\.self) } ?? []
    }
    public private(set) var recordingTarget: String?
    /// Live destination reader for shared composers, checked when arming Send and again when consuming `landed`.
    public var liveDestination: (@MainActor () -> String?)?
    private let refused: @MainActor () -> Bool
    private let now: @Sendable () -> Date
    /// The current run; a task of any other changes nothing.
    var run: Int = 0
    private var starting: Task<Void, Never>?
    /// The current run's open microphone, held here alone until its pause or cancel takes it to close it.
    var opened: DictationRun?
    var sampling: Task<Void, Never>?
    private var writing: Task<Void, Never>?
    var retrying: Task<Void, Never>?
    /// Told how each recording that failed once goes on, for his error reports.
    public var settled: (@MainActor (Settled) -> Void)?
    private var sendDestination: String?
    private var lastConsumedLandedID: UUID?
    private var disarmedLandedID: UUID?
    private var problemCreatedAt: Date?
    private var problemTarget: String?
    private var priorSavedProblem: (problem: Problem, recoveryID: UUID?, createdAt: Date?, target: String?)?

    /// `words` uses the selected transcriber; `refused` reads whether the microphone was refused.
    public init(
        begin: @escaping Begin, words: @escaping Words,
        refused: @escaping @MainActor () -> Bool,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        (self.begin, self.words, self.refused, self.now) = (begin, words, refused, now)
        isRefused = refused()
    }

    /// Points the field at its microphone and transcriber, suspending any active run unless `suspending` is false.
    @preconcurrency
    public func configure(
        for target: Target, begin: @escaping Begin, words: @escaping Words,
        listenAhead: (@Sendable (Data) async -> Written?)? = nil,
        suspending: Bool = true
    ) {
        if suspending { suspend(clearProblem: true) }
        (self.target, self.begin, self.words, self.listenAhead) = (target, begin, words, listenAhead)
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
        recordingTarget = recoveryTarget
        (heardSoFar, preview) = (nil, "")
        run += 1
        retrying?.cancel()
        let current = run
        if let existing = problem, existing.hasSavedAudio {
            priorSavedProblem = (existing, activeRecoveryID, problemCreatedAt, problemTarget)
        } else {
            priorSavedProblem = nil
        }
        (
            problem, activeRecoveryID, problemCreatedAt, problemTarget, levels, runStarted, sampledAt, isRefused,
            isSending, sendDestination
        ) = (
            nil, nil, nil, nil, [], .now, .now, refused(), false, nil
        )
        guard !isRefused else {
            priorSavedProblem = nil
            problem = .refused
            return
        }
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
                    listenAheadWhileListening(run, current: current)
                }
            } catch {
                guard run == current else { return }
                isRefused = refused()
                (problem, phase, isSending, sendDestination) = (
                    (error as? StartFailure).map(Problem.init) ?? .notStarted, .rest, false, nil
                )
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
        priorSavedProblem = nil
        let current = run
        phase = .writing
        // The final goes at once: whatever is still heard ahead of it only stands in its way.
        listeningAhead?.cancel()
        listeningAhead = nil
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

    /// Send while a run is under way (the field's Send or VoiceOver Send action): stop, and its words land
    /// with `sends`, bound to the live destination at the moment Send was tapped.
    public func send(destination: String? = nil) {
        guard phase == .starting || phase == .listening else { return }
        isSending = true
        sendDestination = destination ?? liveDestination?()
        pause()
    }

    /// Cancels a pending auto-send (e.g. after navigating Matter -> main) while letting the active dictation finish
    /// and land its transcript in the field without sending. Also disarms any unconsumed `landed` result if
    /// transcription finished before `disarmSend()` ran.
    public func disarmSend() {
        isSending = false
        sendDestination = nil
        if let landed, lastConsumedLandedID != landed.id {
            disarmedLandedID = landed.id
        }
    }

    /// Whether `landed` may auto-send to `target` now: rejects empty/unsure results, results disarmed after
    /// completion, and sends whose original destination no longer matches `liveDestination`.
    public func shouldSend(_ landed: Landed, to target: Target) -> Bool {
        guard disarmedLandedID != landed.id else { return false }
        return landed.shouldSend(to: target, currentDestination: liveDestination?())
    }

    /// Claims `landed` once so shared composers mounted together (root + pushed page) never insert or send twice.
    public func claimLanded(_ landed: Landed, in destination: String? = nil) -> Bool {
        guard self.landed?.id == landed.id, lastConsumedLandedID != landed.id else { return false }
        // Words said for a draft edit are never his own message, nor the other way round. Its audio stays recoverable.
        if let destination, let recordingTarget, destination != recordingTarget, !destination.contains(":answer:"),
            [destination, recordingTarget].contains(where: { $0.hasPrefix("composer:draft:") })
        {
            disarmSend()
            self.landed = nil
            return false
        }
        // Opening an answer can coincide with completion. Without recovery, keep the only copy visible.
        if destination?.contains(":answer:") == true, recordingTarget?.contains(":answer:") != true {
            disarmSend()
            if landed.recoveryID != nil {
                self.landed = nil
                return false
            }
        }
        lastConsumedLandedID = landed.id
        return true
    }

    /// Explicit user cancel or discard: closes any active microphone, clears the problem, and deletes all pending
    /// recovery files for this target from disk.
    public func cancel() {
        priorSavedProblem = nil
        if let id = activeRecoveryID {
            recoveryStore?.delete(id: id)
            activeRecoveryID = nil
        }
        for target in recoveryTargets { recoveryStore?.deleteAll(forTarget: target) }
        (problem, problemCreatedAt, problemTarget, preview) = (nil, nil, nil, "")
        stopTasks()
    }

    /// Aborts a tap-start interrupted by the system (`takenAway()`), deleting only this newly started run's own
    /// recovery file (never earlier saved dictations) and restoring any Retry banner that was visible before the tap.
    public func abortInterruptedStart() {
        guard phase == .starting || phase == .listening else { return }
        if opened != nil, let id = activeRecoveryID {
            recoveryStore?.delete(id: id)
            activeRecoveryID = nil
        }
        stopTasks()
        if let saved = priorSavedProblem {
            (problem, activeRecoveryID, problemCreatedAt, problemTarget) = (
                saved.problem, saved.recoveryID, saved.createdAt, saved.target
            )
            priorSavedProblem = nil
        }
    }

    /// Suspends active recording/tasks on navigation or routing change WITHOUT deleting unlanded recovery audio on disk.
    public func suspend(clearProblem: Bool = false) {
        if clearProblem {
            priorSavedProblem = nil
            (problem, activeRecoveryID, problemCreatedAt, problemTarget, preview) = (nil, nil, nil, nil, "")
        }
        stopTasks()
    }

    /// Words no field took are dropped: they were said for a computer he left.
    public func dropLanded() { landed = nil }

    private func stopTasks() {
        listeningAhead?.cancel()
        listeningAhead = nil
        retrying?.cancel()
        retrying = nil
        guard phase != .rest else { return }
        run += 1
        sampling?.cancel()
        writing?.cancel()
        starting?.cancel()
        if let opened {
            Task { do { _ = try await opened.finish() } catch { /* ignore suspended close */  } }
        }
        (starting, opened, phase, isSending, sendDestination) = (nil, nil, .rest, false, nil)
    }

    /// Called by the field ONLY after `landed.words` has actually been inserted into the destination draft.
    public func confirmLanded(_ recoveryID: UUID?) {
        priorSavedProblem = nil
        guard let recoveryID else { return }
        recoveryStore?.delete(id: recoveryID)
        if activeRecoveryID == recoveryID {
            activeRecoveryID = nil
            problemCreatedAt = nil
            problemTarget = nil
        }
    }

    /// Drops an in-memory saved-audio problem once it has aged past `DictationRecoveryStore.keptFor` (7 days).
    public func pruneExpiredProblem() {
        guard let problem, problem.hasSavedAudio, let createdAt = problemCreatedAt else { return }
        guard now().timeIntervalSince(createdAt) > DictationRecoveryStore.keptFor else { return }
        if let id = activeRecoveryID {
            recoveryStore?.delete(id: id)
        }
        (self.problem, activeRecoveryID, problemCreatedAt, problemTarget) = (nil, nil, nil, nil)
    }

    /// Surfaces an unlanded on-disk recovery recording (e.g. after app relaunch) with Try again and Discard, without
    /// ever auto-uploading it.
    public func restorePendingRecovery(id: UUID, pcm: Data, createdAt: Date? = nil) {
        guard phase == .rest, problem == nil, !pcm.isEmpty else { return }
        let recordedAt = createdAt ?? now()
        if now().timeIntervalSince(recordedAt) > DictationRecoveryStore.keptFor {
            recoveryStore?.delete(id: id)
            return
        }
        activeRecoveryID = id
        problemCreatedAt = recordedAt
        problemTarget = recoveryTarget
        problem = .notWrittenRetry(pcm)
    }

    /// Back from the system's settings: a refusal lifted there no longer shows. No microphone opens before his tap.
    public func recheckPermission() {
        guard isRefused || problem == .refused, !refused() else { return }
        isRefused = false
        if problem == .refused { problem = nil }
    }

    /// The unsure words in the field are his now: he changed or sent them.
    public func clearUnsure() { if problem == .unsure { problem = nil } }

    /// The unsure words are in the field: its top line says to look at them.
    public func markUnsure() { if phase == .rest { problem = .unsure } }

    /// The problem line's link.
    public func fix(openSettings: () -> Void) {
        pruneExpiredProblem()
        if let problemTarget, problemTarget != recoveryTarget, !problemTarget.contains(":answer:") {
            (problem, activeRecoveryID, problemCreatedAt, self.problemTarget) = (nil, nil, nil, nil)
            return
        }
        if let audio = problem?.savedAudio {
            guard phase == .rest else { return }
            retrying?.cancel()
            priorSavedProblem = nil
            recordingTarget = problemTarget
            run += 1
            let current = run
            (problem, phase) = (nil, .writing)
            writing = Task {
                await write(audio, current, isRetry: true)
            }
        } else if problem == .notWritten {
            start()
        } else if problem == .refused {
            openSettings()
        }
    }

    private func write(_ audio: Data, _ current: Int, isRetry: Bool = false) async {
        guard run == current, !Task.isCancelled else { return }
        // Both of this recording: a page opened meanwhile points the field at new ones, which heard nothing of it.
        let (words, settled) = (words, settled)
        do {
            let written = try await bounded { try await words(audio) }
            guard run == current, !Task.isCancelled else { return }
            land(written, audio: audio, isRetry: isRetry)
        } catch {
            guard run == current, !Task.isCancelled else { return }
            fail(Problem.forFailure(error, audio: audio))
        }
        if problem?.hasSavedAudio == true {
            settled?(isRetry ? .retryFailed : .failed)
        } else if isRetry {
            settled?(.recoveredByRetry)
        }
    }

    func land(_ written: Written, audio: Data, isRetry: Bool = false) {
        guard (target == .field && isSending) || !written.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            if !isRetry, audio.count < Self.quietlyDroppedBytes {
                // Accidental quick stop with nothing heard: quietly return to rest instead of alarming.
                if let recoveryID = activeRecoveryID {
                    recoveryStore?.delete(id: recoveryID)
                    activeRecoveryID = nil
                }
                (phase, isSending, sendDestination, problemCreatedAt, problemTarget) = (.rest, false, nil, nil, nil)
                return
            }
            fail(audio.isEmpty ? .notWritten : .nothingHeard(audio))
            return
        }
        let recoveryID: UUID? = activeRecoveryID
        let armedDestination: String? = sendDestination
        if problem != nil {
            // Life's own try landed: the recording belongs where it was said, as after Try again.
            (problem, recordingTarget) = (nil, problemTarget)
        }
        (phase, landed, isSending, sendDestination, problemCreatedAt, problemTarget) = (
            .rest,
            Landed(written, sends: isSending, sendDestination: armedDestination, recoveryID: recoveryID),
            false,
            nil,
            nil,
            nil
        )
    }

    func fail(_ problem: Problem) {
        if problem.hasSavedAudio {
            if problemCreatedAt == nil { problemCreatedAt = now() }
            problemTarget = recordingTarget?.contains(":answer:") == true ? recordingTarget : recoveryTarget
        } else {
            problemCreatedAt = nil
            problemTarget = nil
        }
        (self.problem, phase, isSending, sendDestination) = (problem, .rest, false, nil)
        keepTrying(problem, run)
    }
}
