import Foundation
import os
import ServerAPI

/// One field's dictation: Apple hears it on the phone, and his paired computer only when Apple's words are doubtful
/// (`Doubt`), it failed, or it heard no word where someone speaks (the owner's rulings of 21 and 23 Dec 2026). The
/// computer hears the whole recording as its own `transcriber` switch says (`POST /dictation/composer`), so a dictation that
/// changes language is never stitched. While he speaks its last seconds are heard too, and the first doubtful ones start
/// sending the recording, so the computer is nearly done when he stops. Never Apple's servers.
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
        /// How long doubtful Apple words wait for the host's before they land as they are.
        public var doubtfulWait: Duration = .seconds(15)
        /// The same for mild doubt while the host hasn't answered at all: likely asleep, and the words likely right.
        public var mildWait: Duration = .seconds(4)
        /// An empty result shorter than this (an accidental tap) never asks the host: one second of 16 kHz Int16.
        public var shortestAskedBytes: Int = 32_000
        /// The last stretch heard while he speaks: four seconds.
        public var windowBytes: Int = 128_000

        public init() {
            // Defaults above.
        }
    }

    private static let log: Logger = .init(subsystem: "app.life", category: "dictation")

    private let apple: @Sendable (Data) async throws -> AppleSpeechDictation.Heard
    private let host: Host?
    private let limits: Limits
    /// The host is sent this recording as it grows, from the first doubtful stretch on.
    private var isSending = false
    private var hasAnswered = false

    /// `host` is nil when no computer is paired: Apple's own result or error stands.
    public init(
        host: Host?, limits: Limits = .init(),
        apple: @escaping @Sendable (Data) async throws -> AppleSpeechDictation.Heard
    ) {
        (self.host, self.limits, self.apple) = (host, limits, apple)
    }

    /// The check before the microphone opens: a phone language or device Apple can't hear still records when his paired
    /// computer can.
    public static func preflight(
        isPaired: Bool, check: @escaping @Sendable () async throws -> Void
    ) -> @Sendable () async throws -> Void {
        {
            do {
                try await check()
            } catch let failure as AppleDictationError {
                if !isPaired { throw failure }
            }
        }
    }

    /// A new recording starts.
    public func begin() async {
        (isSending, hasAnswered) = (false, false)
        await host?.begin()
    }

    /// The recording so far, while he speaks: its last stretch is heard, and once one is doubtful the host is sent
    /// everything. Its answers are for its own head start only; nothing of them shows.
    public func listenAhead(_ pcm: Data) async {
        guard let host else { return }
        if !isSending {
            let window = Data(pcm.suffix(limits.windowBytes))
            guard window.count == limits.windowBytes, await isDoubtful(window), !Task.isCancelled else { return }
            isSending = true
        }
        do {
            _ = try await host.hear(pcm, true)
            hasAnswered = true
        } catch {
            Self.log.debug("dictation head start failed: \(String(describing: error), privacy: .public)")
        }
    }

    private func isDoubtful(_ window: Data) async -> Bool {
        do {
            return Doubt.of(try await apple(window), pcm16kMono: window) != .sure
        } catch {
            return !(error is CancellationError)
        }
    }

    /// The final words of one run's recording.
    public func words(_ pcm: Data) async throws -> Dictation.Written {
        let heard: AppleSpeechDictation.Heard
        do {
            heard = try await apple(pcm)
        } catch let failure as AppleDictationError {
            guard let host, !pcm.isEmpty else { throw failure }
            return try await onlyHost(host, pcm, appleFailure: failure)
        }
        let isEmpty = heard.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard let host else {
            return .init(text: heard.text, isUnsure: !isEmpty && Doubt.of(heard, pcm16kMono: pcm) == .strong)
        }
        if isEmpty {
            guard pcm.count >= limits.shortestAskedBytes, Doubt.hasVoice(pcm) else { return .init(text: heard.text) }
            return try await onlyHost(host, pcm, appleFailure: nil)
        }
        let doubt: Doubt = .of(heard, pcm16kMono: pcm)
        guard doubt != .sure else { return .init(text: heard.text) }
        do {
            return try await answer(
                host, pcm, within: doubt == .strong || hasAnswered ? limits.doubtfulWait : limits.mildWait)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            Self.log.notice(
                "dictation kept doubtful words of the phone: \(String(describing: error), privacy: .public)")
            return .init(text: heard.text, isUnsure: doubt == .strong)
        }
    }

    /// Asks the host for words Apple has none of. A host that hears nothing locally (its speech service busy or off)
    /// leaves Apple's own, more precise error standing.
    private func onlyHost(
        _ host: Host, _ pcm: Data, appleFailure: AppleDictationError?
    ) async throws -> Dictation.Written {
        do {
            return try await answer(host, pcm, within: limits.hostWait)
        } catch is CancellationError {
            throw CancellationError()
        } catch is NoWords {
            return .init(text: "", isFromHost: true)
        } catch {
            Self.log.notice("dictation host fallback failed: \(String(describing: error), privacy: .public)")
            if let appleFailure, case ServerClient.ClientError.server(503, "identity_busy", _) = error {
                throw appleFailure
            }
            throw HostFailure(error)
        }
    }

    private struct NoWords: Error {}

    /// The host's answer, or `URLError(.timedOut)` past `wait` (the host's call is cancelled).
    private func answer(_ host: Host, _ pcm: Data, within wait: Duration) async throws -> Dictation.Written {
        try Task.checkCancellation()
        return try await withThrowingTaskGroup(of: Dictation.Written.self) { group in
            group.addTask {
                let said: ComposerWords = try await host.hear(pcm, false)
                guard !said.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw NoWords() }
                return .init(text: said.text, isUnsure: said.isUnsure, isFromHost: true)
            }
            group.addTask {
                try await Task.sleep(for: wait)
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw URLError(.timedOut) }
            return first
        }
    }
}
