import Glance
import SwiftUI

/// The one mark that carries a "Hey Life" ask, drawn the same on every surface (the thread's bubble, the toast, the
/// Live Activity): five bars that follow the pendant's level while Life listens, settle into one line that writes
/// while his words are written down, then give way to Life's L breathing in `ai` while it answers, a calm `ok` tick
/// once it answered, or `flag` when it ended. The bars are one persistent view, so a change of form moves them rather
/// than swapping pictures. No borders, shadows, gradients or rings.
public struct HeyLifeMark: View {
    let form: HeyLifePresentation.Glyph
    let level: Double?
    let size: CGFloat
    /// Whether it moves on its own (the line writing, the L breathing): never in the Live Activity, which draws stills.
    let isAnimated: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isBreathing = false
    @State private var writes = false

    private static let bars = 5
    /// Each bar's share of the level, the middle one tallest.
    private static let profile: [Double] = [0.5, 0.8, 1, 0.8, 0.5]

    public init(_ presentation: HeyLifePresentation, size: CGFloat = 20, isAnimated: Bool = true) {
        self.init(form: presentation.glyph, level: presentation.level, size: size, isAnimated: isAnimated)
    }

    public init(form: HeyLifePresentation.Glyph, level: Double?, size: CGFloat = 20, isAnimated: Bool = true) {
        self.form = form
        self.level = level
        self.size = size
        self.isAnimated = isAnimated
    }

    private var isBars: Bool { form == .listening || form == .transcribing }
    private var moves: Bool { isAnimated && !reduceMotion }

    public var body: some View {
        ZStack {
            bars
            symbol
        }
        .frame(width: size, height: size)
        .animation(reduceMotion ? Motion.yields : Motion.morph, value: form)
        // As `Spinner`: a bar that grows as it appears is never repeated with its writing and breathing.
        .geometryGroup()
        .accessibilityHidden(true)
    }

    /// The bars: gently waving & reactive to level while listening, one flat line while transcribing, gone after.
    @ViewBuilder private var bars: some View {
        if form == .listening && moves {
            TimelineView(.animation) { context in
                barsStack(phase: context.date.timeIntervalSinceReferenceDate)
            }
        } else {
            barsStack(phase: nil)
                .animation(reduceMotion ? nil : Motion.pendantLevel, value: level)
        }
    }

    private func barsStack(phase: TimeInterval?) -> some View {
        let width = size * 0.12
        let gap = size * 0.09
        let pitch = width + gap
        return ZStack {
            ForEach(0..<Self.bars, id: \.self) { index in
                let offset = CGFloat(index - Self.bars / 2)
                Capsule()
                    .fill(Palette.fg)
                    .frame(
                        width: barWidth(width: width, pitch: pitch),
                        height: barHeight(index, width: width, phase: phase)
                    )
                    .offset(x: isBars ? offset * pitch : 0)
                    .opacity(isBars ? 1 : 0)
                    .scaleEffect(isBars || reduceMotion ? 1 : 0.2)
            }
            if form == .transcribing { writing(width: width, pitch: pitch) }
        }
    }

    /// While transcribing the bars meet into one line; while listening each is its own.
    private func barWidth(width: CGFloat, pitch: CGFloat) -> CGFloat {
        form == .transcribing ? pitch + width : width
    }

    private func barHeight(_ index: Int, width: CGFloat, phase: TimeInterval?) -> CGFloat {
        switch form {
        case .listening:
            let base = max(level ?? 0, 0.35)
            let wave: Double =
                if let phase {
                    0.55 + 0.45 * sin(phase * 5.2 + Double(index) * 0.95)
                } else {
                    1.0
                }
            return max(width, size * (0.20 + 0.72 * base * wave * Self.profile[index]))
        case .transcribing, .answering, .answered, .ended:
            return width
        }
    }

    /// The line writing left to right: a brighter stroke over the settled bars, run again and again.
    @ViewBuilder private func writing(width: CGFloat, pitch: CGFloat) -> some View {
        let length = pitch * CGFloat(Self.bars)
        Capsule()
            .fill(Palette.ai)
            .frame(width: length, height: width)
            .mask(alignment: .leading) {
                Rectangle().frame(width: moves ? (writes ? length : 0) : length)
            }
            .opacity(moves ? 1 : 0)
            .onAppear {
                guard moves else { return }
                writes = false
                withAnimation(Motion.writes) { writes = true }
            }
    }

    @ViewBuilder private var symbol: some View {
        switch form {
        case .listening, .transcribing: EmptyView()
        case .answering:
            Glyph(.life, size: size)
                .foregroundStyle(Palette.ai)
                .opacity(moves && isBreathing ? 0.55 : 1)
                .onAppear {
                    guard moves else { return }
                    withAnimation(Motion.breath) { isBreathing = true }
                }
                .onDisappear { isBreathing = false }
                .transition(arrives)
        case .answered:
            Glyph(.tick, size: size).foregroundStyle(Palette.ok).transition(arrives)
        case .ended:
            Glyph(.alert, size: size).foregroundStyle(Palette.flag).transition(arrives)
        }
    }

    /// A symbol comes in small and grows to its place as the bars leave; Reduce Motion cross-fades.
    private var arrives: AnyTransition {
        reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.6))
    }
}
