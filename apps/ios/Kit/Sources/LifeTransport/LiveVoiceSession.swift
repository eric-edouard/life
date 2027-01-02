import Foundation
import LifeWire
import Observation

/// Audio error raised when opening the microphone for a live voice conversation.
public enum LiveVoiceAudioError: Error, Equatable, Sendable {
    case permissionDenied
    case endedBySystem
    case failed
}

/// Narrow audio boundary for a live voice conversation, mockable in unit tests and Debug replay.
@preconcurrency @MainActor
public protocol LiveVoiceAudio: AnyObject {
    /// Opens the microphone and prepares playback. `onPCM` receives 16 kHz mono Int16 LE chunks and an RMS level 0...1.
    /// `onEnded` fires if the system ends audio (phone call, unplugged headphones, lost lease).
    @preconcurrency func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws
    /// Schedules 24 kHz mono Int16 LE PCM for playback at `speed` (0.7...1.5), calling `onFinished` once played.
    @preconcurrency func play(pcm24k: Data, speed: Double, onFinished: @escaping @MainActor () -> Void)
    /// Drops all queued, unplayed sound at once (barge-in).
    func interruptPlayback()
    /// Closes the microphone immediately while letting already-scheduled playback finish (for `goodbye`).
    func stopCapture()
    /// Stops capture and playback and releases the audio session.
    func stop() async
}

/// State machine for one live voice conversation.
/// Owns pre-`ready` buffering, numbered serialized input posts (min 160 ms audio, 1 retry on lost reply),
/// 3 s empty keepalive posts while muted, barge-in, goodbye playback drain (10 s cap),
/// a lost connection taken up again by itself with the microphone still open (five minutes at most),
/// acoustic speaking detection for the level bars, late sound suppression, and quiet-stretch cleanup.
@preconcurrency @MainActor @Observable
public final class LiveVoiceSession {
    public enum Phase: Equatable, Sendable {
        case idle
        case starting
        case active
        /// The connection was lost: the microphone stays open and the conversation is asked for again.
        case reconnecting
        /// Microphone is closed after `ended(reason: .goodbye)`; waiting for queued playback to finish (max 10 s).
        case draining
        case ending
    }

    public enum Speaker: Equatable, Sendable {
        case idle
        case you
        case ai
    }

    public enum Problem: Equatable, Sendable {
        case micDenied
        case ended(String)
        /// It ended for want of something proven that he can settle.
        case needs(Step, message: String)
    }

    /// Where he settles it. Opening it changes nothing by itself, and the next conversation waits for his tap.
    public enum Step: Equatable, Sendable {
        case setup(LiveVoiceSetup)
        /// His computer refused this phone's pairing, or this phone holds none.
        case pair
    }

    /// Minimum 160 ms of 16 kHz mono 16-bit PCM = 16000 * 2 * 0.16 = 5120 bytes.
    public static let minAudioChunkBytes = 5_120
    /// Server wire limit per `POST /live-voice/input` PCM payload (`LIVE_VOICE_MAX_PCM_BYTES`).
    public static let maxAudioChunkBytes = 64 * 1024
    /// Keeps the newest 6 s (192 KiB) of sound not sent yet, so memory stays bounded while the computer can't be reached.
    public static let maxKeptBytes = 192_000
    /// RMS threshold (0...1) above which the owner's microphone counts as speaking for the level bars.
    public static let micNoiseFloor: Float = 0.035
    public static let connectionLostMessage = "The connection to your computer was lost."
    public static let microphoneBusyMessage = "The microphone is busy. Try again in a moment."

