import LifeUI
import ServerAPI
import SwiftUI

/// The sound the rays follow now: its loudness, and how far into it a moment is.
struct VoiceRingSound {
    let trace: () -> SoundTrace
    let seconds: (Date) -> Double
}

/// His voice, drawn: one ray for each sample his computer holds, around a round key. While he talks, or a clip plays,
/// the sound itself moves them, from the top down both sides. At rest every sample is as long as another: the phone has
/// no loudness for them.
struct VoiceRing<Key: View>: View {
    /// Nil: his computer hasn't said, and no place is filled.
    let samples: Int?
    let sound: VoiceRingSound?
    @ViewBuilder let key: Key
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene

    var body: some View {
        let isMoving = sound != nil && !reduceMotion
        ZStack {
            TimelineView(.animation(minimumInterval: 1.0 / 60, paused: !isMoving || scene != .active)) { context in
                let trace = isMoving ? sound?.trace() : nil
                let now = isMoving ? sound?.seconds(context.date) ?? 0 : 0
                VoiceRingRays(
                    drawn: Double(samples ?? 0), motion: isMoving ? 1 : 0,
                    level: { trace?.level(at: now, turn: $0) ?? 0 })
            }
            .motion(Motion.standard, value: isMoving)
            .motion(Motion.allSetBloom, value: samples)
            .accessibilityElement()
            .accessibilityLabel(
                samples.map { "\(VoiceRecognitionWords.samples($0)) of your voice" } ?? "Number of samples unknown"
            )
            .accessibilityAddTraits(.isImage)
            key
        }
        .frame(width: Metrics.VoiceRays.picture, height: Metrics.VoiceRays.picture)
        .frame(maxWidth: .infinity)
    }
}

/// One drawing of the rays. `drawn` and `motion` move between two states: a ray added grows from its place, and the
/// ring goes from its rest to the sound and back.
private struct VoiceRingRays: View, Animatable {
    var drawn: Double
    var motion: Double
    let level: (Double) -> Double

    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(drawn, motion) }
        set { (drawn, motion) = (newValue.first, newValue.second) }
    }

    var body: some View {
        Canvas { canvas, size in
            let count: Double = VoiceRays.count(for: drawn)
            let middle = CGPoint(x: size.width / 2, y: size.height / 2)
            let style = StrokeStyle(lineWidth: Metrics.VoiceRays.ray, lineCap: .round)
            for index in 0..<Int(count.rounded(.up)) {
                let turn: Double = Double(index) / count
                let share: Double = VoiceRays.share(at: index, drawn: drawn)
                let length: CGFloat = length(share: share, turn: turn)
                let angle: Double = turn * 2 * .pi
                let way = CGPoint(x: sin(angle), y: -cos(angle))
                let inner: CGFloat = Metrics.VoiceRays.inner
                let outer: CGFloat = inner + length
                var ray = Path()
                ray.move(to: CGPoint(x: middle.x + way.x * inner, y: middle.y + way.y * inner))
                ray.addLine(to: CGPoint(x: middle.x + way.x * outer, y: middle.y + way.y * outer))
                if share < 1 { canvas.stroke(ray, with: .color(Palette.glass), style: style) }
                if share > 0 { canvas.stroke(ray, with: .color(Palette.fg.opacity(share)), style: style) }
            }
        }
    }

    private func length(share: Double, turn: Double) -> CGFloat {
        let place: CGFloat = Metrics.VoiceRays.place
        let rest: CGFloat = place + (Metrics.VoiceRays.sample - place) * share
        guard motion > 0 else { return rest }
        let reach: CGFloat =
            Metrics.VoiceRays.placeReach + (Metrics.VoiceRays.sampleReach - Metrics.VoiceRays.placeReach) * share
        let moving: CGFloat = place + reach * level(turn)
        return rest + (moving - rest) * motion
    }
}
