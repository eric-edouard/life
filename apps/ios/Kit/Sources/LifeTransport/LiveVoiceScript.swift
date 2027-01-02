import Foundation
import LifeWire
import Synchronization

/// Replays a recorded live voice script with no microphone and no network (for tests, previews, and E2E).
public final class ScriptedLiveVoiceNetwork: LiveVoiceNetwork {
    private struct State: Sendable {
        var finishContinuation: CheckedContinuation<Void, Never>?
        var ended = false
    }

    private let events: [LiveVoiceEvent]
    private let stepDelay: Duration
    private let losesConnection: Bool
    private let state = Mutex(State())

    public static let defaultScript: [LiveVoiceEvent] = [
        .ready(conversation: "lv_demo", speed: 1.0),
        .heard(text: "Did Nora answer about dinner?"),
        .asked(ask: 1, words: "Did Nora answer about dinner?"),
        .step(ask: 1, text: "Reading your messages"),
        .said(text: "Let me look."),
        .answered(ask: 1),
        .said(text: "Yes, she did. She can do Tuesday or Thursday. Which one suits you?"),
    ]

    /// `losesConnection`: after its events the connection is lost, and never comes back.
    public init(
        events: [LiveVoiceEvent] = defaultScript, stepDelay: Duration = .milliseconds(450),
        losesConnection: Bool = false
    ) {
        self.losesConnection = losesConnection
        self.events = events
        self.stepDelay = stepDelay
    }

    @preconcurrency public func stream(
        greets: Bool,
        resume: String?,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        if resume != nil { throw MCPError.unreachable }
        for event in events {
            try Task.checkCancellation()
            if isEnded() { return }
            await receive(event)
            try await Task.sleep(for: stepDelay)
        }
        if losesConnection { throw MCPError.streamDropped }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let alreadyEnded: Bool = state.withLock { s in
                if s.ended { return true }
                s.finishContinuation = cont
                return false
            }
            if alreadyEnded { cont.resume() }
        }
    }

    public func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus {
        isEnded() ? .ended : .taken
    }

    public func sendScreen(_ screen: LiveVoiceScreenRequest) async throws -> LiveVoiceScreenStatus {
        isEnded() ? .ended : .sent
    }

    public func end(conversation: String, byDevice: Bool) async {
        let cont: CheckedContinuation<Void, Never>? = state.withLock { s in
            s.ended = true
            let c = s.finishContinuation
            s.finishContinuation = nil
            return c
        }
        cont?.resume()
    }

    private func isEnded() -> Bool {
        state.withLock { $0.ended }
    }
}

/// Silent audio driver for scripted live voice replay with no microphone or speaker hardware.
@preconcurrency @MainActor
public final class ScriptedLiveVoiceAudio: LiveVoiceAudio {
    private let playbackHold: Duration

    public init(playbackHold: Duration = .milliseconds(350)) {
        self.playbackHold = playbackHold
    }

    @preconcurrency public func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws {}

    @preconcurrency public func play(pcm24k: Data, speed: Double, onFinished: @escaping @MainActor () -> Void) {
        let hold = playbackHold
        Task { @MainActor in
            do {
                try await Task.sleep(for: hold)
            } catch {
                return
            }
            onFinished()
        }
    }
    public func interruptPlayback() {}
    public func stopCapture() {}
    public func stop() async {}
}
