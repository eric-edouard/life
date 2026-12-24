import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SwiftUI

/// A voice as rays around what listens for it: they bloom as the page arrives, light up once it is known, and move
/// while it talks. One picture for every state, so it changes in place.
struct HeyLifeRing: View {
    enum Key: Hashable {
        case none, mic, pendant(DeviceKind, isOff: Bool), busy, play, stop, alert, tick
    }

    static let rays = 24
    private static let reach: [CGFloat] = [48, 36, 56, 42, 60, 39]

    /// How many rays are lit; the others are places still empty.
    var lit = 0
    let key: Key
    /// What it shows, or what tapping its key does.
    let label: String
    /// It worked: the rays and one ripple are green.
    var isGood = false
    var isTalking = false
    /// The sound itself, where the phone has it; without it the rays only show that something is heard.
    var sound: VoiceRingSound?
    var act: (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scene

    var body: some View {
        DayBeat(animation: Motion.blooms) { hasLanded in
            let isMoving = isTalking && hasLanded && !reduceMotion
            ZStack {
                TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !isMoving || scene != .active)) { context in
                    ZStack {
                        ForEach(0..<Self.rays, id: \.self) { ray in
                            line(ray, hasLanded: hasLanded, level: isMoving ? level(ray, at: context.date) : nil)
                        }
                    }
                }
                .motion(Motion.standard, value: isMoving)
                .accessibilityHidden(true)
                Ripple(Palette.ok, once: isGood).frame(width: Metrics.Day.key, height: Metrics.Day.key)
                disc
            }
        }
        .frame(width: Metrics.Day.rays, height: Metrics.Day.rays)
    }

    private func line(_ ray: Int, hasLanded: Bool, level: Double?) -> some View {
        let length = Self.reach[ray * 5 % Self.reach.count]
        let ink = isGood ? Palette.ok : Palette.fg
        return Capsule().fill(ink.opacity(ray < lit ? 1 : Metrics.Opacity.wash))
            .frame(width: Metrics.Day.ray, height: length)
            // Quiet is under half a ray, loud a third longer than at rest.
            .scaleEffect(y: hasLanded ? level.map { 0.4 + 0.95 * $0 } ?? 1 : 0, anchor: .bottom)
            .offset(y: -Metrics.Day.rayStart - length / 2)
            .rotationEffect(.degrees(Double(ray) * 360 / Double(Self.rays)))
            .motion(Motion.blooms.delay(0.08 + Double(ray) * 0.016), value: hasLanded)
            .motion(Motion.onboardingStep.delay(Double(ray) * 0.016), value: lit)
            .motion(Motion.onboardingStep, value: isGood)
    }

    private func level(_ ray: Int, at date: Date) -> Double {
        if let sound { return sound.trace().level(at: sound.seconds(date), turn: Double(ray) / Double(Self.rays)) }
        let seconds = date.timeIntervalSinceReferenceDate
        return 0.5 + 0.5 * sin(seconds * 2 * .pi / 0.68 + Double(ray * 137 % 340) / 54)
    }

    @ViewBuilder private var disc: some View {
        if let act {
            Button(action: act) { mark.contentShape(.circle) }
                .buttonStyle(SpringPressStyle(pressedScale: 0.97))
                .accessibilityLabel(label)
        } else {
            mark.accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
                .accessibilityAddTraits(.isImage)
        }
    }

    private var mark: some View {
        ZStack {
            switch key {
            case .none: Color.clear
            case .pendant(let kind, let isOff):
                PendantFace(kind: kind).opacity(isOff ? Metrics.Opacity.dim : 1)
            case .busy: Spinner(size: .workPage)
            case .mic: glyph(.mic)
            case .play: glyph(.play)
            case .stop: glyph(.stop)
            case .alert: glyph(.alert).foregroundStyle(Palette.flag)
            case .tick: glyph(.tick).foregroundStyle(Palette.ok)
            }
        }
        .id(key).appears(Motion.fade)
        .foregroundStyle(Palette.fg)
        .frame(width: Metrics.Day.key, height: Metrics.Day.key)
        .background(hasDisc ? Palette.tint : .clear, in: .circle)
        .motion(Motion.onboardingStep, value: key)
    }

    private func glyph(_ mark: Glyph.Mark) -> some View { Glyph(mark, size: Metrics.Day.key * 0.36) }

    private var hasDisc: Bool {
        switch key {
        case .none, .pendant: false
        case .mic, .busy, .play, .stop, .alert, .tick: true
        }
    }
}

#if DEBUG
    #Preview("Ring: not known, known, unsure, talking") {
        ScrollView {
            HeyLifeRing(key: .mic, label: "Start reading")
            HeyLifeRing(lit: 24, key: .tick, label: "Known", isGood: true)
            HeyLifeRing(lit: 10, key: .pendant(.omi, isOff: false), label: "Not sure")
            HeyLifeRing(lit: 24, key: .pendant(.limitless, isOff: false), label: "Heard", isTalking: true)
        }
        .frame(maxWidth: .infinity).background(Palette.bg)
    }
#endif
