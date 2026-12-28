import AVFAudio
import AudioPipeline
import FieldDictation
import Library
import ServerAPI
import Timeline

/// One dictation from this phone's microphone. The Pendant hears the owner too, so the stretch is left out of its
/// speech uploads (#802): stored in the library up to the cap before the microphone opens (a failed write keeps it
/// closed), then at the end cut to what was recorded and queued for the server in the same write, so a reinstalled
/// phone gets it back from the feed. A crash leaves the capped stretch, closed at the next launch: at most 10 minutes
/// of the Pendant's speech never sent for processing (its raw backup still reaches his server).
final class DictationCapture {
    enum Failure: Error { case denied, noLibrary, tooLate }

    /// Whole-second Omi stamps and the Pendant clock's drift from the phone's, on both edges.
    static let pad: Int64 = 2_000
    private let cap: Duration

    private let library: LibraryStore
    private let sync: SyncStore?
    /// One start for the stretch and the recording: the stretch runs to `start + cap + pad`, and the microphone
    /// closes by `opened + cap` on the monotonic clock, both taken once the microphone is allowed, before the stretch.
    private let start: CaptureInstant
    private let opened: ContinuousClock.Instant
    private let mic: MicCapture
    private var lease: AudioSessionOwner.Lease?
    private var deadline: Task<Void, Never>?
    private var closing: Task<Data, any Error>?
    /// Told once when it stopped on its own; the caller then takes the words with `finish`.
    private let ended: @MainActor () -> Void

    private init(
        library: LibraryStore, sync: SyncStore?, mic: MicCapture, start: CaptureInstant,
        opened: ContinuousClock.Instant, cap: Duration, ended: @escaping @MainActor () -> Void
    ) {
        self.cap = cap
        (self.library, self.sync, self.mic, self.start, self.opened, self.ended) =
            (library, sync, mic, start, opened, ended)
    }

    nonisolated private static func ms(from start: Date, to end: Date = .now) -> Int {
        Int(end.timeIntervalSince(start) * 1000)
    }

    /// Closes the dictations a crash left open, once per launch, before any of this launch opens.
    static func recover(library: LibraryStore?) async {
        await recovery(library).value
    }

    private static var recovering: Task<Void, Never>?
    private static func recovery(_ library: LibraryStore?) -> Task<Void, Never> {
        if let recovering { return recovering }
        let task = Task {
            do { try await library?.closeInterruptedDictations() } catch { _ = report(error) }
        }
        recovering = task
        return task
    }

    /// Runs optional local preflight, asks for the microphone, stores the stretch, then opens it, unless the caller
    /// went away meanwhile. `ended` is told once the microphone closed on its own (the cap, a call, the microphone
    /// lost, playback taking the session).
    static func begin(
        library: LibraryStore?, sync: SyncStore?, encoding: DictationRecording.Encoding,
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
        stepAt = .now
        // Taken once he allowed it: the time the permission sheet stays up is never left out.
        let (start, opened) = (CaptureInstant(.now), ContinuousClock.now)
        guard let library else { throw Failure.noLibrary }
        try Task.checkCancellation()
        await recover(library: library)
        let recoverMs = Self.ms(from: stepAt)
        let cap = Duration.milliseconds(capMillis)
        let capture = DictationCapture(
            library: library, sync: sync,
            mic: try MicCapture(encoding: encoding, journalURL: journalURL, capMillis: capMillis),
            start: start,
            opened: opened, cap: cap, ended: ended)
        // Overlap the quiet-stretch write (#802) with AVAudioSession activation; both finish before the mic opens.
        let overlapAt = Date.now
        async let quietWrite: Int = {
            try await library.setQuiet(
                .dictation, capture.stretch(until: start.advanced(by: capMillis)), open: true)
            return Self.ms(from: overlapAt)
        }()
        async let audioLease: (AudioSessionOwner.Lease, Int) = {
            let lease = try await AudioSessionOwner.shared.takeAsync(.recording) { [weak capture] in
                capture?.stopOnItsOwn()
            }
            return (lease, Self.ms(from: overlapAt))
        }()
        let quietMs: Int
        let sessionMs: Int
        let engineMs: Int
        do {
            let quietResult: Result<Int, any Error>
            do {
                quietResult = .success(try await quietWrite)
            } catch {
                quietResult = .failure(error)
            }
            let leaseResult: Result<(AudioSessionOwner.Lease, Int), any Error>
            do {
                leaseResult = .success(try await audioLease)
            } catch {
                leaseResult = .failure(error)
            }
            switch (quietResult, leaseResult) {
            case (.failure(let error), .success((let lease, _))):
                await AudioSessionOwner.shared.releaseAsync(lease)
                throw error
            case (.failure(let error), .failure):
                throw error
            case (.success, .failure(let error)):
                sync?.dictation = ObjectIdentifier(capture)
                do { _ = try await capture.finish() } catch { /* surface the session error */  }
                throw error
            case (.success(let qMs), .success((let lease, let sMs))):
                quietMs = qMs
                sessionMs = sMs
                capture.lease = lease
                sync?.dictation = ObjectIdentifier(capture)
            }
            try Task.checkCancellation()
            guard ContinuousClock.now < opened + cap else { throw Failure.tooLate }
            stepAt = .now
            try await capture.mic.startAsync { [weak capture] in capture?.stopOnItsOwn() }
            engineMs = Self.ms(from: stepAt)
        } catch {
            if capture.lease != nil || sync?.dictation == ObjectIdentifier(capture) {
                do { _ = try await capture.finish() } catch {
                    // The start's own error is the one worth throwing.
                }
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
                "recoverMs": "\(recoverMs)",
                "quietMs": "\(quietMs)",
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
        let library: LibraryStore?
        let sync: SyncStore?
        let recovery: RecoveryContext?
        let preflight: (@Sendable () async throws -> Void)?
    }

    /// One run of a field's dictation (`Dictation`), its start's failures in the field's words.
    static func run(
        library: LibraryStore?, sync: SyncStore?,
        recovery: RecoveryContext?, preflight: (@Sendable () async throws -> Void)?
    ) -> Dictation.Begin {
        let request = RunRequest(
            library: library, sync: sync, recovery: recovery, preflight: preflight)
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
                library: request.library, sync: request.sync, encoding: .pcm16kMono,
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
        case Failure.noLibrary, Failure.tooLate: Dictation.StartFailure.notStarted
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
        // From the monotonic clock: a wall clock set back can't make the stretch end before it starts.
        let elapsed = min(opened.duration(to: .now), cap)
        let end = start.advanced(by: Int64(elapsed / .milliseconds(1)))
        do {
            try await library.closeDictation(stretch(until: end))
            sync?.run()
        } catch {
            // The open stretch stays capped, and the next launch closes and queues it: more left out, never less.
            _ = report(error)
        }
        // `network`: a slow Send on cellular reads apart from one on Wi-Fi.
        var fields = ["seconds": "\(elapsed.components.seconds)"]
        if let network = sync?.path.network { fields["network"] = "\(network)" }
        appEvent("dictation.closed", fields)
        return try heard.get()
    }

    private func stretch(until end: CaptureInstant) -> Range<CaptureInstant> {
        start.advanced(by: -Self.pad)..<end.advanced(by: Self.pad)
    }
}