    public private(set) var phase: Phase = .idle
    /// Who owns the words currently shown in the bar (`heard` -> `.you`, `said` -> `.ai`).
    public private(set) var speaker: Speaker = .idle
    /// Who is acoustically speaking right now (for the level bars): `.ai` while sound is actually playing,
    /// `.you` while unmuted mic RMS is above `micNoiseFloor`, otherwise `.idle`. Always `.idle` while not connected.
    public var speaking: Speaker {
        if phase == .starting || phase == .reconnecting { return .idle }
        if pendingPlaybackCount > 0 { return .ai }
        if !isMuted, isMicAboveNoiseFloor { return .you }
        return .idle
    }
    /// The words the bar shows: none while reconnecting, so `restingWords` explains the open microphone.
    public var shownWords: String { phase == .reconnecting ? "" : words }
    /// What the bar says when it shows no words: it listens only once the voice is there to hear him.
    public var restingWords: String {
        if phase == .starting { return "Connecting" }
        if phase == .reconnecting { return "Reconnecting" }
        return isMuted ? "Muted" : "Listening"
    }
    public private(set) var words: String = ""
    public private(set) var level: Float = 0
    public private(set) var isMuted: Bool = false
    public private(set) var step: String?
    public var problem: Problem?

    /// The phone's microphone is this conversation's now; `hearing` says since when, and when before.
    public private(set) var isHearing = false
    @ObservationIgnored nonisolated public let hearing = LiveVoiceHearing()

    public var isOpen: Bool { isTalking || phase == .draining }
    /// He may talk and type, connected or not.
    private var isTalking: Bool { phase == .starting || phase == .active || phase == .reconnecting }

    /// Called whenever `asked` or `answered` arrives so the thread refreshes.
    @ObservationIgnored public var onThreadChanged: (@MainActor () -> Void)?
    /// Called on teardown/drain with any queued typed texts that were never sent, so the field can put them back.
    @ObservationIgnored public var onRestoreUnsentTexts: (@MainActor ([String]) -> Void)?

    private var pendingPlaybackCount: Int = 0
    private var isMicAboveNoiseFloor: Bool = false

    @ObservationIgnored private let muteHeartbeatInterval: Duration
    @ObservationIgnored private let goodbyeDrainCap: Duration
    @ObservationIgnored private let screenPollInterval: Duration
    @ObservationIgnored private let reconnectDelays: [Duration]
    @ObservationIgnored private let reconnectLimit: Duration
    @ObservationIgnored private var network: (any LiveVoiceNetwork)?
    @ObservationIgnored private var audio: (any LiveVoiceAudio)?
    @ObservationIgnored private var readScreen: (@MainActor () -> MainSessionScreen)?
    @ObservationIgnored private var onPlaybackChanged: (@MainActor (Bool) -> Void)?
    @ObservationIgnored private var isReportingPlayback = false

    @ObservationIgnored private var conversationID: String?
    @ObservationIgnored private var speed: Double = 1.0
    @ObservationIgnored private var nextSequence: Int = 1
    @ObservationIgnored private var pendingPCM = Data()
    @ObservationIgnored private var pendingTexts: [String] = []
    @ObservationIgnored private var needsKeepalive = false
    @ObservationIgnored private var isPosting = false
    /// The post on its way: sent again with its own number if the same conversation comes back.
    @ObservationIgnored private var unanswered: LiveVoiceInputRequest?
    /// Since when no post was answered over a lost connection, and how often it was asked for again.
    @ObservationIgnored private var lostAt: ContinuousClock.Instant?
    @ObservationIgnored private var reconnects = 0
    /// Which stream is the newest: a late event or end of an older one changes nothing.
    @ObservationIgnored private var streamAttempt = 0
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private var postTask: Task<Void, Never>?
    @ObservationIgnored private var muteTask: Task<Void, Never>?
    @ObservationIgnored private var screenTask: Task<Void, Never>?
    @ObservationIgnored private var drainTask: Task<Void, Never>?
    @ObservationIgnored private var cleanupTask: Task<Void, Never>?
    @ObservationIgnored private var drainMessage: String?
    @ObservationIgnored private var generation: Int = 0
    @ObservationIgnored private var playbackEpoch: Int = 0

