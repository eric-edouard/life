import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Inline or compact expandable row for everyday non-draft thread requests (standalone or inside `CardList`),
/// keeping one stable structural slot across density changes so typed notes, selections, and manual overrides survive.
struct GroupedThreadActionRow: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let info: ThreadRequestPresentation.InlineAction
    var plannedMode: ThreadRequestVolume.Mode = .compact
    var isOnTheirMatter = false
    var isSoloOpen = false
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(\.isInThread) private var isInThread
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    @State private var row = UUID()
    @State private var rowState = ThreadRequestRowState()
    @State private var words = ""
    @State private var tapped: String?
    @State private var isConfirmingUndo = false
    @State private var inProgress = AskInProgressState()

    private var look: AskLook { AskLook(requestForOwner: card) }
    private var heading: String { look.title(fallback: info.title) }

    private var subtitle: String? {
        if !isOnTheirMatter, let deadline = card.deadline {
            return "Due \(deadline.relativeDay(now: life.now()))"
        }
        if let question = info.question, !question.isEmpty { return question }
        if let context = info.context, !context.isEmpty { return context }
        return isOnTheirMatter ? nil : card.shownMatter?.name
    }

    private var shownFace: ItemFace? {
        if let face = look.face {
            if !isOnTheirMatter { return face }
            switch face {
            case .party, .network: return face
            default: return nil
            }
        }
        guard !isOnTheirMatter else { return nil }
        if let key = [card.icon, card.shownMatter?.icon].compactMap(\.self).first(where: LifeIcon.has) {
            return .icon(key)
        }
        return .mark(.bubble)
    }

    private var hasLocalState: Bool {
        !words.isEmpty || inProgress.ticked != nil || tapped != nil || isConfirmingUndo
    }

    private var isOnCard: Bool { isInThread && !isOnTheirMatter }

    var body: some View {
        let activity = ThreadRequestRowActivity(
            ask: ask, liveAsk: ask, cards: cards, life: life, messaging: nil)
        let isExpanded = rowState.isExpanded(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        let showsCompactHeader = rowState.showsCompactHeader(
            plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
        let requiresExpandGate = rowState.requiresExpandGate(
            plannedMode: plannedMode, defaultGate: info.needsExpansionBeforeApproval)

        VStack(alignment: .leading, spacing: isOnCard ? 0 : Metrics.Spacing.s) {
            if showsCompactHeader {
                ThreadRequestCompactHeader(
                    ref: ask.ref,
                    face: shownFace,
                    faceSize: faceSize,
                    heading: heading,
                    subtitle: subtitle,
                    verb: isOnTheirMatter
                        ? nil : ThreadRequestPresentation.verb(for: ask, presentation: .inlineAction(info)),
                    isPrimaryVerb: isSoloOpen,
                    isExpanded: isExpanded,
                    isToggleDisabled: isExpanded && activity.isBusy,
                    isOnTheirMatter: isOnTheirMatter,
                    isOnCard: isOnCard,
                    onToggle: {
                        Motion.animate(Motion.standard) {
                            _ = rowState.toggleCompact(
                                plannedMode: plannedMode, isBusy: activity.isBusy, hasLocalState: hasLocalState)
                        }
                    },
                    onDismiss: onDismiss,
                    menu: { menu }
                )
            }

            if isExpanded {
                ThreadActionRequestBody(
                    ask: ask,
                    card: card,
                    info: info,
                    rowID: row,
                    requiresExpandGate: requiresExpandGate,
                    isBusy: activity.isBusy,
                    rowState: $rowState,
                    words: $words,
                    tapped: $tapped,
                    isConfirmingUndo: $isConfirmingUndo,
                    inProgress: $inProgress,
                    isOnTheirMatter: isOnTheirMatter,
                    hidesTitle: showsCompactHeader,
                    requestButtonID: showsCompactHeader ? nil : AID.askRow(ask.ref),
                    onDismiss: showsCompactHeader ? nil : onDismiss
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
            words = ""
            tapped = nil
            isConfirmingUndo = false
            inProgress = AskInProgressState()
            rowState.onCardVersionChanged()
        }
        .trackThreadCardVisibility(ask.ref, row: row, isInThread: isInThread, cards: cards)
        .id(ask.ref)
    }

    @ViewBuilder private var menu: some View {
        if let onDismiss {
            Button(PhoneCopy.hideFromThread, action: onDismiss)
        }
        if let laterEffect = ask.rowLongPressLaterEffect(isQueued: cards.isQueued(ask.ref), now: life.now()) {
            Button {
                let target = life.pairedLife
                Task { await life.later(ask.ref, for: target) }
            } label: {
                Text(UICopy.later)
                Text(laterEffect)
            }
        }
        Button(PhoneCopy.copyTitle) {
            UIPasteboard.general.string = heading
        }
    }
}
