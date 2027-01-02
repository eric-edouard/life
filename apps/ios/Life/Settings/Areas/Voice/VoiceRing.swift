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
/// no loudness for them. It takes the room its page gives, up to half as large again.
struct VoiceRing<Key: View>: View {
    /// Nil: his computer hasn't said, and no place is filled.
    let samples: Int?
    let sound: VoiceRingSound?
    /// The key at a size: how much larger the picture is than its usual one.
    @ViewBuilder let key: (CGFloat) -> Key
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene
    @State private var scale: CGFloat = 1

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
            key(scale)
        }
        .aspectRatio(1, contentMode: .fit)
        .frame(
            minHeight: Metrics.VoiceRays.picture, idealHeight: Metrics.VoiceRays.picture,
            maxHeight: Metrics.VoiceRays.picture * Metrics.VoiceRays.most
        )
        .onGeometryChange(for: CGFloat.self) {
            min($0.size.width, $0.size.height) / Metrics.VoiceRays.picture
        } action: {
            scale = $0
        }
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
            canvas.translateBy(x: size.width / 2, y: size.height / 2)
            let scale: CGFloat = min(size.width, size.height) / Metrics.VoiceRays.picture
            canvas.scaleBy(x: scale, y: scale)
            let count: Double = VoiceRays.count(for: drawn)
            let inner: CGFloat = Metrics.VoiceRays.inner
            let room: CGFloat = 2 * .pi * inner / count
            let width: CGFloat = min(Metrics.VoiceRays.ray, room * Metrics.VoiceRays.rayShare)
            let style = StrokeStyle(lineWidth: width, lineCap: .round)
            for index in 0..<Int(count.rounded(.up)) {
                let turn: Double = Double(index) / count
                let samples: Double = VoiceRays.samples(at: index, drawn: drawn)
                let share: Double = min(samples, 1)
                let angle: Double = turn * 2 * .pi
                let way = CGPoint(x: sin(angle), y: -cos(angle))
                let outer: CGFloat = inner + length(samples: samples, turn: turn)
                var ray = Path()
                ray.move(to: CGPoint(x: way.x * inner, y: way.y * inner))
                ray.addLine(to: CGPoint(x: way.x * outer, y: way.y * outer))
                if share < 1 { canvas.stroke(ray, with: .color(Palette.glass), style: style) }
                if share > 0 { canvas.stroke(ray, with: .color(Palette.fg.opacity(share)), style: style) }
            }
        }
    }

    private func length(samples: Double, turn: Double) -> CGFloat {
        let share: Double = min(samples, 1)
        let place: CGFloat = Metrics.VoiceRays.place
        let rest: CGFloat =
            place + (Metrics.VoiceRays.sample - place) * share
            + Metrics.VoiceRays.laps * VoiceRays.growth(samples: samples)
        guard motion > 0 else { return rest }
        let reach: CGFloat =
            Metrics.VoiceRays.placeReach + (Metrics.VoiceRays.sampleReach - Metrics.VoiceRays.placeReach) * share
        let moving: CGFloat = place + reach * level(turn)
        return rest + (moving - rest) * motion
    }
}