    public init(
        muteHeartbeatInterval: Duration = .seconds(3),
        goodbyeDrainCap: Duration = .seconds(10),
        screenPollInterval: Duration = .seconds(1),
        reconnectDelays: [Duration] = [.seconds(1), .seconds(2), .seconds(4)],
        reconnectLimit: Duration = .seconds(300)
    ) {
        self.reconnectDelays = reconnectDelays
        self.reconnectLimit = reconnectLimit
        self.muteHeartbeatInterval = muteHeartbeatInterval
        self.goodbyeDrainCap = goodbyeDrainCap
        self.screenPollInterval = screenPollInterval
    }

    /// Starts a live voice conversation. Opens the microphone at the tap and buffers sound until `ready`.
    /// `readScreen`, when provided, is sent once `ready` arrives and again whenever it changes (checked every second).
    /// `onPlaybackChanged` is called only while Life's voice is actually playing (`true` / `false`) so the phone
    /// can reserve `.playback` quiet ranges without excluding the owner's own words from the pendant.
    @preconcurrency public func start(
        greets: Bool = false,
        network: any LiveVoiceNetwork,
        audio: any LiveVoiceAudio,
        readScreen: (@MainActor () -> MainSessionScreen)? = nil,
        onPlaybackChanged: (@MainActor (Bool) -> Void)? = nil
    ) {
        guard phase == .idle else { return }
        generation += 1
        playbackEpoch += 1
        let gen = generation
        problem = nil
        phase = .starting
        speaker = .idle
        words = ""
        level = 0
        isMuted = false
        step = nil
        pendingPlaybackCount = 0
        isMicAboveNoiseFloor = false
        isReportingPlayback = false
        drainMessage = nil
        conversationID = nil
        speed = 1.0
        nextSequence = 1
        pendingPCM = Data()
        pendingTexts = []
        needsKeepalive = false
        isPosting = false
        unanswered = nil
        lostAt = nil
        reconnects = 0
        self.network = network
        self.audio = audio
        self.readScreen = readScreen
        self.onPlaybackChanged = onPlaybackChanged

        let pendingCleanup = self.cleanupTask
        streamTask = Task { [weak self] in
            await pendingCleanup?.value
            guard let self, self.generation == gen else { return }
            do {
                try await audio.start(
                    onPCM: { [weak self] chunk, rms in
                        Task { @MainActor [weak self] in
                            self?.receiveMicPCM(chunk, level: rms, generation: gen)
                        }
                    },
                    onEnded: { [weak self] in
                        self?.end(sendToServer: true, byDevice: true, message: nil, generation: gen)
                    }
                )
            } catch let error as LiveVoiceAudioError where error == .permissionDenied {
                guard self.generation == gen else { return }
                self.teardown(generation: gen, notifyServer: false, problem: .micDenied)
                return
            } catch let error as LiveVoiceAudioError where error == .endedBySystem {
                guard self.generation == gen else { return }
                self.teardown(generation: gen, notifyServer: false, problem: nil)
                return
            } catch {
                guard self.generation == gen else { return }
                self.teardown(
                    generation: gen, notifyServer: false, problem: .ended(Self.microphoneBusyMessage))
                return
            }

            guard self.generation == gen else {
                await audio.stop()
                return
            }
            self.setHearing(true)
            self.openStream(greets: greets, after: .zero, generation: gen)
        }
    }

    // MARK: - Connection

    private func openStream(greets: Bool, after delay: Duration, generation gen: Int) {
        guard let network else { return }
        streamAttempt += 1
        let attempt = streamAttempt
        let resume = conversationID
        streamTask?.cancel()
        streamTask = Task { [weak self] in
            var failure: (any Error)?
            do {
                if delay > .zero { try await Task.sleep(for: delay) }
                try await network.stream(greets: greets, resume: resume) { [weak self] event in
                    guard let self, self.streamAttempt == attempt else { return }
                    self.handle(event, generation: gen)
                }
            } catch {
                failure = error
            }
            guard let self, self.streamAttempt == attempt else { return }
            self.connectionLost(failure, generation: gen)
        }
    }

