import Foundation
import Observation

extension ServerClient {
    /// A single-use ElevenLabs realtime token (`POST /live-words/token`): the key stays on the Mac.
    public func liveWordsToken() async throws -> String {
        struct Token: Decodable { var token: String }
        return try decode(Token.self, try await send(try request("live-words/token", method: "POST"))).token
    }
}

/// One message of ElevenLabs' realtime speech-to-text, as far as the phone reads it.
enum LiveWordsMessage: Equatable {
    case partial(String), committed(String), nothingToCommit, failed

    init?(_ text: String) {
        let o = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        switch o["message_type"] as? String {
        case "partial_transcript": self = .partial(o["text"] as? String ?? "")
        case "committed_transcript": self = .committed(o["text"] as? String ?? "")
        // The last commit found under 0.3 s of audio left (all of it committed already): the words are complete.
        case "commit_throttled", "insufficient_audio_activity": self = .nothingToCommit
        case "session_started", "warning", nil: return nil
        default: self = .failed  // error, auth_error, quota_exceeded, rate_limited, ...
        }
    }
}

/// The realtime socket as `LiveWords` uses it: text frames out and in (`receive` gives nil once it closed), and its
/// close. `URLSession`'s in the app (`webSocket`); a test passes its own.
struct LiveWordsSocket {
    let send: (String) -> Void
    let receive: () async -> String?
    let close: (_ isNormal: Bool) -> Void
}

/// One word of instant dictation as the field shows it, and when it began to show: its fade starts then.
public struct LiveWord: Equatable, Sendable {
    public let text: String
    public let at: Date
}

/// Instant dictation: while his `dictationHeard` switch is `instant`, the 16 kHz microphone stream goes to ElevenLabs'
/// realtime Scribe (v3 Live: first word ~0.9 s after speech, against ~1.2-2.2 s on v2 Realtime) over one socket per run (a fresh single-use token each time), its words show in the field as they
/// come, and at the pause they are the ones that land (`finish`). Any failure stops it; the Mac then hears the run's
/// recording, today's path. One microphone at a time, so one stream.
@MainActor @Observable
public final class LiveWords {
    public static let shared = LiveWords()

    private let makeSocket: (URL) -> LiveWordsSocket
    /// How long the stream stays quiet after a commit, once he paused, before the words are his: a commit voice
    /// detection made just before the pause's own is followed by that one, and his last words are in the second.
    private let settleAfter: Duration
    /// How long the last words may take after the pause before the Mac hears the run instead (a commit takes ~0.3 s).
    private let finishWithin: Duration
    /// How long a pre-minted single-use token stays fresh in memory (ElevenLabs tokens live 15 min).
    private let tokenTTL: Duration
    /// How long a failed pre-mint waits before another periodic warm retries (prevents polling loops on 502/503).
    private let warmCooldown: Duration
    private let clock: @Sendable () -> ContinuousClock.Instant
    /// How long the Mac may take to give the run its token before the line says the Mac hears it (a mint takes ~2 s).
    private let waitForTokenTimeout: @Sendable () async throws -> Void

