import Foundation
import LifeWire

/// Replays a recorded live voice script with no microphone and no network (for tests, previews, and E2E).
public final class ScriptedLiveVoiceNetwork: LiveVoiceNetwork, @unchecked Sendable {
    private let events: [LiveVoiceEvent]
    private let stepDelay: Duration
    private let lock = NSLock()
    private var finishContinuation: CheckedContinuation<Void, Never>?
    private var ended = false

    public static let defaultScript: [LiveVoiceEvent] = [
        .ready(conversation: "lv_demo", speed: 1.0),
        .heard(text: "Did Nora answer about dinner?"),
        .asked(ask: 1, words: "Did Nora answer about dinner?"),
        .step(ask: 1, text: "Reading your messages"),
        .said(text: "Let me look."),
        .answered(ask: 1),
        .said(text: "Yes, she did. She can do Tuesday or Thursday. Which one suits you?"),
    ]

    public init(events: [LiveVoiceEvent] = defaultScript, stepDelay: Duration = .milliseconds(450)) {
        self.events = events
        self.stepDelay = stepDelay
    }

    public func stream(
        greets: Bool,
        receive: @MainActor @Sendable @escaping (LiveVoiceEvent) -> Void
    ) async throws {
        for event in events {
            try Task.checkCancellation()
            if isEnded() { return }
            await receive(event)
            try await Task.sleep(for: stepDelay)
        }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let alreadyEnded: Bool = lock.withLock {
                if ended { return true }
                finishContinuation = cont
                return false
            }
            if alreadyEnded { cont.resume() }
        }
    }

    public func sendInput(_ input: LiveVoiceInputRequest) async throws -> LiveVoiceInputStatus {
        isEnded() ? .ended : .taken
    }

    public func end(conversation: String) async {
        let cont: CheckedContinuation<Void, Never>? = lock.withLock {
            ended = true
            let c = finishContinuation
            finishContinuation = nil
            return c
        }
        cont?.resume()
    }

    private func isEnded() -> Bool {
        lock.withLock { ended }
    }
}

/// Silent audio driver for scripted live voice replay with no microphone or speaker hardware.
@MainActor
public final class ScriptedLiveVoiceAudio: LiveVoiceAudio {
    public private(set) var isMuted = false
    private let playbackHold: Duration

    public init(playbackHold: Duration = .milliseconds(350)) {
        self.playbackHold = playbackHold
    }

    public func start(
        onPCM: @escaping @Sendable (Data, Float) -> Void,
        onEnded: @escaping @MainActor () -> Void
    ) async throws {}

    public func play(pcm24k: Data, speed: Double, onFinished: @escaping @MainActor () -> Void) {
        let hold = playbackHold
        Task { @MainActor in
            try? await Task.sleep(for: hold)
            onFinished()
        }
    }
    public func interruptPlayback() {}
    public func stopCapture() {}
    public func setMuted(_ muted: Bool) { isMuted = muted }
    public func stop() async {}
}
