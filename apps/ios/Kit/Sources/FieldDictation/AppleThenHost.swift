import Foundation
import os
import ServerAPI

/// One field's dictation: Apple hears it on the phone, and his paired computer only when Apple's words are doubtful
/// (`Doubt`), it failed, or it heard no word where someone speaks (the owner's rulings of 21 and 23 Dec 2026). The
/// computer hears the whole recording as its own `transcriber` switch says (`POST /dictation/composer`), so a dictation that
/// changes language is never stitched. While he speaks its last seconds are heard too, and the first doubtful ones start
/// sending the recording, so the computer is nearly done when he stops; a phone missing the speech model of one of his
/// languages sends it from the start. While the computer is asked, the phone waits for that model too, and the first good
/// words win. Never Apple's servers.
public actor AppleThenHost {
    /// The host's refusal or failure when Apple has no words either, kept apart so the field says the host's own reason.
    public struct HostFailure: Error {
        public let underlying: any Error

        public init(_ underlying: any Error) { self.underlying = underlying }
    }

    /// His paired computer, for one recording at a time.
    public struct Host: Sendable {
        internal let begin: @Sendable () async -> Void
        internal let hear: @Sendable (_ pcm16kMono: Data, _ isPreview: Bool) async throws -> ComposerWords

        internal init(
            begin: @escaping @Sendable () async -> Void = { /* nothing kept */  },
            hear: @escaping @Sendable (_ pcm16kMono: Data, _ isPreview: Bool) async throws -> ComposerWords
        ) {
            (self.begin, self.hear) = (begin, hear)
        }

        /// `client`'s computer, each recording encoded by `encode` (Ogg Opus) and sent by `ComposerUpload`.
        public init(client: ServerClient, encode: @escaping @Sendable (Data) throws -> Data) {
            let upload = ComposerUpload(client: client)
            self.init(
                begin: { await upload.begin() },
                hear: { pcm, isPreview in try await upload.words(encode(pcm), isPreview: isPreview) })
        }
    }

    /// How long the host may take, and what is worth asking about.
    public struct Limits: Sendable {
        /// The host's whole answer to Apple's failure, under the field's own 120 s bound, so a slow host says
        /// "did not answer" rather than an on-device problem.
        public var hostWait: Duration = .seconds(90)
        /// How long the phone may take before the computer is asked, and a tenth of the recording when that is longer:
        /// Apple's engine can hang, and the field gives up on both after 120 s.
        public var phoneWait: Duration = .seconds(25)
        /// The same from a host that answered nothing while he spoke, likely asleep. His recording is then saved and Life
        /// tries again by itself; a host still at it gives the answer it finished.
        public var silentHostWait: Duration = .seconds(30)
        /// How long the phone has to itself after he stops, or that tenth, before the computer is asked next to it; then
        /// the same once the computer already hears him.
        public var phoneAlone: (quiet: Duration, sending: Duration) = (.seconds(4), .seconds(1))
        /// How long Apple may take over one look while he speaks.
        public var lookWait: Duration = .seconds(3)
        /// How long doubtful Apple words wait for the host's before they land as they are.
        public var doubtfulWait: Duration = .seconds(15)
        /// The same for mild doubt while the host hasn't answered at all: likely asleep, and the words likely right.
        public var mildWait: Duration = .seconds(4)
        /// An empty result shorter than this (an accidental tap) never asks the host: one second of 16 kHz Int16.
        public var shortestAskedBytes: Int = 32_000
        /// The last stretch heard while he speaks: four seconds.
        public var windowBytes: Int = 128_000
        /// How long the phone's own missing speech model may take.
        public var modelWait: Duration = .seconds(45)

        public init() {
            // Defaults above.
        }
    }

    private static let log: Logger = .init(subsystem: "app.life", category: "dictation")

    /// The phone's own hearing.
    public struct Phone: Sendable {
        internal let hear: @Sendable (Data) async throws -> AppleSpeechDictation.Heard
        /// The same recording heard again once a model missing from those languages came, nil when none did.
        internal let hearOnceReady: @Sendable (Data, [String], Duration) async throws -> AppleSpeechDictation.Heard?
        /// Has every model fetched, and gives the languages still missing one.
        public let prepare: @Sendable () async -> [String]
        /// Why the last fetch of a model failed (`Trace.appleError`).
        internal let modelError: @Sendable () -> String?

        internal init(
            hearOnceReady: @escaping @Sendable (Data, [String], Duration) async throws -> AppleSpeechDictation.Heard? =
                { _, _, _ in nil },
            prepare: @escaping @Sendable () async -> [String] = { [] },
            modelError: @escaping @Sendable () -> String? = { nil },
            hear: @escaping @Sendable (Data) async throws -> AppleSpeechDictation.Heard
        ) {
            // Apple's calls can hang and ignore a cancellation: whoever stops waiting for one leaves it behind.
            self.hear = { pcm in try await AppleThenHost.leavingBehind { try await hear(pcm) } }
            self.hearOnceReady = { pcm, heard, limit in
                // It keeps to `limit` itself unless a call of Apple's hangs.
                do {
                    return try await AppleThenHost.leavingBehind(within: limit * 1.1) {
                        try await hearOnceReady(pcm, heard, limit)
                    }
                } catch is OutOfTime { return nil }
            }
            self.prepare = {
                do { return try await AppleThenHost.leavingBehind(within: .seconds(10)) { await prepare() } } catch {
                    return []  // Apple doesn't say, so nothing is claimed missing.
                }
            }
            self.modelError = modelError
        }

        /// Apple's speech in the languages `locales` names at each hearing.
        public init(_ speech: AppleSpeechDictation = .live, locales: @escaping @Sendable () async -> [Locale]) {
            self.init(
                hearOnceReady: { pcm, heard, limit in
                    try await speech.hearOnceReady(
                        pcm16kMono: pcm, locales: await locales(), heardIn: heard, within: limit)
                },
                prepare: { await speech.prepare(locales: await locales()) },
                modelError: { speech.modelError },
                hear: { try await speech.hear(pcm16kMono: $0, locales: await locales()) })
        }
    }

    /// What each side made of the last recording, in fixed words: never what was said.
    public struct Trace: Equatable, Sendable {
        public enum Phone: String, Sendable {
            case sure, doubtful, noWords = "no_words", modelMissing = "model_missing", unsupported, failed, unknown
        }
        public enum Computer: String, Sendable {
            case notAsked = "not_asked", notPaired = "not_paired", heard, noWords = "no_words", unreachable
            case timedOut = "timed_out", notReady = "not_ready", off, refused, failed
        }

        public var phone: Phone = .unknown
        public var computer: Computer = .notAsked
        /// The languages the phone heard it in.
        public var languages: [String] = []
        /// Those whose speech model wasn't on the phone.
        public var missing: [String] = []
        /// Why Apple failed, hearing (`AppleHearingFailure`, "life:2" when it never answered) or else bringing a model; nil
        /// when a model is only still on its way.
        public var appleError: String?

        public init() {
            // Nothing heard yet.
        }
    }

    private let phone: Phone
    private let host: Host?
    private let limits: Limits
    /// The host is sent this recording as it grows, from the first doubtful stretch on.
    private var isSending = false
    /// The recording under way: a look that outlives it changes nothing of the next.
    private var recording = 0
    private var hasAnswered = false
    /// How far the stretches heard on the phone reach, nil before the first look.
    private var heardAhead: Int?
    /// The computer's final hearing of the last recording, asked once however many wait for it.
    private var asked: Task<Dictation.Written, any Error>?
    public private(set) var trace: Trace = .init()

    /// `host` is nil when no computer is paired: Apple's own result or error stands.
    public init(host: Host?, limits: Limits = .init(), phone: Phone) {
        (self.host, self.limits, self.phone) = (host, limits, phone)
    }

    /// The check before the microphone opens: a phone language or device Apple can't hear still records when his paired
    /// computer can, so a paired phone skips the check and opens the microphone at once.
    public static func preflight(
        isPaired: Bool, check: @escaping @Sendable () async throws -> Void
    ) -> @Sendable () async throws -> Void {
        {
            guard !isPaired else { return }
            try await check()
        }
    }

    /// A new recording starts.
    public func begin() async {
        recording += 1
        (isSending, hasAnswered, heardAhead) = (false, false, nil)
        await host?.begin()
    }

    /// The recording so far, while he speaks: its last stretch is heard, and once one is doubtful the host is sent
    /// everything. Gives the last words heard, for him to see it hears him: the final ones come from `words` alone.
    @discardableResult
    public func listenAhead(_ pcm: Data) async -> Dictation.Written? {
        guard let host else { return nil }
        let current = recording
        if !isSending {
            if heardAhead == nil {
                heardAhead = 0
                // Which language he speaks isn't known yet, so one the phone can't hear is reason enough.
                let isMissing = await isMissingAModel()
                guard recording == current else { return nil }
                isSending = isMissing
            }
        }
        if !isSending {
            guard pcm.count >= (heardAhead ?? 0) + limits.windowBytes else { return nil }
            heardAhead = pcm.count
            let (isDoubtful, words) = await look(at: Data(pcm.suffix(limits.windowBytes)))
            guard recording == current else { return nil }
            guard isDoubtful, !Task.isCancelled else { return words.map { .init(text: $0) } }
            isSending = true
        }
        guard !Task.isCancelled else { return nil }
        do {
            let words = try await host.hear(pcm, true)
            guard recording == current else { return nil }
            hasAnswered = true
            return .init(text: words.text, isFromHost: true)
        } catch {
            Self.log.debug("dictation head start failed: \(String(describing: error), privacy: .public)")
            return nil
        }
    }

    /// Apple not saying in time is reason enough too.
    private func isMissingAModel() async -> Bool {
        do {
            return !(try await Self.leavingBehind(within: limits.lookWait) { [phone] in await phone.prepare() }).isEmpty
        } catch { return !(error is CancellationError) }
    }

    /// The phone's hearing of a stretch; doubtful words aren't given.
    private func look(at window: Data) async -> (isDoubtful: Bool, words: String?) {
        do {
            let heard = try await Self.leavingBehind(within: limits.lookWait) { [phone] in try await phone.hear(window)
            }
            return Doubt.of(heard, pcm16kMono: window) == .sure ? (false, heard.text) : (true, nil)
        } catch {
            return (!(error is CancellationError), nil)
        }
    }

    /// The final words of one run's recording.
    public func words(_ pcm: Data) async throws -> Dictation.Written {
        trace = .init()
        if host == nil { trace.computer = .notPaired }
        asked = nil
        defer { asked?.cancel() }
        let heard: AppleSpeechDictation.Heard
        do {
            switch try await first(pcm) {
            case .phone(let hearing): heard = hearing
            case .computer(let written):
                trace.computer = .heard
                return written
            }
        } catch {
            // Cancelled from outside: nobody waits for these words.
            try Task.checkCancellation()
            let hearing = error as? AppleHearingFailure
            trace.appleError = error is OutOfTime ? "life:2" : hearing?.code
            let failure: AppleDictationError =
                hearing?.reason ?? error as? AppleDictationError ?? .transcriptionFailed
            trace.phone =
                switch failure {
                case .modelUnavailable: .modelMissing
                case .transcriptionFailed: .failed
                case .unsupportedDevice, .unsupportedLanguage: .unsupported
                }
            guard !pcm.isEmpty else { throw failure }
            return try await helped(pcm, heardIn: [], failure: failure)
        }
        trace.languages = heard.languages
        guard !heard.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            trace.phone = .noWords
            guard pcm.count >= limits.shortestAskedBytes, Doubt.hasVoice(pcm) else { return .init(text: heard.text) }
            return try await helped(pcm, heardIn: heard.languages, failure: nil)
        }
        let doubt: Doubt = .of(heard, pcm16kMono: pcm)
        trace.phone = doubt == .sure ? .sure : .doubtful
        guard doubt != .sure else { return .init(text: heard.text) }
        return try await helped(pcm, heardIn: heard.languages, doubtful: (heard.text, doubt))
    }

    private enum First: Sendable {
        case phone(AppleSpeechDictation.Heard)
        case computer(Dictation.Written)
    }

    /// The phone's hearing, or good words of the computer's that came sooner, asked once the phone has had its time
    /// alone: sure words found within it never leave the phone.
    private func first(_ pcm: Data) async throws -> First {
        guard let host, isSending || (pcm.count >= limits.shortestAskedBytes && Doubt.hasVoice(pcm)) else {
            return .phone(try await phoneHears(pcm))
        }
        let alone: Duration =
            isSending ? limits.phoneAlone.sending : max(limits.phoneAlone.quiet, .seconds(pcm.count / 32_000 / 10))
        return try await withThrowingTaskGroup(of: First?.self) { group in
            group.addTask { .phone(try await self.phoneHears(pcm)) }
            group.addTask {
                try await Task.sleep(for: alone)
                do {
                    let written = try await self.answer(host, pcm, within: self.wholeWait)
                    return written.isUnsure ? nil : .computer(written)
                } catch {
                    try Task.checkCancellation()
                    return nil  // `helped` says why, if the phone doesn't write it either.
                }
            }
            defer { group.cancelAll() }
            while let next = try await group.next() { if let next { return next } }
            throw AppleDictationError.transcriptionFailed
        }
    }

    /// The phone's hearing, or `OutOfTime` past `phoneWait` when a computer can take over.
    private func phoneHears(_ pcm: Data) async throws -> AppleSpeechDictation.Heard {
        guard host != nil else { return try await phone.hear(pcm) }
        let wait: Duration = max(limits.phoneWait, .seconds(pcm.count / 32_000 / 10))
        return try await withThrowingTaskGroup(of: AppleSpeechDictation.Heard.self) { [phone] group in
            group.addTask { try await phone.hear(pcm) }
            group.addTask {
                try await Task.sleep(for: wait)
                throw OutOfTime()
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw AppleDictationError.transcriptionFailed }
            return first
        }
    }

    private enum Help: Sendable {
        case computer(Result<Dictation.Written, any Error>)
        case phone(AppleSpeechDictation.Heard?)
        /// The computer had its time over doubtful words.
        case enough
        case phoneFailed(AppleHearingFailure)
    }

    /// The computer's words, or the phone's own once a missing speech model came, whichever is good first; then the
    /// best doubtful ones, marked; then why there are none.
    private func helped(
        _ pcm: Data, heardIn: [String], failure: AppleDictationError? = nil,
        doubtful: (text: String, doubt: Doubt)? = nil
    ) async throws -> Dictation.Written {
        let hostWait: Duration = doubtful.map { wait(over: $0.doubt) } ?? wholeWait
        trace.missing = await phone.prepare()
        let modelWait: Duration = limits.modelWait
        var kept: Dictation.Written? = doubtful.map { .init(text: $0.text, isUnsure: true) }
        var keptDoubt: Doubt? = doubtful?.doubt
        var hostError: (any Error)?
        var late: AppleHearingFailure?
        var isPhoneDone = doubtful?.doubt == .mild
        try await withThrowingTaskGroup(of: Help.self) { group in
            if let host {
                group.addTask {
                    do { return .computer(.success(try await self.answer(host, pcm, within: hostWait))) } catch {
                        return .computer(.failure(error))
                    }
                }
            }
            // Mild doubt is a word or two, not a language the phone lacks.
            if doubtful?.doubt != .mild {
                group.addTask { [phone] in
                    do {
                        return .phone(try await phone.hearOnceReady(pcm, heardIn, modelWait))
                    } catch let error as AppleHearingFailure {
                        return .phoneFailed(error)
                    } catch is AppleDictationError {
                        return .phone(nil)
                    }
                }
            }
            defer { group.cancelAll() }
            for try await help in group {
                switch help {
                case .computer(.success(let written)):
                    trace.computer = .heard
                    if !written.isUnsure {
                        kept = written
                        return
                    }
                    // An unsure computer answer replaces strong-doubt sound-alikes (without preempting an arriving
                    // phone model), but never replaces fuller mild-doubt phone words.
                    if kept == nil || keptDoubt == .strong
                        || Self.wordCount(written.text) > Self.wordCount(kept?.text ?? "")
                    {
                        kept = written
                        keptDoubt = nil
                    }
                    if isPhoneDone { return }
                case .computer(.failure(let error)):
                    try Task.checkCancellation()
                    note(error)
                    hostError = error
                    if isPhoneDone { return }
                case .phone(let heard?):
                    let doubt: Doubt = .of(heard, pcm16kMono: pcm)
                    let phoneWritten: Dictation.Written = .init(text: heard.text, isUnsure: doubt != .sure)
                    if !phoneWritten.isUnsure || kept == nil
                        || (doubt == .mild
                            && (keptDoubt == .strong
                                || Self.wordCount(phoneWritten.text) >= Self.wordCount(kept?.text ?? "")))
                    {
                        kept = phoneWritten
                        keptDoubt = doubt
                    }
                    guard doubt != .sure, host != nil, hostError == nil, trace.computer == .notAsked else { return }
                    // Words in hand wait for the computer no longer than they would have had they come at once.
                    isPhoneDone = true
                    let limit = wait(over: doubt)
                    group.addTask {
                        try await Task.sleep(for: limit)
                        return .enough
                    }
                case .enough:
                    trace.computer = .timedOut
                    return
                case .phone(nil):
                    isPhoneDone = true
                    if trace.computer != .notAsked { return }
                case .phoneFailed(let error):
                    late = error
                    isPhoneDone = true
                    if trace.computer != .notAsked { return }
                }
            }
        }
        try Task.checkCancellation()
        var failure = failure
        if let late, doubtful == nil {
            // Its model came and hearing still failed: nothing is downloading any more.
            (trace.phone, trace.appleError, failure) = (.failed, late.code, late.reason)
            trace.missing = await phone.prepare()
        }
        if !trace.missing.isEmpty { trace.appleError = trace.appleError ?? phone.modelError() }
        if doubtful?.doubt == .strong, kept?.text == doubtful?.text, !(hostError is NoWords), !trace.missing.isEmpty {
            // Likely the sound-alikes of a language whose model is still on its way: his recording is worth more.
            (kept, failure) = (nil, .modelUnavailable)
            trace.phone = .modelMissing
        }
        if let kept { return kept }
        switch hostError {
        case nil:
            if let failure { throw failure }
            return .init(text: "")
        case is NoWords: return .init(text: "", isFromHost: true)
        // The computer only stood in for the phone's missing model: that is what he waits for, and what the line says.
        case _? where !trace.missing.isEmpty && [.timedOut, .unreachable, .notReady].contains(trace.computer):
            throw AppleDictationError.modelUnavailable
        case let error?: throw HostFailure(error)
        }
    }

    private static func wordCount(_ text: String) -> Int {
        text.split(whereSeparator: \.isWhitespace).count
    }

    private var wholeWait: Duration { hasAnswered ? limits.hostWait : min(limits.hostWait, limits.silentHostWait) }

    /// How long doubtful words wait for the computer's.
    private func wait(over doubt: Doubt) -> Duration {
        doubt == .strong || hasAnswered ? limits.doubtfulWait : limits.mildWait
    }

    private func note(_ error: any Error) {
        Self.log.notice("dictation got no words from the computer: \(String(describing: error), privacy: .public)")
        switch error {
        case is NoWords: trace.computer = .noWords
        case is OutOfTime: trace.computer = .timedOut
        case ServerClient.ClientError.notPaired: trace.computer = .notPaired
        case ServerClient.ClientError.server(let status, let code, _):
            trace.computer =
                switch code {
                case "identity_busy": .notReady
                case "transcription_off": .off
                default: status < 500 ? .refused : .failed
                }
        case let error as URLError: trace.computer = error.code == .timedOut ? .timedOut : .unreachable
        default: trace.computer = .failed
        }
    }

    /// `work`'s result, `CancellationError` as soon as the caller is cancelled, or `OutOfTime` past `limit`, even when
    /// `work` never ends.
    private static func leavingBehind<Value: Sendable>(
        within limit: Duration? = nil, _ work: @escaping @Sendable () async throws -> Value
    ) async throws -> Value {
        let (results, sink) = AsyncThrowingStream<Value, any Error>.makeStream()
        let task = Task {
            do {
                sink.yield(try await work())
                sink.finish()
            } catch { sink.finish(throwing: error) }
        }
        let clock = limit.map { limit in
            Task {
                do { try await Task.sleep(for: limit) } catch { return }  // the work ended first
                sink.finish(throwing: OutOfTime())
            }
        }
        defer {
            task.cancel()
            clock?.cancel()
        }
        for try await result in results { return result }
        throw CancellationError()
    }

    private struct NoWords: Error {}

    /// His computer was still at it, or asleep, or Apple hung, when the wait ended: nothing says it is out of reach.
    internal struct OutOfTime: Error {}

    /// The host's answer, or `OutOfTime` past `wait`.
    private func answer(_ host: Host, _ pcm: Data, within wait: Duration) async throws -> Dictation.Written {
        try Task.checkCancellation()
        let asking: Task<Dictation.Written, any Error> =
            asked
            ?? .init {
                let said: ComposerWords = try await host.hear(pcm, false)
                guard !said.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw NoWords() }
                return .init(text: said.text, isUnsure: said.isUnsure, isFromHost: true)
            }
        asked = asking
        return try await Self.leavingBehind(within: wait) { try await asking.value }
    }
}