    /// Takes the conversation up again by itself, unless it never began, this phone was signed out, or the limit passed.
    private func connectionLost(_ error: (any Error)?, generation gen: Int) {
        guard self.generation == gen, isTalking else { return }
        let now = ContinuousClock.now
        let since = lostAt ?? now
        let reason = error.map { MCPError.of($0) }
        if let reason, reason == .notPaired || reason == .unknownPhone {
            teardown(generation: gen, notifyServer: false, problem: .needs(.pair, message: reason.reason))
            return
        }
        guard phase != .starting, now - since < reconnectLimit else {
            teardown(generation: gen, notifyServer: false, problem: .ended(Self.connectionLostMessage))
            return
        }
        lostAt = since
        phase = .reconnecting
        postTask?.cancel()
        postTask = nil
        isPosting = false
        screenTask?.cancel()
        screenTask = nil
        step = nil
        isMicAboveNoiseFloor = false
        dropPlayback()
        level = 0
        let delay = reconnectDelays.isEmpty ? .zero : reconnectDelays[min(reconnects, reconnectDelays.count - 1)]
        reconnects += 1
        openStream(greets: false, after: delay, generation: gen)
    }

    private func dropPlayback() {
        playbackEpoch += 1
        pendingPlaybackCount = 0
        syncPlaybackQuiet()
        audio?.interruptPlayback()
    }

    /// Toggles microphone mute. While muted, no PCM is sent and an empty input post runs every 3 s.
    public func toggleMute() {
        guard isTalking else { return }
        isMuted.toggle()
        if isMuted {
            pendingPCM.removeAll(keepingCapacity: true)
            isMicAboveNoiseFloor = false
            if pendingPlaybackCount == 0 { level = 0 }
            startMuteHeartbeat()
        } else {
            muteTask?.cancel()
            muteTask = nil
        }
    }

    /// Sends typed words into the active conversation (`POST /live-voice/input` with `text`).
    /// Returns `false` when the conversation is draining or not accepting input so the caller sends the ordinary way.
    @discardableResult
    public func sendText(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isTalking, !trimmed.isEmpty else { return false }
        pendingTexts.append(trimmed)
        flushNextPost()
        return true
    }

    /// Ends the conversation immediately, stopping sound and notifying the server.
    public func end() {
        end(sendToServer: phase != .draining, message: nil, generation: generation)
    }

    public func dismissProblem() {
        problem = nil
    }

    /// The computer has a voice ready (`GET /live-voice`), read after `seen` was shown: what it lacked is there. A refused
    /// key still counts as one, so only another company's voice settles that.
    public func settle(_ seen: Problem?, by info: LiveVoiceInfo?) {
        guard let info, problem == seen, case .needs(.setup(let setup), _) = problem else { return }
        if setup.need != .refusedKey || (setup.provider != nil && setup.provider != info.id) { problem = nil }
    }

    /// `provider` took a new key.
    public func keyTaken(by provider: String) {
        guard case .needs(.setup(let setup), _) = problem, setup.need != .off else { return }
        if setup.provider == nil || setup.provider == provider { problem = nil }
    }

    // MARK: - Event handling

