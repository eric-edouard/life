import Foundation
import LifeThreadState
import LifeTransport
import LifeWire
import Synchronization
import Testing
import Wire

/// Fake network & audio drivers for `LiveVoiceSession` unit tests.
@MainActor
private final class FakeLiveVoiceNetwork: LiveVoiceNetwork {
    private var eventStreamContinuation: AsyncStream<LiveVoiceEvent>.Continuation?

    var sentInputs: [LiveVoiceInputRequest] = []
    var sentScreens: [LiveVoiceScreenRequest] = []
    var endedConversations: [String] = []
    var endedByDevice: [String] = []
    var failFirstInputForSequence: Set<Int> = []
    var failAllInputsForSequence: Set<Int> = []
    var returnEndedOnSequence: Int?
    var screenOutcome: (@MainActor (LiveVoiceScreenRequest) async throws -> LiveVoiceScreenStatus)?
    /// Emitted before a stream was open to carry them.
    private var early: [LiveVoiceEvent] = []
    var greetsReceived: Bool?
    /// What each stream asked to take up again, in order.
    var resumes: [String?] = []
    /// Thrown by every stream opened from now on.
    var streamFailure: (any Error)?

    func emit(_ event: LiveVoiceEvent) {
        if let eventStreamContinuation { eventStreamContinuation.yield(event) } else { early.append(event) }
    }

    func finishStream() {
        eventStreamContinuation?.finish()
    }

    func stream(
        greets: Bool,
        resume: String?,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        greetsReceived = greets
        resumes.append(resume)
        if let streamFailure { throw streamFailure }
        let (eventStream, continuation) = AsyncStream<LiveVoiceEvent>.makeStream()
        eventStreamContinuation = continuation
        let queued = early
        early = []
        for event in queued {
            try Task.checkCancellation()
            receive(event)
        }
        try Task.checkCancellation()
        try await withTaskCancellationHandler {
            for await event in eventStream {
                try Task.checkCancellation()
                receive(event)
            }
        } onCancel: {
            continuation.finish()
        }
    }

    func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus {
        sentInputs.append(input)
        if failAllInputsForSequence.contains(input.n) || failFirstInputForSequence.remove(input.n) != nil {
            throw URLError(.networkConnectionLost)
        }
        return returnEndedOnSequence == input.n ? .ended : .taken
    }

    func sendScreen(_ screen: LiveVoiceScreenRequest) async throws -> LiveVoiceScreenStatus {
        sentScreens.append(screen)
        if let screenOutcome {
            return try await screenOutcome(screen)
        }
        return .sent
    }

    func end(conversation: String, byDevice: Bool) async {
        endedConversations.append(conversation)
        if byDevice { endedByDevice.append(conversation) }
    }
}

@MainActor
private final class FakeLiveVoiceAudio: LiveVoiceAudio {
    var shouldDenyPermission = false
    var shouldEndBySystemOnStart = false
    var shouldFailStart = false
    var suspendStart = false
    var suspendStop = false
    var startEntered = false
    var started = false
    var captureStopped = false
    var stopped = false
    var stopCount = 0
    var stoppedAfterStart = false
    var eventsLog: [String] = []
    var playedChunks: [(pcm: Data, speed: Double)] = []
    var pendingCompletions: [@MainActor () -> Void] = []
    var interruptCount = 0

    private var startResume: CheckedContinuation<Void, Never>?
    private var stopResume: CheckedContinuation<Void, Never>?
    private var onPCM: (@Sendable (Data, Float) -> Void)?
    private var onEnded: (@MainActor () -> Void)?

    func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws {
        startEntered = true
        eventsLog.append("start.begin")
        if suspendStart {
            await withCheckedContinuation { cont in
                startResume = cont
            }
        }
        if shouldDenyPermission { throw LiveVoiceAudioError.permissionDenied }
        if shouldEndBySystemOnStart { throw LiveVoiceAudioError.endedBySystem }
        if shouldFailStart { throw LiveVoiceAudioError.failed }
        started = true
        eventsLog.append("start.end")
        self.onPCM = onPCM
        self.onEnded = onEnded
    }

    func resumeStart() {
        let cont = startResume
        startResume = nil
        cont?.resume()
    }

    func resumeStop() {
        let cont = stopResume
        stopResume = nil
        cont?.resume()
    }

    func pushMic(bytes: Int, level: Float = 0.4) {
        onPCM?(Data(repeating: 0x10, count: bytes), level)
    }

    func triggerSystemEnd() {
        onEnded?()
    }

    func play(pcm24k: Data, speed: Double, onFinished: @escaping @MainActor () -> Void) {
        playedChunks.append((pcm24k, speed))
        pendingCompletions.append(onFinished)
    }

    func finishAllPlayback() {
        let completions = pendingCompletions
        pendingCompletions.removeAll()
        for done in completions { done() }
    }

    func interruptPlayback() {
        interruptCount += 1
        pendingCompletions.removeAll()
    }

    func stopCapture() {
        captureStopped = true
    }

    func stop() async {
        eventsLog.append("stop.begin")
        if suspendStop {
            await withCheckedContinuation { cont in
                stopResume = cont
            }
        }
        stopped = true
        stopCount += 1
        if started { stoppedAfterStart = true }
        pendingCompletions.removeAll()
        eventsLog.append("stop.end")
    }
}

@MainActor
private final class Mutable<Value> {
    var value: Value
    init(_ value: Value) { self.value = value }
}

@MainActor
private func waitUntil(
    timeout: Duration = .seconds(10), _ predicate: @MainActor () -> Bool
) async {
    if predicate() { return }
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(10))
        if predicate() { return }
    }
}

