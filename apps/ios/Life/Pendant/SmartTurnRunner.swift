import AudioPipeline
import Foundation
import Glance

/// Smart Turn on the phone: the model, loaded once when the app starts (never at a wake), and the live pages' audio
/// while a "Hey Life" ask is heard, the last 8 s at most, in memory only. It answers `HeyLifeSpeechEnd`'s asks on its
/// own queue, so the main actor never waits on it; not loaded or failing, it answers nil and the plain 2 s rule ends
/// the ask.
actor SmartTurnRunner {
    private let queue = DispatchSerialQueue(label: "com.ericedouard.life.smart-turn", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    private var model: SmartTurn?
    /// The newest audio heard, at most the model's window, ending at `audioEnd`.
    private var audio: [Int16] = []
    private var audioEnd: Date?

    init() {
        Task(priority: .utility) { await self.load() }
    }

    private func load() {
        do {
            model = try SmartTurn()
        } catch {
            appEvent("hey_life.turn_end.load_failed", ["error": String(describing: error)])
        }
    }

    /// One live page's 16 kHz audio from `start` on the pendant's clock: a dropped page's room is silence, a page older
    /// than what was heard is left out.
    func keep(_ pcm: [Int16], from start: Date) {
        let rate = Double(SmartTurn.sampleRate)
        if let audioEnd {
            let gap = start.timeIntervalSince(audioEnd)
            guard gap > -HeyLifeSpeechEnd.frame else { return }
            if gap > HeyLifeSpeechEnd.frame {
                audio += repeatElement(0, count: min(Int(gap * rate), SmartTurn.window))
            }
        }
        audio += pcm
        if audio.count > SmartTurn.window { audio.removeFirst(audio.count - SmartTurn.window) }
        audioEnd = start.addingTimeInterval(Double(pcm.count) / rate)
    }

    /// No ask is heard: its audio goes.
    func forget() {
        audio = []
        audioEnd = nil
    }

    /// The chance his turn heard from `from` (the wake's end: the greeting is not his ask) to `to` is complete, and how
    /// long the model took; nil when it is not loaded or failed.
    func probability(from: Date, to: Date) -> (probability: Float?, latency: TimeInterval) {
        let started = ContinuousClock.now
        var probability: Float?
        if let model, let audioEnd {
            let rate = Double(SmartTurn.sampleRate)
            let after = max(0, Int((audioEnd.timeIntervalSince(to) * rate).rounded()))
            let turn = max(0, Int((to.timeIntervalSince(from) * rate).rounded()))
            do {
                probability = try model.probability(of: audio.dropLast(min(after, audio.count)).suffix(turn))
            } catch {
                appEvent("hey_life.turn_end.predict_failed", ["error": String(describing: error)])
            }
        }
        let took = started.duration(to: .now)
        return (probability, Double(took.components.seconds) + Double(took.components.attoseconds) / 1e18)
    }
}