    init(
        socket: @escaping (URL) -> LiveWordsSocket = LiveWords.webSocket, settleAfter: Duration = .milliseconds(300),
        finishWithin: Duration = .seconds(3), tokenTTL: Duration = .seconds(10 * 60),
        warmCooldown: Duration = .seconds(5 * 60),
        clock: @escaping @Sendable () -> ContinuousClock.Instant = { .now },
        waitForTokenTimeout: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .seconds(6)) }
    ) {
        (
            makeSocket, self.settleAfter, self.finishWithin, self.tokenTTL, self.warmCooldown, self.clock,
            self.waitForTokenTimeout
        ) = (socket, settleAfter, finishWithin, tokenTTL, warmCooldown, clock, waitForTokenTimeout)
    }

    /// `URLSession`'s socket; a binary frame is skipped.
    nonisolated static func webSocket(_ url: URL) -> LiveWordsSocket {
        let task = URLSession.shared.webSocketTask(with: url)
        task.resume()
        return LiveWordsSocket(
            send: { task.send(.string($0)) { _ in } },
            receive: {
                while let message = try? await task.receive() {
                    if case .string(let line) = message { return line }
                }
                return nil
            },
            close: { task.cancel(with: $0 ? .normalClosure : .goingAway, reason: nil) })
    }

    /// What he has said so far in this run, word by word: the committed words, then the ones still changing.
    public private(set) var words: [LiveWord] = []
    /// When the first word of a run showed, by run: what the phone's events time from his tap, untouched by the field
    /// clearing its words.
    public private(set) var firstWordShown: (run: Int, at: Date)?
    /// The stream stopped (no token, the socket or ElevenLabs failed): the Mac hears this run.
    public private(set) var hasFailed = false

    private var committed = ""
    /// What he said since the last commit, still changing: words a commit has not taken yet.
    private var pending = ""
    private var socket: LiveWordsSocket?
    /// Once he paused: the words settle when the stream has been quiet `settleAfter` since a commit.
    private var quiet: Task<Void, Never>?
    private var session: Task<Void, Never>?
    private var queue: [String] = []
    private var isOpen = false
    /// Which run the socket serves: a run that ended or was replaced changes it.
    private var generation = 0
    /// The pause waiting for its last words, and whether one began (ElevenLabs then closes the socket itself).
    private var ending: CheckedContinuation<String?, Never>?
    private var isFinishing = false
    /// One pre-minted single-use token kept in memory (never on disk) until a run spends it or `tokenTTL` passes.
    private var cachedToken: (value: String, expiresAt: ContinuousClock.Instant)?
    /// An in-flight pre-mint; a run that starts meanwhile joins it instead of asking the Mac twice.
    private var warming: Task<String, any Error>?
    private var warmGeneration = 0
    /// Earliest instant a failed background pre-mint may retry; cleared on success or `dropToken()`.
    private var warmRetryAt: ContinuousClock.Instant?

    nonisolated static let rate = 16_000
    /// About 10 minutes of audio, the dictation cap: more is never held while the socket opens.
    private static let queued = 6_000
    /// Between two words that arrive together, so a batch reads in left to right.
    nonisolated static let stagger = 0.025
    /// One glyph's fade, and how much later each next glyph of a word starts it: the word sweeps in from the left.
    nonisolated static let fade = 0.125
    nonisolated static let perGlyph = 0.015625

    /// One audio chunk as the socket takes it: 16-bit mono little endian, base 64.
    nonisolated static func chunk(_ samples: [Float], commit: Bool = false) -> String {
        var pcm = Data(capacity: samples.count * 2)
        for sample in samples {
            withUnsafeBytes(of: Int16(max(-1, min(1, sample)) * Float(Int16.max)).littleEndian) {
                pcm.append(contentsOf: $0)
            }
        }
        let body: [String: Any] = [
            "message_type": "input_audio_chunk", "audio_base_64": pcm.base64EncodedString(), "commit": commit,
            "sample_rate": rate,
        ]
        return String(decoding: (try? JSONSerialization.data(withJSONObject: body)) ?? Data(), as: UTF8.self)
    }

    /// The words of `text`, from those shown: a word at a place already shown keeps its time, so a final replacing its
    /// partial (or a partial correcting itself) never fades or moves again; new words come after, `stagger` apart.
    nonisolated static func merged(_ shown: [LiveWord], with text: String, at now: Date) -> [LiveWord] {
        let next = text.split(whereSeparator: \.isWhitespace).map(String.init)
        return next.indices.map { i in
            LiveWord(
                text: next[i],
                at: i < shown.count ? shown[i].at : now.addingTimeInterval(Double(i - shown.count) * stagger))
        }
    }

    /// A glyph's opacity, 0 to 1, at `now`: its word's fade, begun `perGlyph` later for each glyph before it.
    public nonisolated static func opacity(of word: LiveWord, glyph: Int, at now: Date) -> Double {
        min(max((now.timeIntervalSince(word.at) - Double(glyph) * perGlyph) / fade, 0), 1)
    }

    /// When every glyph of `words` is fully in: nothing changes over time after it.
    public nonisolated static func settledAt(_ words: [LiveWord]) -> Date {
        words.map { $0.at.addingTimeInterval(fade + Double($0.text.count) * perGlyph) }.max() ?? .distantPast
    }

    /// The run the stream serves now: `finish` takes it, so a run's end never touches the next one's stream.
    public var run: Int { generation }

    /// Whether a fresh pre-minted token is currently held in memory.
    var hasWarmToken: Bool { cachedToken.map { clock() < $0.expiresAt } ?? false }
    /// Whether a background pre-mint is currently in flight.
    var isWarming: Bool { warming != nil }

    /// His words landed in the field, or this run is heard on the Mac: nothing live to show.
    public func clear() { (words, committed, pending, hasFailed) = ([], "", "", false) }

    /// Pre-mints one spare single-use token in memory while none is fresh, in flight, or cooling down after a failure,
    /// so the next dictation opens its socket immediately without waiting for the Mac and ElevenLabs.
    public func warm(token: @escaping @Sendable () async throws -> String) {
        if let cached = cachedToken, clock() < cached.expiresAt { return }
        if warming != nil { return }
        if let retryAt = warmRetryAt, clock() < retryAt { return }
        cachedToken = nil
        warmGeneration += 1
        let mine = warmGeneration
        warming = Task { [weak self] in
            do {
                let value = try await token()
                if let self, self.warmGeneration == mine {
                    self.warming = nil
                    self.warmRetryAt = nil
                    self.cachedToken = (value, self.clock() + self.tokenTTL)
                }
                return value
            } catch {
                if let self, self.warmGeneration == mine {
                    self.warming = nil
                    if !(error is CancellationError) {
                        self.warmRetryAt = self.clock() + self.warmCooldown
                    }
                }
                throw error
            }
        }
    }

    /// Drops any pre-minted or in-flight token and clears any failure cooldown (instant off, transcription off, or re-pair).
    public func dropToken() {
        warmGeneration += 1
        warming?.cancel()
        (cachedToken, warming, warmRetryAt) = (nil, nil, nil)
    }

    /// Drops `mine` at once without waiting for final words (e.g. microphone startup failed).
    public func cancel(_ mine: Int) {
        guard mine == generation else { return }
        close()
        clear()
    }

    /// A run opens: a fresh pre-minted token opens the socket synchronously; otherwise an in-flight pre-mint is joined
    /// or the Mac mints one now, while audio fed meanwhile waits in `queue`.
    public func begin(token: @escaping @Sendable () async throws -> String) {
        close()
        clear()
        let mine = generation
        if let cached = takeCachedToken(), let socket = connect(token: cached, generation: mine) {
            session = Task { [weak self] in
                await self?.receive(from: socket, generation: mine)
            }
            return
        }
        let inFlight = takeInFlightWarm()
        session = Task { [weak self] in
            do {
                let value: String
                if let inFlight {
                    let warmed = try? await withTaskCancellationHandler {
                        try await inFlight.value
                    } onCancel: {
                        inFlight.cancel()
                    }
                    try Task.checkCancellation()
                    value = if let warmed { warmed } else { try await token() }
                } else {
                    value = try await token()
                }
                guard !Task.isCancelled, let self, let socket = self.connect(token: value, generation: mine) else {
                    return
                }
                self.warmRetryAt = nil
                await self.receive(from: socket, generation: mine)
            } catch {
                if self?.generation == mine { self?.hasFailed = true }
            }
        }
        // A stalled Mac never leaves the field silent: no token in time, and the line says the Mac hears this run.
        Task { [weak self, waitForTokenTimeout] in
            try? await waitForTokenTimeout()
            guard let self, generation == mine, !isOpen else { return }
            session?.cancel()
            hasFailed = true
        }
    }

    /// 16 kHz mono samples, in order, fenced to `mine` so trailing buffers from a cancelled run never enter a new one.
    public func feed(_ samples: [Float], for mine: Int) {
        guard mine == generation, session != nil, !samples.isEmpty else { return }
        send(Self.chunk(samples))
    }

    /// `run` paused and the microphone gave its last samples: what is left is committed (a moment of silence sent with
    /// `commit`), and the run's words come back once ElevenLabs committed them. Nil when the stream failed, never
    /// opened, took past `finishWithin`, or heard nothing (`hasFailed`: the Mac then hears the recording), or another run
    /// began: that one's stream is left alone. Otherwise the socket closes either way.
    public func finish(_ mine: Int) async -> String? {
        guard mine == generation, session != nil else { return nil }
        var words: String?
        if isOpen, !hasFailed {
            isFinishing = true
            words = await withCheckedContinuation { ending in
                self.ending = ending
                send(Self.chunk([Float](repeating: 0, count: Self.rate / 10), commit: true))
                Task { [weak self, finishWithin] in
                    try? await Task.sleep(for: finishWithin)
                    if self?.generation == mine { self?.settle(nil) }
                }
            }
        }
        guard mine == generation else { return nil }
        // Nothing heard live may still be words on the Mac: it hears the recording.
        if words?.isEmpty != false {
            words = nil
            hasFailed = true
        }
        close()
        return words
    }

    private func close() {
        session?.cancel()
        quiet?.cancel()
        (session, quiet) = (nil, nil)
        generation += 1
        settle(nil)
        socket?.close(true)
        (socket, isOpen, queue, isFinishing) = (nil, false, [], false)
    }

    private func settle(_ words: String?) {
        ending?.resume(returning: words)
        ending = nil
    }

    private func send(_ message: String) {
        if isOpen, let socket {
            socket.send(message)
        } else if queue.count < Self.queued {
            queue.append(message)
        }
    }

    private func takeCachedToken() -> String? {
        guard let cached = cachedToken else { return nil }
        cachedToken = nil
        return clock() < cached.expiresAt ? cached.value : nil
    }

    private func takeInFlightWarm() -> Task<String, any Error>? {
        guard let fetch = warming else { return nil }
        warmGeneration += 1
        warming = nil
        return fetch
    }

    private func connect(token: String, generation mine: Int) -> LiveWordsSocket? {
        var parts = URLComponents(string: "wss://api.elevenlabs.io/v1/speech-to-text/realtime")
        parts?.queryItems = [
            .init(name: "token", value: token), .init(name: "model_id", value: "scribe_v3_live"),
            .init(name: "audio_format", value: "pcm_16000"), .init(name: "commit_strategy", value: "vad"),
        ]
        guard let url = parts?.url, mine == generation else { return nil }
        let socket = makeSocket(url)
        self.socket = socket
        isOpen = true
        for message in queue { socket.send(message) }
        queue = []
        return socket
    }

    private func receive(from socket: LiveWordsSocket, generation mine: Int) async {
        // Messages of a run that has ended, or been replaced, are never shown.
        while mine == generation, let line = await socket.receive() {
            guard mine == generation, let parsed = LiveWordsMessage(line) else { continue }
            apply(parsed)
        }
        // The socket closed under a run still current, unless after the pause's words came: the Mac hears it.
        if mine == generation, !isFinishing || ending != nil { fail() }
    }

    func apply(_ message: LiveWordsMessage, at now: Date = .now) {
        switch message {
        case .committed(let said):
            committed = [committed, said].filter { !$0.isEmpty }.joined(separator: " ")
            pending = ""
            words = Self.merged(words, with: committed, at: now)
            if firstWordShown?.run != generation, !words.isEmpty { firstWordShown = (generation, now) }
            if ending != nil { settleWhenQuiet() }
        case .partial(let said):
            pending = said
            words = Self.merged(words, with: [committed, said].joined(separator: " "), at: now)
            // More words after the pause: the commit that takes them is still to come.
            quiet?.cancel()
            if firstWordShown?.run != generation, !words.isEmpty { firstWordShown = (generation, now) }
        // Nothing left to commit, while words were still changing: those would be lost, so the Mac hears the run.
        case .nothingToCommit: pending.trimmingCharacters(in: .whitespaces).isEmpty ? settle(committed) : fail()
        case .failed: fail()
        }
    }

    /// Settles on the committed words once nothing more came for `settleAfter`; a later commit or partial waits again.
    private func settleWhenQuiet() {
        quiet?.cancel()
        let (mine, after) = (generation, settleAfter)
        quiet = Task { [weak self] in
            try? await Task.sleep(for: after)
            guard !Task.isCancelled, let self, self.generation == mine else { return }
            self.settle(self.committed)
        }
    }

    private func fail() {
        hasFailed = true
        settle(nil)
        socket?.close(false)
    }
}
