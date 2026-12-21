import AudioPipeline
import Foundation

/// Smart Turn on the phone: the model, loaded once when the app starts (never at a wake), and the deduplicated live
/// pages' audio while a "Hey Life" ask is heard, the last 8 s at most, in memory only. It answers `HeyLifeSpeechEnd`'s
/// asks on its own queue, so the main actor never waits on it; not loaded or failing, it answers nil and the plain 2 s
/// rule ends the ask.
actor SmartTurnRunner {
    private let queue = DispatchSerialQueue(label: "com.ericedouard.life.smart-turn", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    private var model: SmartTurn?
    private var buffer = SmartTurnAudio()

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

    /// One or more 16 kHz chunks in chronological order (seeded tail or live pages): overlaps are deduplicated and
    /// gaps are zero-filled (`SmartTurnAudio`).
    func keep(_ chunks: [(start: Date, pcm: [Int16])]) {
        for chunk in chunks { buffer.keep(chunk.pcm, from: chunk.start) }
    }

    /// No ask is heard: its audio goes.
    func forget() { buffer.forget() }

    /// The chance his turn heard from `from` to `to` is complete, and how long the model took; nil when the model is
    /// not loaded, no audio covers the range, or prediction fails.
    func probability(from: Date, to: Date) -> (probability: Float?, latency: TimeInterval) {
        let started = ContinuousClock.now
        var probability: Float?
        if let model, let samples = buffer.slice(from: from, to: to) {
            do {
                probability = try model.probability(of: samples)
            } catch {
                appEvent("hey_life.turn_end.predict_failed", ["error": String(describing: error)])
            }
        }
        let took = started.duration(to: .now)
        return (probability, Double(took.components.seconds) + Double(took.components.attoseconds) / 1e18)
    }
}
