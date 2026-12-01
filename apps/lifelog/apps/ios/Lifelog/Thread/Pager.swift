import LifeConnector
import SwiftUI

// The pager layout's outer views (docs/design/philosophy.md, "The thread", 29 Nov 2026; drawn in App v4): the turn on the
// screen and earlier turns as a pager. What a turn shows comes from `ThreadView`, the same as in the threaded layout.

/// The turn on the screen. His words are its title, rising from the field a little above the middle; while Life works,
/// the answer's place under them holds its step line; once it lands, his words shrink to a caption at the top and the
/// answer scrolls under it. A turn Life starts has no title: its answer rises from below and rests at the bottom.
struct TurnStage<Title: View, Answer: View>: View {
    /// Whether it has his words as its title (a turn Life starts has none).
    let hasTitle: Bool
    /// The answer is in: the title becomes a caption.
    let hasLanded: Bool
    /// An answer of one idea: centred in the height (the prototype's `.thread.mid`).
    var isOneIdea = false
    /// A pull down at the answer's top: opens earlier turns.
    let pullDown: () -> Void
    @ViewBuilder let title: Title
    @ViewBuilder let answer: Answer
    @State private var titleHeight: CGFloat = 0
    @State private var hasRisen = false
    /// The landed title settles at the conversation’s reading size.
    private let caption = TypeStep.threadBody.size / TypeStep.profileName.size

    var body: some View {
        GeometryReader { geo in
            let titleTop = max(geo.size.height * 0.4 - titleHeight / 2, 0)
            let answerTop =
                !hasTitle
                ? 0
                : (hasLanded ? titleHeight * caption : titleTop + titleHeight) + Metrics.Spacing.threadSpeakerGap
            ZStack(alignment: .top) {
                ScrollView {
                    answer.padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.m)
                        .frame(
                            maxWidth: .infinity, minHeight: geo.size.height - answerTop,
                            alignment: !hasTitle ? .bottom : isOneIdea ? .center : .top
                        )
                        // A turn Life starts rises from below.
                        .offset(y: hasTitle || hasRisen ? 0 : geo.size.height)
                }
                .pulls(.top, pullDown)
                .padding(.top, answerTop).clipped()
                if hasTitle {
                    title.padding(.horizontal, Metrics.Spacing.l)
                        .onGeometryChange(for: CGFloat.self) {
                            $0.size.height
                        } action: {
                            titleHeight = $0
                        }
                        // Typed, it rises from the field at the field's size; landed, it shrinks to the caption.
                        .scaleEffect(
                            hasLanded ? caption : hasRisen ? 1 : TypeStep.body15.size / TypeStep.profileName.size,
                            anchor: .top
                        )
                        .opacity(hasLanded ? 0.6 : hasRisen ? 1 : 0.5)
                        .offset(y: hasLanded ? Metrics.Spacing.xs : hasRisen ? titleTop : geo.size.height)
                }
            }
        }
        .motion(Motion.turn, value: hasLanded)
        .onAppear { Motion.animate(Motion.turn) { hasRisen = true } }
    }
}

/// Earlier turns: a full-screen pager, one turn a page, oldest first, opening on the latest. A page is at least the
/// screen's height, a short turn centred in it; a release near a page's top settles there (`ThreadTurns.settled`), so a
/// tall answer still reads to its end.
struct EarlierTurnsPager<Turns: RandomAccessCollection, Page: View>: View
where Turns.Element: Identifiable, Turns.Element.ID == UUID {
    let turns: Turns
    /// A pull up past the latest page closes them, as a pull down opened them.
    let close: () -> Void
    @ViewBuilder let page: (Turns.Element) -> Page
    @State private var tops = ThreadTurnTops()

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(turns) { turn in
                        page(turn).padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xl)
                            .frame(maxWidth: .infinity, minHeight: geo.size.height, alignment: .leading)
                            .onGeometryChange(for: CGFloat.self) {
                                $0.frame(in: .named("earlierTurns")).minY
                            } action: {
                                tops.place(turn.id, at: Double($0))
                            }
                    }
                }
                .coordinateSpace(.named("earlierTurns"))
            }
            .scrollTargetBehavior(EarlierTurnsSnap(tops: tops, reach: geo.size.height / 3))
            .defaultScrollAnchor(.bottom)
            .pulls(.bottom, close)
            .scrollIndicators(.hidden)
            // Pages fade out under the top controls and the field (the prototype's mask).
            .mask {
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0), .init(color: .black, location: 0.08),
                        .init(color: .black, location: 0.92), .init(color: .clear, location: 1),
                    ], startPoint: .top, endPoint: .bottom)
            }
        }
    }
}

private struct EarlierTurnsSnap: ScrollTargetBehavior {
    let tops: ThreadTurnTops
    let reach: CGFloat

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        target.rect.origin.y = ThreadTurns.settled(target.rect.minY, tops: tops.contentTops, reach: reach)
    }
}

extension View {
    /// A pull past a scroll's `edge` (the prototype's 50 pt) calls `action`.
    func pulls(_ edge: VerticalEdge, _ action: @escaping () -> Void) -> some View {
        onScrollGeometryChange(for: Bool.self) {
            edge == .top
                ? $0.contentOffset.y + $0.contentInsets.top < -60
                : $0.contentOffset.y + $0.containerSize.height - $0.contentInsets.bottom - $0.contentSize.height > 60
        } action: { _, pulled in
            if pulled { action() }
        }
    }
}
