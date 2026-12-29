import AVFAudio
import AudioPipeline
import FieldDictation

/// One dictation from this phone's microphone.
final class DictationCapture {
    enum Failure: Error { case denied, tooLate }

    private let cap: Duration

    private let sync: SyncStore?
    private let opened: ContinuousClock.Instant
    private let mic: MicCapture
    private var lease: AudioSessionOwner.Lease?
    private var deadline: Task<Void, Never>?
    private var closing: Task<Data, any Error>?
    /// Told once when it stopped on its own; the caller then takes the words with `finish`.
    private let ended: @MainActor () -> Void

    private init(
        sync: SyncStore?, mic: MicCapture, opened: ContinuousClock.Instant, cap: Duration,
        ended: @escaping @MainActor () -> Void
    ) {
        self.cap = cap
        (self.sync, self.mic, self.opened, self.ended) = (sync, mic, opened, ended)
    }

    nonisolated private static func ms(from start: Date, to end: Date = .now) -> Int {
        Int(end.timeIntervalSince(start) * 1000)
    }

    /// Runs optional local preflight, asks for the microphone, then opens it, unless the caller
    /// went away meanwhile. `ended` is told once the microphone closed on its own (the cap, a call, the microphone
    /// lost, playback taking the session).
    static func begin(
        sync: SyncStore?, encoding: DictationRecording.Encoding,
        journalURL: URL? = nil, capMillis: Int64 = DictationRecording.capMillis,
        preflight: (@Sendable () async throws -> Void)?,
        atLimit: (@MainActor () -> Void)? = nil, ended: @escaping @MainActor () -> Void
    ) async throws -> DictationCapture {
        let tapped = Date.now
        var stepAt = tapped
        if let preflight { try await preflight() }
        let preflightMs = Self.ms(from: stepAt)
        stepAt = .now
        if AVAudioApplication.shared.recordPermission != .granted {
            guard await AVAudioApplication.requestRecordPermission() else { throw Failure.denied }
        }
        let permMs = Self.ms(from: stepAt)
        let opened = ContinuousClock.now
        try Task.checkCancellation()
        let cap = Duration.milliseconds(capMillis)
        let capture = DictationCapture(
            sync: sync,
            mic: try MicCapture(encoding: encoding, journalURL: journalURL, capMillis: capMillis),
            opened: opened, cap: cap, ended: ended)
        sync?.dictation = ObjectIdentifier(capture)
        let sessionMs: Int
        let engineMs: Int
        do {
            try Task.checkCancellation()
            guard ContinuousClock.now < opened + cap else { throw Failure.tooLate }
            stepAt = .now
            capture.lease = try await AudioSessionOwner.shared.takeAsync(.recording) { [weak capture] in
                capture?.stopOnItsOwn()
            }
            sessionMs = Self.ms(from: stepAt)
            // If an interruption (call, Siri, playback) landed between taking the lease and starting the engine,
            // `stopOnItsOwn` already began closing — never open the microphone with nobody left to stop it.
            guard capture.closing == nil else { throw CancellationError() }
            stepAt = .now
            try await capture.mic.startAsync { [weak capture] in capture?.stopOnItsOwn() }
            engineMs = Self.ms(from: stepAt)
            if capture.closing != nil {
                capture.mic.halt()
                throw CancellationError()
            }
        } catch {
            do { _ = try await capture.finish() } catch {
                // The start's own error is the one worth throwing.
            }
            if let activeLease = capture.lease {
                capture.lease = nil
                await AudioSessionOwner.shared.releaseAsync(activeLease)
            }
            throw error
        }
        capture.deadline = Task { [weak capture] in
            do { try await Task.sleep(until: opened + cap, clock: .continuous) } catch { return }
            if !Task.isCancelled { capture?.stopOnItsOwn(notify: atLimit) }
        }
        appEvent(
            "dictation.opened",
            [
                "ms": "\(Self.ms(from: tapped))",
                "preflightMs": "\(preflightMs)",
                "permMs": "\(permMs)",
                "sessionMs": "\(sessionMs)",
                "engineMs": "\(engineMs)",
            ])
        return capture
    }

    /// The recording's loudness since last asked, 0 to 1: the field's stream.
    func level() -> Float { mic.recording.takeLevel() }

