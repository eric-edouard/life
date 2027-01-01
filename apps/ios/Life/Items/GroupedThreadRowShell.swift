import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Layout and state passed from `GroupedThreadRowShell` to its expanded body view.
struct GroupedThreadRowContext {
    let rowID: UUID
    let requiresExpandGate: Bool
    let isBusy: Bool
    let showsCompactHeader: Bool
    let rowState: Binding<ThreadRequestRowState>
}

/// Shared expandable row shell for `GroupedThreadActionRow` and `GroupedThreadDraftRow`, keeping one stable structural
/// slot across density changes so local state, active edits, and manual overrides survive.
struct GroupedThreadRowShell<ExpandedBody: View>: View {

    let ask: RequestThreadItem
    let card: RequestForOwner
    let plannedMode: ThreadRequestVolume.Mode
    let defaultExpandGate: Bool
    let isOnTheirMatter: Bool
    let isSoloOpen: Bool
    let face: ItemFace?
    let heading: String
    let subtitle: String?
    let verb: ThreadRequestPresentation.Verb?
    let hasLocalState: Bool
    var messaging: MessagingStore?
    var onDismiss: (() -> Void)?
    var onBeforeToggle: ((_ isExpanded: Bool, _ isBusy: Bool) -> Void)?
    var onCardVersionChanged: (() -> Void)?
    @ViewBuilder let expandedBody: (GroupedThreadRowContext) -> ExpandedBody

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(\.isInThread) private var isInThread
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var row = UUID()
    @State private var rowState = ThreadRequestRowState()

    /// A Send of his that did not go: it comes before the row's own words, its due day among them.
    private var notSentLine: String? {
        card.notSentLine(answer: life.cardActionState(for: card.ref, version: card.cardVersion))
    }

    /// Folded, its second line says his own message took its place.
    private var replacing: DraftAnswerBar.Aside? {
        messaging.flatMap { .replacing(card.ref, cards: cards, messaging: $0) }
    }

    private var isOnCard: Bool { isInThread && !isOnTheirMatter }

    var body: some View {
        let activity = ThreadRequestRowActivity(
            ask: ask, liveAsk: ask, cards: cards, life: life, messaging: messaging)
        let isExpanded = rowState.isExpanded(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        let showsCompactHeader = rowState.showsCompactHeader(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        let requiresExpandGate = rowState.requiresExpandGate(
            plannedMode: plannedMode, defaultGate: defaultExpandGate)

        VStack(alignment: .leading, spacing: isOnCard ? 0 : Metrics.Spacing.s) {
            if showsCompactHeader {
                ThreadRequestCompactHeader(
                    ref: ask.ref,
                    face: face,
                    faceSize: faceSize,
                    heading: heading,
                    subtitle: notSentLine ?? subtitle,
                    isSubtitleTrouble: notSentLine != nil,
                    replacing: isExpanded ? nil : replacing,
                    verb: verb,
                    isPrimaryVerb: isSoloOpen,
                    isExpanded: isExpanded,
                    isToggleDisabled: isExpanded && activity.isBusy,
                    isOnTheirMatter: isOnTheirMatter,
                    isOnCard: isOnCard,
                    onToggle: {
                        onBeforeToggle?(isExpanded, activity.isBusy)
                        Motion.animate(Motion.standard) {
                            _ = rowState.toggleCompact(
                                plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
                        }
                    },
                    onDismiss: onDismiss,
                    menu: { RequestRowMenu(ask: ask, copyTitle: heading, onDismiss: onDismiss) }
                )
            }

            if isExpanded {
                expandedBody(
                    GroupedThreadRowContext(
                        rowID: row,
                        requiresExpandGate: requiresExpandGate,
                        isBusy: activity.isBusy,
                        showsCompactHeader: showsCompactHeader,
                        rowState: $rowState
                    )
                )
                .padding(.top, showsCompactHeader || !isOnCard ? 0 : Metrics.Spacing.m)
                .padding(isOnCard ? [.horizontal, .bottom] : [], Metrics.Spacing.l)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
            }
        }
        .threadRequestCard(isOnCard)
        .motion(Motion.standard, value: isExpanded)
        .onChange(of: plannedMode) { _, newMode in
            rowState.syncLocalPin(plannedMode: newMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        }
        .onChange(of: activity.isBusy || hasLocalState || rowState.isFullContentExpanded) { _, _ in
            rowState.syncLocalPin(plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        }
        .onChange(of: card.cardVersion) { _, _ in
            onCardVersionChanged?()
            rowState.onCardVersionChanged()
        }
        .trackThreadCardVisibility(ask.ref, row: row, isInThread: isInThread, cards: cards)
        .id(ask.ref)
    }
}
