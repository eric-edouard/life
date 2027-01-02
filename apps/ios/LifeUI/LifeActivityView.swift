import Glance
import SwiftUI

/// The Live Activity on the Lock Screen: one picture, what is happening, what follows, and the agents at work under it.
/// Everything it says is `LifeActivityPresentation`'s. No action: the whole of it is one link, so nothing looks tappable
/// on its own.
public struct LifeActivityLockScreen: View {
    let shown: LifeActivityPresentation

    public init(shown: LifeActivityPresentation) { self.shown = shown }

    public var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            LifeActivityMark(shown, size: 28, symbolSize: 24)
            LifeActivityWords(shown: shown)
            Spacer(minLength: 0)
            LifeActivityTime(shown).font(.threadStrong)
        }
        .padding(Metrics.Spacing.l)
    }
}

/// The picture that carries the state: "Hey Life"'s own mark for an ask, a ring for each agent, else one glyph.
public struct LifeActivityMark: View {
    let shown: LifeActivityPresentation
    /// A ring's width, and a glyph's, centred in it so the words keep one edge.
    let size: CGFloat
    let symbolSize: CGFloat
    /// Whether only one picture fits (the island's smallest side).
    let isSingle: Bool

    public init(_ shown: LifeActivityPresentation, size: CGFloat, symbolSize: CGFloat? = nil, isSingle: Bool = false) {
        (self.shown, self.size, self.symbolSize) = (shown, size, symbolSize ?? size)
        self.isSingle = isSingle
    }

    public var body: some View {
        Group {
            switch shown.mark {
            case .ask(let glyph, let level): HeyLifeMark(form: glyph, level: level, size: symbolSize, isAnimated: false)
            case .computer(let isQuiet):
                Glyph(.mac, size: symbolSize).foregroundStyle(isQuiet ? Palette.muted : Palette.flag)
            case .offline: Glyph(.offline, size: symbolSize).foregroundStyle(Palette.flag)
            case .needsHim: Glyph(.alert, size: symbolSize).foregroundStyle(Palette.flag)
            case .agents: LifeActivityRings(agents: isSingle ? Array(shown.agents.prefix(1)) : shown.agents, size: size)
            }
        }
        .frame(minWidth: size, minHeight: size)
        .accessibilityHidden(true)
    }
}

/// How long the recording has run, counted by the system: nothing while none leads.
public struct LifeActivityTime: View {
    let since: Date?

    public init(_ shown: LifeActivityPresentation) { since = shown.recordingSince }

    public var body: some View {
        if let since {
            // The system's running time takes all the width it is offered: an hour's worth holds its room.
            Text(verbatim: "0:00:00").hidden().overlay(alignment: .trailing) {
                Text(since, style: .timer).multilineTextAlignment(.trailing)
            }
            .monospacedDigit()
            .foregroundStyle(Palette.fg)
        }
    }
}

/// The agents at work, side by side as in the agents' pill.
public struct LifeActivityRings: View {
    let agents: [LifeActivityState.Agent]
    let size: CGFloat

    public init(agents: [LifeActivityState.Agent], size: CGFloat) { (self.agents, self.size) = (agents, size) }

    public var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            ForEach(Array(agents.enumerated()), id: \.offset) { _, agent in
                AgentRing(provider: agent.provider, progress: agent.progress, size: size)
            }
        }
    }
}

/// The state's words: the title, or the answer in its place; his live words while he speaks; what follows, quieter; the
/// agents beside it. The thread's type, and its shimmer while Life works.
public struct LifeActivityWords: View {
    let shown: LifeActivityPresentation
    /// Whether they stand under the mark in the expanded island, which leaves them less height than the Lock Screen.
    let isIsland: Bool

    public init(shown: LifeActivityPresentation, isIsland: Bool = false) {
        (self.shown, self.isIsland) = (shown, isIsland)
    }

    // iOS may cut a Live Activity taller than 160 points, from the bottom: each limit below keeps the fullest card under
    // it at the default text size.
    // shortcut: larger Dynamic Type can still pass it, until a card is measured at those sizes.
    private var hasAgents: Bool { shown.agentsLine != nil }
    private var agentsLines: Int { 1 }
    private var titleLines: Int { isIsland && hasAgents ? 1 : 2 }
    private var answerLines: Int { isIsland || hasAgents ? 2 : 3 }
    private var detailLines: Int { hasAgents ? 1 : isIsland ? 2 : 3 }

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
            if let answer = shown.answer, !answer.isEmpty {
                Text("Answered")
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
                Text(answer)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(answerLines)
                Text("Tap to show more")
                    .font(.meta)
                    .foregroundStyle(Palette.ai)
                    .padding(.top, Metrics.Spacing.optical)
            } else {
                Text(shown.title)
                    .font(.threadStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(titleLines)
                    .modifier(SweepsOnce(step: shown.isWorking ? shown.title : nil))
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
                if let detail = shown.detail {
                    Text(detail)
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(detailLines)
                }
            }
            // An answer takes the expanded island whole; the Lock Screen has room for both.
            if let agentsLine = shown.agentsLine, !(isIsland && shown.answer != nil) {
                HStack(spacing: Metrics.Spacing.s) {
                    LifeActivityRings(agents: shown.agents, size: 22)
                    Text(agentsLine).font(.lineStrong).foregroundStyle(Palette.fg).lineLimit(agentsLines)
                }
                .padding(.top, Metrics.Spacing.s)
            }
        }
        .contentTransition(.opacity)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// The thread's shimmer as a Live Activity can draw it: ActivityKit animates only from one update to the next, two
/// seconds at most, so a band of dimmed light crosses the words once when the step changes, then they rest. None on the
/// Always-On screen or under Reduce Motion.
private struct SweepsOnce: ViewModifier {
    /// What Life is on now; nil when it isn't working.
    let step: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLuminanceReduced) private var isDimmed

    private static let width: CGFloat = 120
    /// Wider than any phone's Lock Screen, so the band starts and rests out of sight.
    private static let travel: CGFloat = 480

    func body(content: Content) -> some View {
        content.overlay(alignment: .leading) {
            if let step, !reduceMotion, !isDimmed {
                LinearGradient(
                    colors: [Palette.bg.opacity(0), Palette.bg.opacity(0.6), Palette.bg.opacity(0)],
                    startPoint: .leading, endPoint: .trailing
                )
                .frame(width: Self.width)
                .offset(x: Self.travel)
                .id(step)
                .transition(.asymmetric(insertion: .offset(x: -Self.travel - Self.width), removal: .identity))
                .animation(.easeInOut(duration: Motion.lockScreenShimmer), value: step)
                .accessibilityHidden(true)
            }
        }
        .clipped()
    }
}