    private func handle(_ event: LiveVoiceEvent, generation gen: Int) {
        guard self.generation == gen, isTalking else { return }
        switch event {
        case .ready(let conversation, let speed):
            if conversation != conversationID { startNumbering() }
            self.conversationID = conversation
            self.speed = min(max(speed, 0.7), 1.5)
            self.phase = .active
            flushNextPost()
            startScreenSender(conversation: conversation, generation: gen)
        case .alive:
            break
        case .heard(let text):
            speaker = .you
            words = text
        case .said(let text):
            speaker = .ai
            words = text
        case .sound(let pcm):
            guard phase == .active, !pcm.isEmpty else { return }
            let epoch = playbackEpoch
            pendingPlaybackCount += 1
            syncPlaybackQuiet()
            level = Self.pcmLevel(pcm)
            audio?.play(pcm24k: pcm, speed: speed) { [weak self] in
                self?.playbackChunkFinished(generation: gen, epoch: epoch)
            }
        case .interrupted:
            dropPlayback()
            if !isMicAboveNoiseFloor { level = 0 }
        case .asked:
            onThreadChanged?()
        case .step(_, let text):
            step = text
        case .answered:
            step = nil
            onThreadChanged?()
        case .ended(let reason, let message, let setup):
            let trimmed = message?.trimmingCharacters(in: .whitespacesAndNewlines)
            let visible = (trimmed?.isEmpty == false) ? trimmed : nil
            if reason == .goodbye, pendingPlaybackCount > 0 {
                beginGoodbyeDrain(message: visible, generation: gen)
            } else if setup?.need == .unpaired, visible != nil {
                // In this device's own words, the ones a refused post shows.
                teardown(
                    generation: gen, notifyServer: false,
                    problem: .needs(.pair, message: MCPError.unknownPhone.reason))
            } else if let setup, let visible {
                teardown(generation: gen, notifyServer: false, problem: .needs(.setup(setup), message: visible))
            } else {
                end(sendToServer: false, message: visible, generation: gen)
            }
        case .unknown:
            break
        }
    }

    private func playbackChunkFinished(generation gen: Int, epoch: Int) {
        guard self.generation == gen, self.playbackEpoch == epoch else { return }
        pendingPlaybackCount = max(0, pendingPlaybackCount - 1)
        syncPlaybackQuiet()
        if pendingPlaybackCount == 0 {
            if !isMicAboveNoiseFloor { level = 0 }
            if phase == .draining {
                let message = drainMessage
                drainMessage = nil
                end(sendToServer: false, message: message, generation: gen)
            }
        }
    }

    private func setHearing(_ isOn: Bool) {
        guard isOn != isHearing else { return }
        isHearing = isOn
        if isOn { hearing.opened(at: .now) } else { hearing.closed(at: .now) }
    }

    private func syncPlaybackQuiet() {
        let active = pendingPlaybackCount > 0
        guard active != isReportingPlayback else { return }
        isReportingPlayback = active
        onPlaybackChanged?(active)
    }

    /// A new conversation counts its posts from 1. Words the last one may have had go back to the field, never sent twice.
    private func startNumbering() {
        nextSequence = 1
        let text = unanswered?.text
        unanswered = nil
        if let text { onRestoreUnsentTexts?([text]) }
    }

    private func beginGoodbyeDrain(message: String?, generation gen: Int) {
        guard self.generation == gen, isTalking else { return }
        phase = .draining
        drainMessage = message
        isMicAboveNoiseFloor = false
        pendingPCM.removeAll(keepingCapacity: false)
        let unsent = pendingTexts
        pendingTexts.removeAll(keepingCapacity: false)
        postTask?.cancel()
        postTask = nil
        muteTask?.cancel()
        muteTask = nil
        screenTask?.cancel()
        screenTask = nil
        audio?.stopCapture()
        setHearing(false)
        if !unsent.isEmpty {
            onRestoreUnsentTexts?(unsent)
        }

        let cap = goodbyeDrainCap
        drainTask?.cancel()
        drainTask = Task { [weak self] in
            do { try await Task.sleep(for: cap) } catch { return }
            guard let self, self.generation == gen, self.phase == .draining else { return }
            let msg = self.drainMessage
            self.drainMessage = nil
            self.end(sendToServer: false, message: msg, generation: gen)
        }
    }

    // MARK: - Audio input & serialized posting

    private func receiveMicPCM(_ chunk: Data, level rms: Float, generation gen: Int) {
        guard self.generation == gen, isTalking, !isMuted, !chunk.isEmpty else { return }
        // While Life's sound plays, mic echo over the noise floor never turns the bars to him.
        if pendingPlaybackCount > 0 || phase == .reconnecting {
            isMicAboveNoiseFloor = false
        } else {
            isMicAboveNoiseFloor = rms > Self.micNoiseFloor
            level = isMicAboveNoiseFloor ? rms : 0
        }
        pendingPCM.append(chunk)
        if pendingPCM.count > Self.maxKeptBytes {
            pendingPCM.removeFirst(pendingPCM.count - Self.maxKeptBytes)
        }
        flushNextPost()
    }