@Suite("LiveVoiceSession")
struct LiveVoiceSessionTests {
    @Test("full recorded script: pre-ready buffer, every wire kind, barge-in, mute, lost post retry, late sound")
    @MainActor
    func recordedScriptCoversEveryWireKind() async throws {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(muteHeartbeatInterval: .milliseconds(60))

        var threadRefreshes = 0
        var playbackEvents: [Bool] = []
        session.onThreadChanged = { threadRefreshes += 1 }

        // Fail the first attempt of n=1 so we prove retry of the exact same `n`.
        network.failFirstInputForSequence.insert(1)

        session.start(
            greets: true,
            network: network,
            audio: audio,
            onPlaybackChanged: { playbackEvents.append($0) }
        )

        await waitUntil { audio.started }
        // No quiet range opened before Life's voice plays (pendant keeps his own words).
        #expect(playbackEvents.isEmpty)
        #expect(session.phase == .starting)

        // Mic opens at tap and buffers sound BEFORE `ready` arrives.
        audio.pushMic(bytes: LiveVoiceSession.minAudioChunkBytes, level: 0.5)
        try await Task.sleep(for: .milliseconds(30))
        #expect(network.sentInputs.isEmpty)

        // `ready` flushes buffered sound with n=1 (and retries n=1 once on lost reply).
        network.emit(.ready(conversation: "lv_1", speed: 1.15))
        await waitUntil { network.sentInputs.count >= 2 }
        #expect(session.phase == .active)
        #expect(network.greetsReceived == true)
        #expect(network.sentInputs[0].n == 1)
        #expect(network.sentInputs[1].n == 1)
        #expect(network.sentInputs[1].pcm != nil)

        // `alive` keeps session healthy.
        network.emit(.alive)
        #expect(session.phase == .active)

        // `heard` updates words as user.
        network.emit(.heard(text: "Did Nora answer about dinner?"))
        await waitUntil { session.words == "Did Nora answer about dinner?" }
        #expect(session.speaker == .you)

        // `asked` refreshes thread.
        network.emit(.asked(ask: 1, words: "Did Nora answer about dinner?"))
        await waitUntil { threadRefreshes == 1 }

        // `step` sets step text.
        network.emit(.step(ask: 1, text: "Reading your messages"))
        await waitUntil { session.step == "Reading your messages" }

        // `said` + `sound` plays 24 kHz PCM at session speed.
        network.emit(.said(text: "Let me look."))
        network.emit(.sound(pcm: Data([0x01, 0x02, 0x03, 0x04])))
        await waitUntil { audio.playedChunks.count == 1 }
        #expect(session.speaker == .ai)
        #expect(session.speaking == .ai)
        #expect(audio.playedChunks[0].speed == 1.15)

        // Barge-in (`interrupted`) drops unplayed sound immediately.
        network.emit(.interrupted)
        await waitUntil { audio.interruptCount == 1 }
        #expect(session.speaking != .ai)

        // `answered` clears step and refreshes thread again.
        network.emit(.answered(ask: 1))
        await waitUntil { threadRefreshes == 2 }
        #expect(session.step == nil)

        // Typed text sends as `text` input with next `n`.
        session.sendText("Nguyen, with a y")
        await waitUntil { network.sentInputs.contains(where: { $0.text == "Nguyen, with a y" }) }
        let textPost = try #require(network.sentInputs.first(where: { $0.text == "Nguyen, with a y" }))
        #expect(textPost.n == 2)
        #expect(textPost.pcm == nil)

        // Mute suppresses PCM and emits empty keepalive posts.
        session.toggleMute()
        #expect(session.isMuted)
        let countBeforeMuteMic = network.sentInputs.count
        audio.pushMic(bytes: LiveVoiceSession.minAudioChunkBytes * 2, level: 0.8)
        await waitUntil { network.sentInputs.count > countBeforeMuteMic }
        let keepalive = try #require(network.sentInputs.last)
        #expect(keepalive.pcm == nil)
        #expect(keepalive.text == nil)

        // End stops audio, notifies server, and ignores late sound.
        session.end()
        await waitUntil {
            session.phase == .idle && audio.stopped && network.endedConversations == ["lv_1"]
        }
        #expect(audio.stopped)
        #expect(playbackEvents == [true, false])
        #expect(network.endedConversations == ["lv_1"])
        #expect(network.endedByDevice.isEmpty)
        #expect(session.problem == nil)

        let playedBeforeLate = audio.playedChunks.count
        network.emit(.sound(pcm: Data([0x10, 0x20])))
        try await Task.sleep(for: .milliseconds(30))
        #expect(audio.playedChunks.count == playedBeforeLate)
        network.finishStream()
    }

    @Test("the bar says Connecting, its level bars at rest, until the voice is ready to hear him")
    @MainActor
    func listensOnlyOnceReady() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession()

        session.start(greets: false, network: network, audio: audio)
        #expect(session.restingWords == "Connecting")
        await waitUntil { audio.started }
        audio.pushMic(bytes: 640, level: 0.25)
        await waitUntil { session.level > 0 }
        #expect(session.restingWords == "Connecting")
        #expect(session.speaking == .idle)

