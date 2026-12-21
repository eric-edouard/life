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
    /// Whether it moves on its own (the line writing, the L breathing): never on the Lock Screen, which draws stills.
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

/// The Lock Screen's: the mark beside the state's words.
public struct HeyLifeLockScreen: View {
    let shown: HeyLifePresentation

    public init(shown: HeyLifePresentation) { self.shown = shown }

    public var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            HeyLifeMark(shown, size: 24, isAnimated: false)
            HeyLifeWords(shown: shown)
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.l)
    }
}

/// The state's line, his live words while no entry has them, and what follows: a reason in full (the owner: "show anyways, human readable, extensive"),
/// the answer's first line, Life's latest step, or "You can keep talking." only while that is true. No action: the
/// whole activity is one link (`HeyLifePresentation.link`), so nothing here looks tappable on its own. The thread's
/// type: a state strong, a reason at reading weight.
public struct HeyLifeWords: View {
    let shown: HeyLifePresentation

    public init(shown: HeyLifePresentation) { self.shown = shown }

    /// The words' last two lines' worth: a long ask's older words cut at a word, so the head truncation
    /// (which cuts by line) can't leave his first lines showing.
    // shortcut: 90 characters is about two lines at `.threadCaption` on a default-size phone; larger Dynamic Type
    // or the narrower Dynamic Island view overflow it, and head truncation then leaves a gap mid-ask.
    static func tail(_ words: String, keeping limit: Int = 90) -> String {
        guard words.count > limit else { return words }
        let cut = words.suffix(limit)
        let start = cut.firstIndex(of: " ").map { cut.index(after: $0) } ?? cut.startIndex
        return "…" + cut[start...]
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            if shown.glyph == .answered {
                Text("Answered")
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
                    .contentTransition(.opacity)
                if let answer = shown.subline, !answer.isEmpty {
                    Text(answer)
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .lineLimit(3)
                        .contentTransition(.opacity)
                }
                Text("Tap to show more")
                    .font(.meta)
                    .foregroundStyle(Palette.ai)
                    .padding(.top, Metrics.Spacing.optical)
            } else {
                Text(shown.title)
                    .font(shown.glyph == .ended ? TypeStep.threadSecondary : TypeStep.threadStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(shown.glyph == .ended ? 4 : 2)
                    .contentTransition(.opacity)
                if let words = shown.words {
                    // His newest words: the last two lines, older ones cut at the head.
                    Text(Self.tail(words))
                        .font(.threadCaption)
                        .foregroundStyle(Palette.fg)
                        .lineLimit(2)
                        .truncationMode(.head)
                        // A Live Activity draws a snapshot per update, so the in-app sweep (`HeardWordsText`, a
                        // `TimelineView` renderer) can't run here. Its closest: characters that changed blur in where
                        // they stand while unchanged words hold, over the sweep's own length.
                        .contentTransition(.numericText())
                        .motion(.easeOut(duration: RevealInk.duration), value: words)
                }
                if let subline = shown.subline {
                    Text(subline)
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(2)
                        .contentTransition(.opacity)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