    private func startMuteHeartbeat() {
        muteTask?.cancel()
        let gen = generation
        let interval = muteHeartbeatInterval
        muteTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: interval) } catch { return }
                guard let self, self.generation == gen, self.isTalking, self.isMuted else { return }
                self.needsKeepalive = true
                self.flushNextPost()
            }
        }
    }

    private func flushNextPost() {
        guard !isPosting, phase == .active, let conversationID, let network else { return }

        let request: LiveVoiceInputRequest
        if let unanswered {
            request = unanswered
        } else if !pendingTexts.isEmpty {
            let text = pendingTexts.removeFirst()
            let seq = nextSequence
            nextSequence += 1
            request = LiveVoiceInputRequest(conversation: conversationID, n: seq, pcm: nil, text: text)
        } else if !isMuted, pendingPCM.count >= Self.minAudioChunkBytes {
            let take = min(pendingPCM.count, Self.maxAudioChunkBytes)
            let chunk = Data(pendingPCM.prefix(take))
            pendingPCM.removeFirst(take)
            let seq = nextSequence
            nextSequence += 1
            request = LiveVoiceInputRequest(
                conversation: conversationID, n: seq, pcm: chunk.base64EncodedString(), text: nil)
        } else if needsKeepalive {
            needsKeepalive = false
            let seq = nextSequence
            nextSequence += 1
            request = LiveVoiceInputRequest(conversation: conversationID, n: seq, pcm: nil, text: nil)
        } else {
            return
        }

        isPosting = true
        unanswered = request
        let gen = generation
        postTask = Task { [weak self] in
            guard let self else { return }
            let outcome = await self.sendWithSingleRetry(request, via: network, generation: gen)
            guard self.generation == gen, !Task.isCancelled else { return }
            self.isPosting = false
            switch outcome {
            case .ok:
                self.unanswered = nil
                self.lostAt = nil
                self.reconnects = 0
                self.flushNextPost()
            case .ended:
                // 409: this conversation is over and took none of it. The computer knows whether he ended it or its voice was
                // lost: asked to take it up again, it says so or starts another.
                self.unanswered = nil
                if let text = request.text {
                    self.pendingTexts.insert(text, at: 0)
                }
                self.connectionLost(nil, generation: gen)
            case .lost(let error):
                self.connectionLost(error, generation: gen)
            case .failed:
                self.end(sendToServer: false, message: Self.connectionLostMessage, generation: gen)
            }
        }
    }

    private enum PostOutcome {
        case ok, ended, failed
        /// It never got its answer for want of a connection, or of a pairing.
        case lost(MCPError)
    }

    private func sendWithSingleRetry(
        _ request: LiveVoiceInputRequest, via network: any LiveVoiceNetwork, generation gen: Int
    ) async -> PostOutcome {
        for attempt in 0..<2 {
            guard self.generation == gen, !Task.isCancelled else { return .ended }
            do {
                let status = try await network.sendInput(request)
                return status == .ended ? .ended : .ok
            } catch {
                if attempt == 0 { continue }
                switch MCPError.of(error) {
                case .unreachable, .offline, .streamDropped, .timedOut, .notPaired, .unknownPhone:
                    return .lost(MCPError.of(error))
                default: return .failed
                }
            }
        }
        return .failed
    }

    // MARK: - Screen context

    /// Sends the current screen once on `ready`, then checks every `screenPollInterval` and sends only when it differs
    /// from the last accepted one. Sequential so two posts never overlap; 404/409 stops for this conversation; any other
    /// error is silent and retried on the next look without disturbing audio, mute, or the input queue.
    private func startScreenSender(conversation: String, generation gen: Int) {
        screenTask?.cancel()
        guard let readScreen, let network else { return }
        let interval = screenPollInterval
        screenTask = Task { [weak self] in
            var lastAccepted: MainSessionScreen?
            while !Task.isCancelled {
                guard let self, self.generation == gen, self.phase == .active else { return }
                let current = readScreen()
                if current != lastAccepted {
                    do {
                        let status = try await network.sendScreen(
                            LiveVoiceScreenRequest(conversation: conversation, screen: current))
                        guard self.generation == gen, self.phase == .active, !Task.isCancelled else { return }
                        switch status {
                        case .sent:
                            lastAccepted = current
                        case .unsupported, .ended:
                            return
                        }
                    } catch {
                        // Silent: keep `lastAccepted` unchanged so the next look tries again.
                        guard self.generation == gen, self.phase == .active, !Task.isCancelled else { return }
                    }
                }
                do { try await Task.sleep(for: interval) } catch { return }
            }
        }
    }

    // MARK: - Teardown

    private func end(sendToServer: Bool, byDevice: Bool = false, message: String?, generation gen: Int) {
        guard self.generation == gen, phase != .idle, phase != .ending else { return }
        let problem: Problem? = message.map { .ended($0) }
        teardown(generation: gen, notifyServer: sendToServer, byDevice: byDevice, problem: problem)
    }

    /// Synchronously closes the bar and silences playback immediately, then serializes `audio.stop()` and
    /// `network.end(...)` on `cleanupTask` so a rapid End -> Start waits for the previous audio stop without
    /// ignoring the tap.
    private func teardown(
        generation gen: Int, notifyServer: Bool, byDevice: Bool = false, problem: Problem?
    ) {
        guard self.generation == gen else { return }
        generation += 1
        playbackEpoch += 1
        streamTask?.cancel()
        streamTask = nil
        postTask?.cancel()
        postTask = nil
        muteTask?.cancel()
        muteTask = nil
        screenTask?.cancel()
        screenTask = nil
        drainTask?.cancel()
        drainTask = nil
        drainMessage = nil

        let conv = conversationID
        let net = network
        let aud = audio
        let notifyPlayback = onPlaybackChanged
        var unsent = pendingTexts
        // Lost on the way and never answered: his again, rather than gone.
        if phase == .reconnecting, let text = unanswered?.text { unsent.insert(text, at: 0) }

        unanswered = nil
        conversationID = nil
        network = nil
        audio = nil
        readScreen = nil
        onPlaybackChanged = nil
        pendingPCM = Data()
        pendingTexts = []
        needsKeepalive = false
        isPosting = false
        pendingPlaybackCount = 0
        if isReportingPlayback {
            isReportingPlayback = false
            notifyPlayback?(false)
        }
        isMicAboveNoiseFloor = false
        setHearing(false)
        phase = .idle
        speaker = .idle
        words = ""
        level = 0
        isMuted = false
        step = nil
        if let problem { self.problem = problem }
        if !unsent.isEmpty {
            onRestoreUnsentTexts?(unsent)
        }
        // Drop any playing sound on the main actor immediately while async engine/lease teardown runs.
        aud?.interruptPlayback()

        let previousCleanup = cleanupTask
        cleanupTask = Task {
            await previousCleanup?.value
            await aud?.stop()
            if notifyServer, let conv, let net {
                await net.end(conversation: conv, byDevice: byDevice)
            }
        }
    }

    /// Computes a normalized RMS level (0...1) from signed 16-bit little-endian PCM bytes.
    nonisolated public static func pcmLevel(_ pcm: Data) -> Float {
        let sampleCount = pcm.count / 2
        guard sampleCount > 0 else { return 0 }
        var sumSquares: Double = 0
        pcm.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            let count = min(sampleCount, samples.count)
            for i in 0..<count {
                let s = Double(Int16(littleEndian: samples[i])) / 32768.0
                sumSquares += s * s
            }
        }
        let rms = sqrt(sumSquares / Double(sampleCount))
        return Float(min(max(rms * 4.5, 0), 1))
    }
}