        network.emit(.ready(conversation: "lv_ready", speed: 1.0))
        await waitUntil { session.phase == .active }
        #expect(session.restingWords == "Listening")
        #expect(session.speaking == .you)
        session.toggleMute()
        #expect(session.restingWords == "Muted")
        session.end()
    }

    @Test("speaking for level bars tracks actual playback and mic noise floor, never line arrival alone")
    @MainActor
    func speakingTracksAudioNotLines() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession()

        session.start(greets: false, network: network, audio: audio)
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_lvl", speed: 1.0))
        await waitUntil { session.phase == .active }

        // Text lines alone never move the level bars.
        network.emit(.heard(text: "Hello"))
        await waitUntil { session.words == "Hello" }
        #expect(session.speaker == .you)
        #expect(session.speaking == .idle)

        network.emit(.said(text: "Hi there"))
        await waitUntil { session.words == "Hi there" }
        #expect(session.speaker == .ai)
        #expect(session.speaking == .idle)

        // Quiet mic below noise floor stays idle.
        audio.pushMic(bytes: 640, level: 0.01)
        try? await Task.sleep(for: .milliseconds(20))
        #expect(session.speaking == .idle)

        // Mic above noise floor marks `.you`, and mute clears it immediately.
        audio.pushMic(bytes: 640, level: 0.25)
        await waitUntil { session.speaking == .you }
        #expect(session.speaking == .you)

        session.toggleMute()
        #expect(session.speaking == .idle)
        session.toggleMute()

        // Playing AI sound marks `.ai`, ignores mic echo above noise floor, and finishing playback returns to `.idle`.
        network.emit(.sound(pcm: Data([0x10, 0x20, 0x30, 0x40])))
        await waitUntil { session.speaking == .ai }
        audio.pushMic(bytes: 640, level: 0.6)
        try? await Task.sleep(for: .milliseconds(20))
        #expect(session.speaking == .ai)
        audio.finishAllPlayback()
        #expect(session.speaking == .idle)

        session.end()
        await waitUntil { session.phase == .idle }
        network.finishStream()
    }

    @Test("goodbye closes mic at once and lets queued sound finish playing before closing bar")
    @MainActor
    func goodbyeDrainsQueuedPlayback() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(goodbyeDrainCap: .seconds(10))
        var playbackEvents: [Bool] = []

        session.start(
            greets: false, network: network, audio: audio,
            onPlaybackChanged: { playbackEvents.append($0) })
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_bye", speed: 1.0))
        await waitUntil { session.phase == .active }

        network.emit(.sound(pcm: Data([0x01, 0x02, 0x03, 0x04])))
        await waitUntil { audio.playedChunks.count == 1 }
        #expect(playbackEvents == [true])

        // Goodbye closes mic at once, but keeps bar open and playback quiet range active while sound plays.
        network.emit(.ended(reason: .goodbye, message: nil))
        await waitUntil { session.phase == .draining }
        #expect(session.isOpen)
        #expect(audio.captureStopped)
        #expect(!audio.stopped)
        #expect(playbackEvents == [true])

        // Once the queued sound finishes playing, playback quiet closes and the bar closes cleanly.
        audio.finishAllPlayback()
        await waitUntil { session.phase == .idle }
        #expect(audio.stopped)
        #expect(playbackEvents == [true, false])
        #expect(session.problem == nil)
        network.finishStream()
    }

    @Test("goodbye drain stops at cap when playback stalls; user End stops immediately")
    @MainActor
    func goodbyeDrainCapAndManualEnd() async {
        // 1. Cap closes bar even if playback never completes.
        let network1 = FakeLiveVoiceNetwork()
        let audio1 = FakeLiveVoiceAudio()
        let session1 = LiveVoiceSession(goodbyeDrainCap: .milliseconds(50))

        session1.start(greets: false, network: network1, audio: audio1)
        await waitUntil { audio1.started }
        network1.emit(.ready(conversation: "lv_cap", speed: 1.0))
        await waitUntil { session1.phase == .active }
        network1.emit(.sound(pcm: Data([0x01, 0x02])))
        await waitUntil { audio1.playedChunks.count == 1 }
        network1.emit(.ended(reason: .goodbye, message: nil))
        await waitUntil { session1.phase == .idle }
        #expect(audio1.stopped)
        network1.finishStream()

        // 2. Non-goodbye reason (e.g. provider) stops sound immediately without draining.
        let network2 = FakeLiveVoiceNetwork()
        let audio2 = FakeLiveVoiceAudio()
        let session2 = LiveVoiceSession(goodbyeDrainCap: .seconds(10))

        session2.start(greets: false, network: network2, audio: audio2)
        await waitUntil { audio2.started }
        network2.emit(.ready(conversation: "lv_fail", speed: 1.0))
        await waitUntil { session2.phase == .active }
        network2.emit(.sound(pcm: Data([0x01, 0x02])))
        await waitUntil { audio2.playedChunks.count == 1 }
        network2.emit(.ended(reason: .provider, message: "Voice service stopped responding."))
        await waitUntil { session2.phase == .idle }
        #expect(audio2.stopped)
        #expect(session2.problem == .ended("Voice service stopped responding."))
        network2.finishStream()
    }

    @Test("25 s of silence (simulated keepalives) keeps the conversation alive")
    @MainActor
    func silenceKeepsConversationAlive() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(muteHeartbeatInterval: .milliseconds(25))

        session.start(greets: false, network: network, audio: audio)
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_quiet", speed: 1.0))
        await waitUntil { session.phase == .active }

        session.toggleMute()
        for _ in 0..<5 {
            network.emit(.alive)
        }
        await waitUntil { network.sentInputs.count >= 3 }
        #expect(session.phase == .active)
        #expect(network.sentInputs.allSatisfy { $0.pcm == nil && $0.text == nil })

        session.end()
        await waitUntil { session.phase == .idle }
        network.finishStream()
    }

    @Test("microphone refusal sets micDenied and never opens playback quiet range")
    @MainActor
    func micPermissionDenied() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        audio.shouldDenyPermission = true
        let session = LiveVoiceSession()
        var playbackEvents: [Bool] = []

        session.start(
            greets: false,
            network: network,
            audio: audio,
            onPlaybackChanged: { playbackEvents.append($0) }
        )

        await waitUntil { session.phase == .idle && session.problem == .micDenied }
        #expect(session.problem == .micDenied)
        #expect(playbackEvents.isEmpty)
        network.finishStream()
    }

    @Test("wire event decoding skips unknown kinds and decodes all known kinds")
    func wireEventDecoding() throws {
        let lines = [
            #"{"kind":"ready","conversation":"lv_1","speed":1.15}"#,
            #"{"kind":"alive"}"#,
            #"{"kind":"heard","text":"Hi"}"#,
            #"{"kind":"said","text":"Hello"}"#,
            #"{"kind":"sound","pcm":"AAA="}"#,
            #"{"kind":"interrupted"}"#,
            #"{"kind":"asked","ask":1,"words":"Hi"}"#,
            #"{"kind":"step","ask":1,"text":"Checking"}"#,
            #"{"kind":"answered","ask":1}"#,
            #"{"kind":"ended","reason":"goodbye"}"#,
            #"{"kind":"future_kind","foo":1}"#,
        ]
        let decoded = try lines.map { try JSONDecoder().decode(LiveVoiceEvent.self, from: Data($0.utf8)) }
        #expect(decoded[0] == .ready(conversation: "lv_1", speed: 1.15))
        #expect(decoded[1] == .alive)
        #expect(decoded[2] == .heard(text: "Hi"))
        #expect(decoded[3] == .said(text: "Hello"))
        #expect(decoded[4] == .sound(pcm: Data([0, 0])))
        #expect(decoded[5] == .interrupted)
        #expect(decoded[6] == .asked(ask: 1, words: "Hi"))
        #expect(decoded[7] == .step(ask: 1, text: "Checking"))
        #expect(decoded[8] == .answered(ask: 1))
        #expect(decoded[9] == .ended(reason: .goodbye, message: nil))
        #expect(decoded[10] == .unknown)
    }

    @Test("never a silent failure: stream closed without ended, busy mic, and silent system end")
    @MainActor
    func neverSilentFailure() async {
        // 1. Stream closes with no `ended` and never comes back -> connection lost message once the limit passes.
        let net1 = FakeLiveVoiceNetwork()
        let aud1 = FakeLiveVoiceAudio()
        let s1 = LiveVoiceSession(reconnectDelays: [.milliseconds(5)], reconnectLimit: .milliseconds(60))
        s1.start(greets: false, network: net1, audio: aud1)
        await waitUntil { aud1.started }
        net1.emit(.ready(conversation: "lv_drop", speed: 1.0))
        await waitUntil { s1.phase == .active }
        net1.streamFailure = URLError(.cannotConnectToHost)
        net1.finishStream()
        await waitUntil { s1.phase == .reconnecting }
        #expect(s1.problem == nil)
        await waitUntil { s1.phase == .idle }
        // It tried again at least once; how many tries fit in the limit depends on how busy the machine is.
        #expect(net1.resumes.count > 1)
        #expect(s1.problem == .ended(LiveVoiceSession.connectionLostMessage))

        // 2. Mic fails to start (busy) -> microphone busy message.
        let net2 = FakeLiveVoiceNetwork()
        let aud2 = FakeLiveVoiceAudio()
        aud2.shouldFailStart = true
        let s2 = LiveVoiceSession()
        s2.start(greets: false, network: net2, audio: aud2)
        await waitUntil { s2.phase == .idle && s2.problem != nil }
        #expect(s2.problem == .ended(LiveVoiceSession.microphoneBusyMessage))
        net2.finishStream()

        // 3. System end (phone call / unplugged headset) -> closes without notice.
        let net3 = FakeLiveVoiceNetwork()
        let aud3 = FakeLiveVoiceAudio()
        let s3 = LiveVoiceSession()
        s3.start(greets: false, network: net3, audio: aud3)
        await waitUntil { aud3.started }
        net3.emit(.ready(conversation: "lv_call", speed: 1.0))
        await waitUntil { s3.phase == .active }
        aud3.triggerSystemEnd()
        await waitUntil { s3.phase == .idle }
        #expect(s3.problem == nil)
        await waitUntil { net3.endedByDevice == ["lv_call"] }
        #expect(net3.endedByDevice == ["lv_call"])
        net3.finishStream()
    }

    @Test("a lost connection comes back to the same conversation: microphone open, sound capped, the lost post again")
    @MainActor
    func reconnectsToTheSameConversation() async throws {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(screenPollInterval: .milliseconds(5), reconnectDelays: [.milliseconds(40)])
        var restored: [[String]] = []
        session.onRestoreUnsentTexts = { restored.append($0) }
        var title = 0
        session.start(
            greets: true, network: network, audio: audio,
            readScreen: {
                title += 1
                return MainSessionScreen(title: "\(title)")
            })
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_a", speed: 1.0))
        await waitUntil { session.phase == .active }
        network.emit(.said(text: "Half an ans"))
        network.emit(.sound(pcm: Data([1, 2])))
        await waitUntil { session.speaking == .ai }

        // One post reaches nobody: the connection is gone, and what he says meanwhile is kept, bounded.
        network.failAllInputsForSequence = [1]
        #expect(session.sendText("Call Nora"))
        await waitUntil { session.phase == .reconnecting }
        #expect(session.isOpen && session.isHearing && !audio.stopped)
        #expect(session.shownWords.isEmpty)
        #expect(session.restingWords == "Reconnecting")
        #expect(session.speaking == .idle)
        #expect(audio.interruptCount == 1)
        let screens = network.sentScreens.count
        let posts = network.sentInputs.count
        for _ in 0..<5 { audio.pushMic(bytes: LiveVoiceSession.maxKeptBytes / 2, level: 0.9) }
        try await Task.sleep(for: .milliseconds(20))
        #expect(session.speaking == .idle)
        #expect(network.sentScreens.count == screens)
        #expect(network.sentInputs.count == posts)

        network.failAllInputsForSequence = []
        await waitUntil { network.resumes.count == 2 }
        #expect(network.resumes == [nil, "lv_a"])
        #expect(network.greetsReceived == false)
        network.emit(.ready(conversation: "lv_a", speed: 1.0))
        await waitUntil { network.sentInputs.count >= posts + 4 }
        let after = network.sentInputs.dropFirst(posts)
        #expect(after.first?.text == "Call Nora")
        #expect(Array(after.map(\.n).prefix(4)) == [1, 2, 3, 4])
        let kept = after.compactMap { $0.pcm.flatMap { Data(base64Encoded: $0) }?.count }.reduce(0, +)
        #expect(kept <= LiveVoiceSession.maxKeptBytes)
        #expect(session.shownWords == "Half an ans")
        #expect(restored.isEmpty)
        session.end()
    }

    @Test("a new conversation after a long loss counts from 1 and gives back words that may have arrived")
    @MainActor
    func reconnectsToANewConversation() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(reconnectDelays: [.milliseconds(5)])
        var restored: [[String]] = []
        session.onRestoreUnsentTexts = { restored.append($0) }
        session.start(network: network, audio: audio)
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_a", speed: 1.0))
        await waitUntil { session.phase == .active }
        #expect(session.sendText("One"))
        await waitUntil { network.sentInputs.count == 1 }
        network.failAllInputsForSequence = [2]
        #expect(session.sendText("Maybe sent"))
        #expect(session.sendText("Not sent"))
        await waitUntil { network.resumes.count == 2 }
        network.failAllInputsForSequence = []
        network.emit(.ready(conversation: "lv_b", speed: 1.0))
        await waitUntil { network.sentInputs.last?.conversation == "lv_b" }
        #expect(network.sentInputs.last?.n == 1)
        #expect(network.sentInputs.last?.text == "Not sent")
        #expect(restored == [["Maybe sent"]])
        session.end()
    }

    @Test("an end from the computer, a sign-out and End while reconnecting never open it again")
    @MainActor
    func neverReconnectsWhenOver() async throws {
        func lost(_ failure: (any Error)?) async -> (FakeLiveVoiceNetwork, FakeLiveVoiceAudio, LiveVoiceSession) {
            let network = FakeLiveVoiceNetwork()
            let audio = FakeLiveVoiceAudio()
            let session = LiveVoiceSession(reconnectDelays: [.milliseconds(30)])
            session.start(network: network, audio: audio)
            await waitUntil { audio.started }
            network.emit(.ready(conversation: "lv_a", speed: 1.0))
            await waitUntil { session.phase == .active }
            network.streamFailure = failure
            return (network, audio, session)
        }
        for failure in [MCPError.notPaired, .unknownPhone] {
            let (network, audio, session) = await lost(failure)
            network.finishStream()
            await waitUntil { session.phase == .idle && audio.stopped }
            #expect(network.resumes.count == 2)
            #expect(session.problem == .needs(.pair, message: failure.reason))
        }

        let (over, _, ended) = await lost(nil)
        over.emit(.ended(reason: .replaced, message: nil))
        over.finishStream()
        await waitUntil { ended.phase == .idle }
        let (gone, audio, session) = await lost(nil)
        gone.finishStream()
        await waitUntil { session.phase == .reconnecting }
        session.end()
        #expect(session.phase == .idle)
        await waitUntil { audio.stopped && gone.endedConversations == ["lv_a"] }
        try await Task.sleep(for: .milliseconds(60))
        #expect(over.resumes == [nil])
        #expect(gone.resumes == [nil])
    }

    /// A conversation that ended at once, as its computer said.
    @MainActor
    private func ended(by line: String) async throws -> LiveVoiceSession {
        let network = FakeLiveVoiceNetwork()
        let session = LiveVoiceSession()
        network.emit(try JSONDecoder().decode(LiveVoiceEvent.self, from: Data(line.utf8)))
        session.start(network: network, audio: FakeLiveVoiceAudio())
        await waitUntil { session.phase == .idle }
        #expect(session.phase == .idle)
        return session
    }

    @Test("only a need the computer names offers its step; every other end keeps its words alone")
    @MainActor
    func onlyAProvenNeedOffersAStep() async throws {
        func problem(_ rest: String) async throws -> LiveVoiceSession.Problem? {
            try await ended(by: #"{"kind":"ended","reason":"failed"\#(rest)}"#).problem
        }
        for need in [LiveVoiceSetup.Need.off, .missingKey, .refusedKey] {
            #expect(
                try await problem(#","message":"Why.","setup":"\#(need.rawValue)","provider":"openai""#)
                    == .needs(.setup(LiveVoiceSetup(need, provider: "openai")), message: "Why."))
        }
        #expect(
            try await problem(#","message":"Why.","setup":"missing_key""#)
                == .needs(.setup(LiveVoiceSetup(.missingKey)), message: "Why."))
        // Words about a key prove nothing, and a need this app doesn't know is no step.
        #expect(try await problem(#","message":"OpenAI refused your key.""#) == .ended("OpenAI refused your key."))
        #expect(try await problem(#","message":"Why.","setup":"no_money","provider":"openai""#) == .ended("Why."))
        // Turned off while he talked: his own act, said nowhere.
        #expect(try await problem(#","setup":"off""#) == nil)
    }

    /// Muted, the computer's own word that the pairing is gone comes before any post is refused.
    @Test(
        "a pairing gone offers to pair again; every other owner end stays quiet",
        arguments: [
            (#","setup":"unpaired","message":"Why.""#, true), ("", false), (#","setup":"unpaired""#, false),
            (#","setup":"unpaired","message":" ""#, false), (#","setup":"expired""#, false),
        ])
    @MainActor
    func aPairingGoneOffersToPairAgain(rest: String, offersToPair: Bool) async throws {
        let network = FakeLiveVoiceNetwork()
        let session = LiveVoiceSession()
        session.start(network: network, audio: FakeLiveVoiceAudio())
        network.emit(.ready(conversation: "lv_1", speed: 1))
        await waitUntil { session.phase == .active }
        session.toggleMute()
        network.emit(
            try JSONDecoder().decode(
                LiveVoiceEvent.self, from: Data(#"{"kind":"ended","reason":"owner"\#(rest)}"#.utf8)))
        await waitUntil { session.phase == .idle }
        let shown: LiveVoiceSession.Problem? =
            offersToPair ? .needs(.pair, message: MCPError.unknownPhone.reason) : nil
        #expect(session.problem == shown)
        // A voice read from elsewhere, or a key, proves nothing about the pairing, and nothing starts again.
        session.settle(shown, by: LiveVoiceInfo(id: "openai", name: "A"))
        session.keyTaken(by: "openai")
        #expect(session.problem == shown)
        #expect(session.phase == .idle)
        #expect(network.resumes == [nil])
    }

    @Test("a start that fails for want of a connection never offers a step")
    @MainActor
    func anOutageOffersNoStep() async {
        for failure in [MCPError.unreachable, .offline, .timedOut, .streamDropped, .failed("Life answered 401.")] {
            let network = FakeLiveVoiceNetwork()
            network.streamFailure = failure
            let session = LiveVoiceSession()
            session.start(network: network, audio: FakeLiveVoiceAudio())
            await waitUntil { session.problem != nil }
            #expect(session.problem == .ended(LiveVoiceSession.connectionLostMessage))
        }
    }

    @Test("the line goes once what it lacked is there, silently, and nothing starts again")
    @MainActor
    func settledNeedsGoSilently() async throws {
        func needing(_ need: LiveVoiceSetup.Need) async throws -> LiveVoiceSession {
            try await ended(
                by:
                    #"{"kind":"ended","reason":"failed","message":"Why.","setup":"\#(need.rawValue)","provider":"openai"}"#
            )
        }
        let (openAI, gemini) = (LiveVoiceInfo(id: "openai", name: "A"), LiveVoiceInfo(id: "gemini", name: "B"))
        for need in [LiveVoiceSetup.Need.off, .missingKey] {
            let session = try await needing(need)
            let seen = session.problem
            session.settle(seen, by: nil)
            session.settle(nil, by: openAI)  // Read before it ended.
            #expect(session.problem == seen)
            session.settle(seen, by: openAI)
            #expect(session.problem == nil)
            #expect(session.phase == .idle)
        }
        let refused = try await needing(.refusedKey)
        let seen = refused.problem
        refused.settle(seen, by: openAI)
        refused.keyTaken(by: "gemini")
        #expect(refused.problem == seen)
        refused.keyTaken(by: "openai")
        #expect(refused.problem == nil)
        let other = try await needing(.refusedKey)
        other.settle(other.problem, by: gemini)
        #expect(other.problem == nil)
        let off = try await needing(.off)
        off.keyTaken(by: "openai")
        #expect(off.problem != nil)
    }

    @Test("a key's own page opens only when the settings read agrees about the key")
    func keyPageNeedsAgreement() throws {
        func providers(hasKey: Bool) throws -> [LiveVoiceProvider] {
            try JSONDecoder().decode(
                [LiveVoiceProvider].self,
                from: Data(
                    """
                    [{"id":"openai","name":"ChatGPT Live","company":"OpenAI","accent":"#0285FF","hasKey":\(hasKey),
                      "isOn":true,"keyPage":"https://example.com/keys"}]
                    """.utf8))
        }
        let (with, without) = (try providers(hasKey: true), try providers(hasKey: false))
        let (missing, refused) = (
            LiveVoiceSetup(.missingKey, provider: "openai"), LiveVoiceSetup(.refusedKey, provider: "openai")
        )
        #expect(missing.key(in: without)?.id == "openai")
        #expect(refused.key(in: with)?.id == "openai")
        #expect(missing.key(in: with) == nil)
        #expect(refused.key(in: without) == nil)
        #expect(LiveVoiceSetup(.missingKey).key(in: without) == nil)
        #expect(LiveVoiceSetup(.off, provider: "openai").key(in: without) == nil)
    }

    @Test("decodes all server-generated live voice wire fixtures")
    func decodesServerWireFixtures() throws {
        let info = try JSONDecoder().decode(LiveVoiceInfo.self, from: Data(wireText("life/live_voice.json").utf8))
        #expect(info.id == "gemini")
        #expect(info.appearance?.symbol == "wave")

        let events = try JSONDecoder().decode(
            [LiveVoiceEvent].self, from: Data(wireText("life/live_voice_conversation.json").utf8))
        #expect(events.count == 10)
        #expect(events.first == .ready(conversation: "lv_1", speed: 1.15))
        #expect(events.last == .ended(reason: .goodbye, message: "Ended."))

        let input = try JSONDecoder().decode(
            LiveVoiceInputResponse.self, from: Data(wireText("life/live_voice_input.json").utf8))
        #expect(input.taken == "taken")

        let voices = try JSONDecoder().decode(
            LiveVoiceVoicesResponse.self, from: Data(wireText("life/live_voice_voices.json").utf8))
        #expect(voices.voices.first?.id == "aoede")

        let plugin = try JSONDecoder().decode(
            SettingsView.PluginSummary.self, from: Data(wireText("life/settings_plugin.json").utf8))
        #expect(plugin.id == "tide-times")
        #expect(plugin.isEnabled)
        #expect(!plugin.isPendingApproval)
    }

    @Test("ending during a suspended audio.start stops audio once start finishes (no mic leak)")
    @MainActor
    func endDuringSuspendedAudioStartStopsAfterFinish() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        audio.suspendStart = true
        let session = LiveVoiceSession()

        session.start(greets: false, network: network, audio: audio)
        await waitUntil { audio.startEntered }
        #expect(!audio.started)

        // End while audio.start is still suspended (e.g. permission prompt or session activation).
        session.end()
        await waitUntil { session.phase == .idle && audio.stopCount == 1 }
        #expect(!audio.stoppedAfterStart)

        // Now let audio.start finish: session must call audio.stop() again so the mic never stays open.
        audio.resumeStart()
        await waitUntil { audio.stoppedAfterStart }
        #expect(audio.started)
        #expect(audio.stoppedAfterStart)
        #expect(audio.stopCount >= 2)
        network.finishStream()
    }

    @Test("typed words: draining returns false, unsent and unanswered texts restore on end")
    @MainActor
    func typedWordsNeverLostOrSentTwice() async {
        // 1. Unsent text queued before `ready` is restored when the conversation ends.
        let net1 = FakeLiveVoiceNetwork()
        let aud1 = FakeLiveVoiceAudio()
        let s1 = LiveVoiceSession()
        var restored1: [[String]] = []
        s1.onRestoreUnsentTexts = { restored1.append($0) }

        s1.start(greets: false, network: net1, audio: aud1)
        await waitUntil { aud1.started }
        #expect(s1.sendText("Don't lose this"))
        s1.end()
        await waitUntil { s1.phase == .idle }
        #expect(restored1 == [["Don't lose this"]])
        net1.finishStream()

        // 2. While draining (goodbye), sendText returns false so AskField sends the ordinary way.
        let net2 = FakeLiveVoiceNetwork()
        let aud2 = FakeLiveVoiceAudio()
        let s2 = LiveVoiceSession(goodbyeDrainCap: .seconds(10))
        s2.start(greets: false, network: net2, audio: aud2)
        await waitUntil { aud2.started }
        net2.emit(.ready(conversation: "lv_drain", speed: 1.0))
        await waitUntil { s2.phase == .active }
        net2.emit(.sound(pcm: Data([0x01, 0x02])))
        await waitUntil { aud2.playedChunks.count == 1 }
        net2.emit(.ended(reason: .goodbye, message: nil))
        await waitUntil { s2.phase == .draining }
        #expect(s2.sendText("Sent after goodbye") == false)
        aud2.finishAllPlayback()
        await waitUntil { s2.phase == .idle }
        net2.finishStream()

        // 3. End while reconnecting gives back the words that never got an answer, in order.
        let net3 = FakeLiveVoiceNetwork()
        let aud3 = FakeLiveVoiceAudio()
        net3.failAllInputsForSequence.insert(1)
        let s3 = LiveVoiceSession(reconnectDelays: [.seconds(30)])
        var restored3: [[String]] = []
        s3.onRestoreUnsentTexts = { restored3.append($0) }

        s3.start(greets: false, network: net3, audio: aud3)
        await waitUntil { aud3.started }
        net3.emit(.ready(conversation: "lv_lost", speed: 1.0))
        await waitUntil { s3.phase == .active }
        #expect(s3.sendText("First post lost reply"))
        #expect(s3.sendText("Second post still queued"))
        await waitUntil { s3.phase == .reconnecting }
        s3.end()
        #expect(s3.phase == .idle)
        #expect(s3.problem == nil)
        #expect(restored3 == [["First post lost reply", "Second post still queued"]])
        #expect(net3.resumes == [nil])
        net3.finishStream()
    }

    @Test("409 on typed text post puts request.text back at the front of restored texts")
    @MainActor
    func typedTextOn409RestoresToFrontOfField() async {
        let net = FakeLiveVoiceNetwork()
        let aud = FakeLiveVoiceAudio()
        net.returnEndedOnSequence = 1
        let session = LiveVoiceSession(reconnectDelays: [.milliseconds(5)])
        var restored: [[String]] = []
        session.onRestoreUnsentTexts = { restored.append($0) }

        session.start(greets: false, network: net, audio: aud)
        await waitUntil { aud.started }
        net.emit(.ready(conversation: "lv_409", speed: 1.0))
        await waitUntil { session.phase == .active }

        #expect(session.sendText("Rejected by 409"))
        #expect(session.sendText("Queued behind it"))
        await waitUntil { net.resumes == [nil, "lv_409"] }
        net.emit(.ended(reason: .goodbye, message: nil))
        await waitUntil { session.phase == .idle }
        #expect(session.problem == nil)
        #expect(restored == [["Rejected by 409", "Queued behind it"]])
        net.finishStream()
    }

    @Test("409 because the voice was lost: the words it refused go to the next one, once")
    @MainActor
    func typedTextOn409GoesToTheNextConversation() async {
        let net = FakeLiveVoiceNetwork()
        let aud = FakeLiveVoiceAudio()
        net.returnEndedOnSequence = 1
        let session = LiveVoiceSession(reconnectDelays: [.milliseconds(5)])
        var restored: [[String]] = []
        session.onRestoreUnsentTexts = { restored.append($0) }
        session.start(greets: false, network: net, audio: aud)
        await waitUntil { aud.started }
        net.emit(.ready(conversation: "lv_a", speed: 1.0))
        await waitUntil { session.phase == .active }
        #expect(session.sendText("Call Nora"))
        await waitUntil { net.resumes == [nil, "lv_a"] }
        net.returnEndedOnSequence = nil
        net.emit(.ready(conversation: "lv_b", speed: 1.0))
        await waitUntil { net.sentInputs.count == 2 }
        #expect(net.sentInputs.last?.conversation == "lv_b")
        #expect(net.sentInputs.last?.n == 1)
        #expect(net.sentInputs.last?.text == "Call Nora")
        #expect(restored.isEmpty && !aud.stopped)
        session.end()
    }

    @Test("quick End then Start closes bar immediately and serializes new audio.start behind previous audio.stop")
    @MainActor
    func quickEndThenStartSerializesAudioCleanup() async {
        let net1 = FakeLiveVoiceNetwork()
        let aud1 = FakeLiveVoiceAudio()
        aud1.suspendStop = true
        let session = LiveVoiceSession()

        session.start(greets: false, network: net1, audio: aud1)
        await waitUntil { aud1.started }
        net1.emit(.ready(conversation: "lv_1", speed: 1.0))
        await waitUntil { session.phase == .active }

        // End closes the bar immediately while aud1.stop() is still suspended.
        session.end()
        #expect(session.phase == .idle)
        #expect(!session.isOpen)
        await waitUntil { aud1.eventsLog.contains("stop.begin") }

        // Quick Start is NOT ignored, and aud2.start waits until aud1.stop finishes.
        let net2 = FakeLiveVoiceNetwork()
        let aud2 = FakeLiveVoiceAudio()
        session.start(greets: false, network: net2, audio: aud2)
        #expect(session.phase == .starting)
        #expect(session.isOpen)
        try? await Task.sleep(for: .milliseconds(30))
        #expect(!aud2.startEntered, "second start must wait for previous audio.stop()")

        aud1.resumeStop()
        await waitUntil { aud2.started }
        #expect(aud1.eventsLog.contains("stop.end"))
        #expect(aud2.started)

        session.end()
        net1.finishStream()
        net2.finishStream()
    }

    @Test("system end during audio.start (e.g. incoming call) closes without microphone-busy notice")
    @MainActor
    func systemEndDuringAudioStartShowsNoNotice() async {
        let net = FakeLiveVoiceNetwork()
        let aud = FakeLiveVoiceAudio()
        aud.shouldEndBySystemOnStart = true
        let session = LiveVoiceSession()

        session.start(greets: false, network: net, audio: aud)
        await waitUntil { aud.startEntered && session.phase == .idle }
        #expect(session.problem == nil)
        net.finishStream()
    }

    @Test("NDJSON parser handles arbitrary chunk splits, CRLF, unknown kinds, and enforces line cap")
    func ndjsonParserBuffersChunksAndCapsLineSize() throws {
        var parser = LiveVoiceNDJSONParser(maxLineBytes: 128)
        let line1 = #"{"kind":"ready","conversation":"lv_1","speed":1.0}"#
        let line2 = #"{"kind":"future_event","x":1}"#
        let line3 = #"{"kind":"said","text":"Hello"}"#
        let payload = Data("\(line1)\r\n\n\(line2)\n\(line3)".utf8)

        var collected: [LiveVoiceEvent] = []
        // Feed 5-byte chunks to split across JSON keys, values, and CRLF boundaries.
        for offset in stride(from: 0, to: payload.count, by: 5) {
            let end = min(offset + 5, payload.count)
            collected.append(contentsOf: try parser.take(payload[offset..<end]))
        }
        collected.append(contentsOf: try parser.finish())
        #expect(collected == [.ready(conversation: "lv_1", speed: 1.0), .said(text: "Hello")])

        // Exceeding the line cap without a newline throws.
        var capped = LiveVoiceNDJSONParser(maxLineBytes: 32)
        #expect(throws: MCPError.streamDropped) {
            _ = try capped.take(Data(repeating: UInt8(ascii: "a"), count: 40))
        }
    }

    @Test("all seven live-voice transport calls refuse when pairing has no Mac link before sending anything")
    func allSevenLiveVoiceCallsRequireMacLink() async throws {
        let host = newHost()
        let calls = Mutex(0)
        let urlSession = Stub.session(host: host) { _ in
            calls.withLock { $0 += 1 }
            return .json("{}")
        }
        let creds = credentials(host: host, access: "access-1")
        let target = PairingTarget(origin: creds.endpoint.origin, clientID: creds.endpoint.clientID)
        let lifeSession = LifeSession(
            store: MemoryStore(creds),
            oauth: LifeOAuth(session: urlSession, now: { epoch }),
            now: { epoch })
        let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: urlSession))

        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            _ = try await api.liveVoice(for: target)
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            try await api.streamLiveVoice(greets: false, for: target) { _ in }
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            _ = try await api.sendLiveVoiceInput(
                LiveVoiceInputRequest(conversation: "lv_1", n: 1, pcm: nil, text: "hi"), for: target)
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            _ = try await api.sendLiveVoiceScreen(
                LiveVoiceScreenRequest(conversation: "lv_1", screen: MainSessionScreen(tab: "life")), for: target)
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            try await api.endLiveVoice(conversation: "lv_1", byDevice: false, for: target)
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            _ = try await api.liveVoiceVoices(for: target)
        }
        await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
            _ = try await api.liveVoiceSample(voiceId: "aoede", for: target)
        }
        #expect(calls.withLock { $0 } == 0)
    }

    @Test("screen sender: sent on ready, only on change, stops at teardown")
    @MainActor
    func screenSenderSendsOnReadyAndOnlyOnChange() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(screenPollInterval: .milliseconds(25))
        let currentScreen = Mutable(MainSessionScreen(open: nil, tab: "life"))

        session.start(
            greets: false,
            network: network,
            audio: audio,
            readScreen: { currentScreen.value }
        )
        await waitUntil { audio.started }

        // Nothing sent before `ready`.
        try? await Task.sleep(for: .milliseconds(40))
        #expect(network.sentScreens.isEmpty)

        // Sent once on `ready`.
        network.emit(.ready(conversation: "lv_scr", speed: 1.0))
        await waitUntil { network.sentScreens.count == 1 }
        #expect(network.sentScreens == [LiveVoiceScreenRequest(conversation: "lv_scr", screen: currentScreen.value)])

        // Unchanged screen sends nothing across several polls.
        try? await Task.sleep(for: .milliseconds(90))
        #expect(network.sentScreens.count == 1)

        // Changing screen sends once with the new value.
        let nextScreen = MainSessionScreen(open: "mat_123", tab: "life", title: "Trip to Kyoto")
        currentScreen.value = nextScreen
        await waitUntil { network.sentScreens.count == 2 }
        #expect(network.sentScreens.last == LiveVoiceScreenRequest(conversation: "lv_scr", screen: nextScreen))

        // Teardown cancels polling: later screen changes send nothing.
        session.end()
        await waitUntil { session.phase == .idle }
        let countAtEnd = network.sentScreens.count
        currentScreen.value = MainSessionScreen(open: "mat_999", tab: "messaging")
        try? await Task.sleep(for: .milliseconds(80))
        #expect(network.sentScreens.count == countAtEnd)
        network.finishStream()
    }

    @Test("screen sender: 404 stops for that conversation without disturbing the session")
    @MainActor
    func screenSenderStopsOn404() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        network.screenOutcome = { _ in .unsupported }
        let session = LiveVoiceSession(screenPollInterval: .milliseconds(20))
        let currentScreen = Mutable(MainSessionScreen(tab: "life"))

        session.start(greets: false, network: network, audio: audio, readScreen: { currentScreen.value })
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_404", speed: 1.0))
        await waitUntil { network.sentScreens.count == 1 }

        // Even after screen changes, no more screen posts go out and the conversation stays active.
        currentScreen.value = MainSessionScreen(open: "mat_2", tab: "life")
        try? await Task.sleep(for: .milliseconds(90))
        #expect(network.sentScreens.count == 1)
        #expect(session.phase == .active)
        #expect(session.problem == nil)

        session.end()
        await waitUntil { session.phase == .idle }
        network.finishStream()
    }

    @Test("screen sender: 500 or transport error is silent, never disturbs session, and retries on next look")
    @MainActor
    func screenSenderSilentOn500AndRetries() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let attempts = Mutable(0)
        network.screenOutcome = { _ in
            attempts.value += 1
            if attempts.value == 1 { throw URLError(.badServerResponse) }
            return .sent
        }
        let session = LiveVoiceSession(screenPollInterval: .milliseconds(25))
        let screen = MainSessionScreen(open: "card_1", tab: "life")

        session.start(greets: false, network: network, audio: audio, readScreen: { screen })
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_500", speed: 1.0))

        // First attempt throws (500); next poll retries and succeeds; session stays active with no problem.
        await waitUntil { network.sentScreens.count == 2 }
        #expect(session.phase == .active)
        #expect(session.problem == nil)
        #expect(network.sentScreens.allSatisfy { $0.screen == screen })

        // Once accepted, stops repeating the same screen.
        try? await Task.sleep(for: .milliseconds(80))
        #expect(network.sentScreens.count == 2)

        session.end()
        await waitUntil { session.phase == .idle }
        network.finishStream()
    }

    @Test("the phone hears from the moment its microphone opens until the conversation ends, by time")
    @MainActor
    func hearsOnlyWhileTheMicrophoneIsOpen() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        audio.suspendStart = true
        let session = LiveVoiceSession()
        let before = Date.now
        session.start(greets: true, network: network, audio: audio)
        await waitUntil { audio.startEntered }
        // Not open yet: the pendant still listens.
        #expect(!session.isHearing && !session.hearing.overlaps(before..<Date.now.addingTimeInterval(60)))
        audio.resumeStart()
        await waitUntil { session.isHearing }
        let opened = Date.now
        #expect(session.hearing.overlaps(before..<opened.addingTimeInterval(1)))
        // Words that ended before it opened stay the pendant's.
        #expect(!session.hearing.overlaps(before.addingTimeInterval(-5)..<before))
        session.end()
        #expect(!session.isHearing)
        let after = Date.now
        #expect(!session.hearing.overlaps(after.addingTimeInterval(1)..<after.addingTimeInterval(5)))
        // What was said to it a moment ago is still its own.
        #expect(session.hearing.overlaps(before..<after.addingTimeInterval(1)))
        network.finishStream()
    }

    @Test("a refused microphone leaves every word to the pendant")
    @MainActor
    func refusedMicrophoneHearsNothing() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        audio.shouldDenyPermission = true
        let session = LiveVoiceSession()
        let before = Date.now
        session.start(greets: true, network: network, audio: audio)
        await waitUntil { session.problem == .micDenied }
        #expect(!session.isHearing && !session.hearing.overlaps(before..<Date.now.addingTimeInterval(60)))
        network.finishStream()
    }

    @Test("goodbye gives the pendant back its ears while the last sound plays")
    @MainActor
    func goodbyeStopsHearing() async {
        let network = FakeLiveVoiceNetwork()
        let audio = FakeLiveVoiceAudio()
        let session = LiveVoiceSession(goodbyeDrainCap: .seconds(10))
        session.start(greets: false, network: network, audio: audio)
        await waitUntil { audio.started }
        network.emit(.ready(conversation: "lv_bye", speed: 1.0))
        network.emit(.sound(pcm: Data([0x01, 0x02])))
        await waitUntil { audio.playedChunks.count == 1 }
        #expect(session.isHearing)
        network.emit(.ended(reason: .goodbye, message: nil))
        await waitUntil { session.phase == .draining }
        #expect(session.isOpen && !session.isHearing)
        audio.finishAllPlayback()
        network.finishStream()
    }

    @Test("only a fresh spoken ask to talk moves the conversation to this phone")
    @MainActor
    func spokenAskToTalk() throws {
        let now = Date(timeIntervalSince1970: 1_767_000_000)
        func ask(_ id: Int, secondsAgo: TimeInterval, wake: Bool = true, talks: Bool = true) throws -> ThreadWireEntry {
            let at = now.addingTimeInterval(-secondsAgo).ISO8601Format()
            let json = """
                {"id": \(id), "at": "\(at)", "words": "Let’s talk", "answer": "Sure.", "answeredAt": "\(at)",
                 "handed": [], "reactions": [], "refs": [], "startsLiveVoice": \(talks)
                 \(wake ? #", "wakeStart": "\#(at)""# : "")}
                """
            return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))
        }
        func told(_ entries: [ThreadWireEntry]) -> [Int] {
            let thread = LifeThread(api: FakeLife(), cache: nil, now: { now })
            var told: [Int] = []
            thread.onSpokenLiveVoiceAsk = { told.append($0) }
            thread.adopt(entries)
            return told
        }
        #expect(try told([ask(1, secondsAgo: 5)]) == [1])
        #expect(try told([ask(1, secondsAgo: 90)]).isEmpty)
        #expect(try told([ask(1, secondsAgo: 5, wake: false)]).isEmpty)
        #expect(try told([ask(1, secondsAgo: 5, talks: false)]).isEmpty)
        // One older than the newest still counts; it is the newest such ask that does.
        #expect(try told([ask(1, secondsAgo: 30), ask(2, secondsAgo: 5), ask(3, secondsAgo: 1, talks: false)]) == [2])
    }

    @Test("ThreadWireEntry decodes with and without voiceExchange")
    @MainActor
    func decodesThreadEntryWithAndWithoutVoiceExchange() throws {
        let json = #"""
            {
              "items": [
                {
                  "kind": "entry",
                  "id": 10,
                  "at": "2026-12-29T18:00:00Z",
                  "words": "What is on tomorrow?",
                  "answer": "Call with Priya at 10:30.",
                  "answeredAt": "2026-12-29T18:00:03Z",
                  "handed": [],
                  "reactions": [],
                  "refs": []
                },
                {
                  "kind": "entry",
                  "id": 11,
                  "at": "2026-12-29T18:01:00Z",
                  "words": null,
                  "answer": "Anytime. Have a good evening.",
                  "answeredAt": "2026-12-29T18:01:01Z",
                  "handed": [],
                  "reactions": [],
                  "refs": [],
                  "voiceExchange": {
                    "heard": "Thanks, you too!"
                  }
                },
                {
                  "kind": "entry",
                  "id": 12,
                  "at": "2026-12-29T18:02:00Z",
                  "words": null,
                  "answer": "Morning.",
                  "answeredAt": "2026-12-29T18:02:01Z",
                  "handed": [],
                  "reactions": [],
                  "refs": []
                }
              ]
            }
            """#
        let read = try JSONDecoder.wire.decode(ThreadRead.self, from: Data(json.utf8))
        #expect(read.entries.count == 3)
        #expect(read.entries[0].words == "What is on tomorrow?")
        #expect(read.entries[0].voiceExchange == nil)
        #expect(read.entries[1].words == nil)
        #expect(read.entries[1].answer == "Anytime. Have a good evening.")
        #expect(read.entries[1].voiceExchange == ThreadWireEntry.VoiceExchange(heard: "Thanks, you too!"))
        #expect(read.entries[2].words == nil)
        #expect(read.entries[2].voiceExchange == nil)

        // LifeThread maps voiceExchange through and ThreadTimeline gives it a question bubble while leaving `words` empty.
        let thread = LifeThread(api: FakeLife())
        thread.adoptCachedExchange(entries: read.entries, matchedEntryId: nil)
        #expect(thread.entries.count == 3)
        #expect(thread.entries[1].words.isEmpty)
        #expect(thread.entries[1].voiceExchange == ThreadWireEntry.VoiceExchange(heard: "Thanks, you too!"))
        let timeline = ThreadTimeline(
            entries: thread.entries, lateReplies: [], calendar: Calendar(identifier: .gregorian))
        let turns = timeline.lines.compactMap { line -> ThreadTimeline.Turn? in
            if case .turn(let turn, _, _, _) = line { return turn }
            return nil
        }
        #expect(turns.count == 3)
        #expect(turns[0].hasQuestion == true)
        #expect(turns[1].hasQuestion == true)
        #expect(turns[2].hasQuestion == false)
    }
}