    /// Crash-safe recovery destination metadata for one composer capture run.
    struct RecoveryContext: Sendable {
        let store: DictationRecoveryStore
        let target: @MainActor @Sendable () -> String?
    }

    private struct RunRequest {
        let sync: SyncStore?
        let recovery: RecoveryContext?
        let preflight: (@Sendable () async throws -> Void)?
    }

    /// One run of a field's dictation (`Dictation`), its start's failures in the field's words.
    static func run(
        sync: SyncStore?,
        recovery: RecoveryContext?, preflight: (@Sendable () async throws -> Void)?
    ) -> Dictation.Begin {
        let request = RunRequest(sync: sync, recovery: recovery, preflight: preflight)
        return { ended in
            try await startRun(request, ended: ended)
        }
    }

    private static func startRun(
        _ request: RunRequest, ended: @escaping @MainActor () -> Void
    ) async throws -> DictationRun {
        let recoveryEntry: (recording: DictationRecoveryStore.PendingRecording, pcmURL: URL)?
        if let recovery = request.recovery, let target = recovery.target() {
            do {
                recoveryEntry = try recovery.store.begin(target: target, createdAt: .now)
            } catch {
                recoveryEntry = nil
            }
        } else {
            recoveryEntry = nil
        }
        let capture: DictationCapture
        do {
            capture = try await begin(
                sync: request.sync, encoding: .pcm16kMono,
                journalURL: recoveryEntry?.pcmURL, preflight: request.preflight, ended: ended)
        } catch {
            if let id: UUID = recoveryEntry?.recording.id { request.recovery?.store.delete(id: id) }
            throw mappedStartError(error)
        }
        return DictationRun(
            level: capture.level,
            audioSoFar: { try capture.mic.recording.previewAudio() },
            recoveryID: recoveryEntry?.recording.id,
            finish: capture.finish
        )
    }

    private static func mappedStartError(_ error: any Error) -> any Error {
        switch error {
        case Failure.denied: Dictation.StartFailure.refused
        case AppleDictationError.unsupportedDevice: Dictation.StartFailure.unsupportedDevice
        case AppleDictationError.unsupportedLanguage: Dictation.StartFailure.unsupportedLanguage
        case Failure.tooLate: Dictation.StartFailure.notStarted
        case is CancellationError: error
        case let nsError as NSError where Self.isAudioBusy(nsError): Dictation.StartFailure.busy
        default: Dictation.StartFailure.notStarted
        }
    }

    /// The audio session or the engine refused to start because a call, Siri or another app holds the microphone.
    private static func isAudioBusy(_ error: NSError) -> Bool {
        let busy: Set<AVAudioSession.ErrorCode> = [.insufficientPriority, .cannotInterruptOthers, .siriIsRecording]
        return [NSOSStatusErrorDomain, "com.apple.coreaudio.avfaudio"].contains(error.domain)
            && AVAudioSession.ErrorCode(rawValue: error.code).map(busy.contains) == true
    }

    /// Closes the microphone and returns what it heard (Ogg Opus). Called again, it returns the same.
    func finish() async throws -> Data {
        if let closing { return try await closing.value }
        let closing = Task { try await close() }
        self.closing = closing
        return try await closing.value
    }

    /// The microphone closes itself before the field, or playback taking the session, hears of it.
    private func stopOnItsOwn(notify: (@MainActor () -> Void)? = nil) {
        guard closing == nil else { return }
        mic.halt()
        closing = Task { try await close() }
        (notify ?? ended)()
    }

    private func close() async throws -> Data {
        deadline?.cancel()
        defer { if sync?.dictation == ObjectIdentifier(self) { sync?.dictation = nil } }
        let heard: Result<Data, any Error>
        do { heard = .success(try await mic.stop()) } catch { heard = .failure(error) }
        if let activeLease = lease {
            lease = nil
            await AudioSessionOwner.shared.releaseAsync(activeLease)
        }
        let elapsed = min(opened.duration(to: .now), cap)
        // `network`: a slow Send on cellular reads apart from one on Wi-Fi.
        var fields = ["seconds": "\(elapsed.components.seconds)"]
        if let network = sync?.path.network { fields["network"] = "\(network)" }
        appEvent("dictation.closed", fields)
        return try heard.get()
    }
}
